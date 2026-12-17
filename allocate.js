/* allocate.js — target-amount invoice engine
   Item master (rate, GST, opening stock) + a target amount per invoice ->
   which items, and how much of each, so the invoice lands on the target
   without ever exceeding the stock on hand.

   Rules:
   - the invoice total stays AT OR BELOW the target; the shortfall stays under the tolerance
   - items per invoice vary; not a fixed count
   - a line keeps at least `minUnits` units when the item has that much stock and the target
     can afford it
   - quantities of weight/volume/length units (KGS, LTR, MTR...) may carry up to 3 decimals;
     every other UQC is whole numbers
   - stock is consumed in order, can never go negative, and every item keeps a minimum
     closing quantity (10 by default) that no invoice may touch — an item down to that
     minimum is simply not picked
   - when a nil-rated (0 % GST) item is used, the invoice also carries a taxable item
   - decimal-unit stock is what lets an invoice land exactly, so a slice of it is held back
     from bulk lines and spent only on the final adjustment
   - consumption is paced against the run: an item that is behind the others is picked more
     often, so the stock lasts to the last invoice instead of draining early
*/
var ALLOC = (function () {
  'use strict';

  function round2(n) { return Math.round((Number(n) + Number.EPSILON) * 100) / 100; }
  function round3(n) { return Math.round((Number(n) + Number.EPSILON) * 1000) / 1000; }
  function floorTo(v, step) { return Math.floor(v / step + 1e-9) * step; }

  /* UQCs that may be invoiced in decimals */
  var DECIMAL_UQC = /^\s*(KGS|KG|GMS|GM|TON|MTS|QTL|LTR|L|MLT|KLR|KL|MTR|CMS|SQM|SQF|SQY|CBM|CCM|BQL)\b/i;
  function isDecimalUnit(u) { return DECIMAL_UQC.test(String(u || '').replace(/-.*$/, '')); }
  var isKgs = isDecimalUnit;   /* kept for older callers */

  var DEFAULTS = {
    basisInclGst: true,   /* the target is the invoice total incl. GST; false = taxable value */
    tolerance: 1,         /* rupees */
    minUnits: 5,
    minLines: 2,
    maxLines: 6,
    kgsStep: 0.1,         /* normal decimal-unit quantities */
    kgsFine: 0.001,       /* the adjusting step */
    roundOff: true,
    mixTaxFree: true,     /* a nil-rated line forces a taxable line onto the invoice */
    minClosing: 10,       /* quantity every item must still have after the last invoice */
    pace: true,           /* even out consumption across the whole run */
    paceShare: 1,         /* set per invoice by run(): most of an item one invoice may take */
    paceBoost: 6,        /* how hard an item that is behind the rest is favoured */
    reserveFrac: 0.03,    /* share of a decimal item's stock held back for adjusting */
    polish: true,         /* local search that closes the last rupee or two */
    seed: 20261210
  };

  function rngFrom(seed) {
    var a = (seed >>> 0) || 1;
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  function unitValue(it, basisInclGst) {
    return basisInclGst ? it.rate * (1 + (Number(it.gst) || 0) / 100) : it.rate;
  }
  function coarseStep(it, o) { return isDecimalUnit(it.uqc) ? o.kgsStep : 1; }
  function fineStep(it, o) { return isDecimalUnit(it.uqc) ? o.kgsFine : 1; }
  /* stock an invoice may touch at all — the minimum closing quantity is untouchable */
  function freeRoom(p) { return Math.max(0, round3(p.left - p.floor)); }
  /* stock a bulk line may touch — decimal items keep a slice back for adjusting */
  function bulkRoom(p, o) {
    var f = freeRoom(p);
    if (!isDecimalUnit(p.uqc)) return f;
    return Math.max(0, f - Math.min(p.opening * o.reserveFrac, f * 0.5));
  }

  /* what the invoice really totals — mirrors INV.compute() */
  function evaluate(lines, o) {
    var taxable = 0, tax = 0;
    for (var i = 0; i < lines.length; i++) {
      var amt = round2(lines[i].qty * lines[i].item.rate);
      taxable += amt;
      tax += round2(amt * (Number(lines[i].item.gst) || 0) / 100);
    }
    taxable = round2(taxable); tax = round2(tax);
    var gross = round2(taxable + tax);
    return { taxable: taxable, tax: tax, gross: gross, grand: o.roundOff ? Math.round(gross) : gross };
  }

  /* pick without replacement, weighted by the stock value still on the shelf, so every
     item depletes at a similar pace and the cheap fine-grained ones stay available */
  function pickWeighted(list, count, o, rng) {
    var pool = list.slice(), out = [];
    while (pool.length && out.length < count) {
      var w = [], tot = 0;
      for (var i = 0; i < pool.length; i++) {
        var v = freeRoom(pool[i]) * unitValue(pool[i], o.basisInclGst);
        /* lag > 0 means this item has been used less than the run average so far */
        if (o.pace && pool[i].lag != null) {
          var k = 1 + (o.paceBoost || 0) * pool[i].lag;
          v *= Math.max(0.05, Math.min(1 + (o.paceBoost || 0), k));
        }
        w.push(v); tot += v;
      }
      if (tot <= 0) break;
      var r = rng() * tot, acc = 0, hit = pool.length - 1;
      for (var j = 0; j < pool.length; j++) { acc += w[j]; if (r <= acc) { hit = j; break; } }
      out.push(pool[hit]); pool.splice(hit, 1);
    }
    return out;
  }

  /* one invoice */
  function planInvoice(pool, target, opts, rng) {
    var o = opts;
    var avail = pool.filter(function (p) { return freeRoom(p) > 1e-9 && p.rate > 0; });
    if (!avail.length || !(target > 0)) {
      return {
        lines: [], target: round2(target), totals: evaluate([], o), diff: round2(target),
        status: 'no-stock', reason: avail.length ? 'target is zero' : 'no stock left'
      };
    }

    var taxableItems = avail.filter(function (p) { return (Number(p.gst) || 0) > 0; });
    var want = Math.min(avail.length, o.minLines + Math.floor(rng() * (o.maxLines - o.minLines + 1)));
    var chosen = pickWeighted(avail, want, o, rng);

    /* one line of every invoice goes to the item furthest behind the pace, so small items
       are cleared too instead of sitting untouched while the big ones carry the run */
    if (o.pace && chosen.length) {
      var laggard = null;
      avail.forEach(function (p) {
        if ((p.lag || 0) <= 0.02) return;
        if (!laggard || p.lag > laggard.lag) laggard = p;
      });
      if (laggard && chosen.indexOf(laggard) === -1) chosen[chosen.length - 1] = laggard;
    }

    /* a nil-rated line must travel with a taxable one */
    if (o.mixTaxFree && taxableItems.length && !chosen.some(function (p) { return (Number(p.gst) || 0) > 0; })) {
      var seed = pickWeighted(taxableItems, 1, o, rng)[0];
      if (seed) { chosen[chosen.length - 1] = seed; chosen.unshift(chosen.pop()); }
    }
    /* the adjusting item: a decimal item whose step is fine enough to land the last rupee.
       Among those, take the one used least so far, so one item is not drained by the job. */
    function adjuster(exclude) {
      var cands = avail.filter(function (p) {
        return isDecimalUnit(p.uqc) && p !== exclude && freeRoom(p) >= fineStep(p, o) - 1e-9;
      });
      if (!cands.length) return null;
      function inc(p) { return unitValue(p, o.basisInclGst) * fineStep(p, o); }
      var fine = cands.filter(function (p) { return inc(p) <= 1; });
      var list = fine.length ? fine : cands;
      list.sort(function (a, b) { return (b.lag || 0) - (a.lag || 0) || inc(a) - inc(b); });
      return list[0];
    }
    var fineBest = adjuster(null);
    var hasFine = chosen.some(function (p) { return isDecimalUnit(p.uqc); });
    /* only when nothing decimal came up on its own, and then as the last line, so it gets
       the smallest share of the target */
    if (!hasFine && fineBest && chosen.indexOf(fineBest) === -1) chosen.push(fineBest);

    var lines = [], byKey = {};
    function qtyOf(p) { return byKey[p.key] ? byKey[p.key].qty : 0; }
    function addQty(p, q) {
      if (byKey[p.key]) byKey[p.key].qty = round3(byKey[p.key].qty + q);
      else { byKey[p.key] = { item: p, qty: round3(q) }; lines.push(byKey[p.key]); }
    }
    /* while `soft` holds, one invoice may only take a slice of any item, so the stock
       lasts to the last invoice; the slice is dropped if the target cannot be met without it */
    var share = (o.pace && o.paceShare > 0) ? Math.min(1, o.paceShare) : 1;
    function room(p, bulk) {
      var cap = bulk ? bulkRoom(p, o) : freeRoom(p);
      if (share < 1) cap = Math.min(cap, freeRoom(p) * share);
      return cap - qtyOf(p);
    }

    var remaining = target;
    /* widen the slice step by step until the chosen lines can actually carry this target */
    for (var grow = 0; grow < 10 && share < 1; grow++) {
      var reach = 0;
      chosen.forEach(function (p) { reach += Math.max(0, room(p, true)) * unitValue(p, o.basisInclGst); });
      if (reach >= target * 1.1) break;
      share = Math.min(1, share * 2.5);
    }

    /* 1. spread the target over the chosen lines */
    chosen.forEach(function (p, idx) {
      var leftLines = chosen.length - idx;
      var uv = unitValue(p, o.basisInclGst), st = coarseStep(p, o);
      var share = remaining * (0.55 + rng() * 0.9) / (leftLines + 0.6);
      var cap = Math.min(share / uv, room(p, true), remaining / uv);
      var qty = floorTo(Math.max(cap, 0), st);
      if (qty > 0 && qty < o.minUnits && room(p, true) >= o.minUnits && o.minUnits * uv <= remaining) {
        qty = floorTo(Math.min(o.minUnits, room(p, true), remaining / uv), st);
      }
      if (qty <= 0) return;
      addQty(p, qty);
      remaining = round2(remaining - qty * uv);
    });

    /* 2. close the gap: coarse steps on the lines already here, then fine steps,
          then any item with stock. Re-sync against the real total each pass so the
          per-line GST rounding costs nothing. */
    var allowance = o.roundOff ? 0.49 : 0;
    function close(cands, stepOf, bulk, limit) {
      var guard = 0, added = 0;
      while (remaining > 1e-9 && guard++ < limit) {
        var best = null;
        var list = cands();
        for (var i = 0; i < list.length; i++) {
          var p = list[i], st = stepOf(p), uv = unitValue(p, o.basisInclGst), inc = uv * st;
          if (room(p, bulk) < st - 1e-9 || inc > remaining + 1e-9) continue;
          if (!best || inc > best.inc + 1e-12) best = { p: p, inc: inc, st: st };
        }
        if (!best) return added;
        var n = Math.min(Math.floor(remaining / best.inc + 1e-9), Math.floor(room(best.p, bulk) / best.st + 1e-9));
        if (n <= 0) return added;
        addQty(best.p, round3(n * best.st));
        added++;
        remaining = round2(remaining - n * best.inc);
      }
      return added;
    }
    var onInvoice = function () { return lines.map(function (l) { return l.item; }); };
    var anyItem = function () { return avail; };
    var coarse = function (p) { return coarseStep(p, o); };
    var fine = function (p) { return fineStep(p, o); };

    for (var pass = 0; pass < 8; pass++) {
      var now = evaluate(lines, o);
      remaining = round2(target + allowance - now.gross);
      if (remaining <= 1e-9) break;
      var moved = close(onInvoice, coarse, true, 60) + close(onInvoice, fine, true, 60);
      if (!moved) moved += close(anyItem, coarse, true, 40) + close(anyItem, fine, true, 40);
      /* last resort: drop the per-invoice slice, then dip into the decimal reserve */
      if (!moved && share < 1) { share = 1; moved = 1; }
      else if (!moved) moved += close(anyItem, fine, false, 40);
      if (!moved) break;
    }

    /* 3. the round-off line can tip a rupee over the target — trim back, but never
          drop the only taxable line while a nil-rated one is on the invoice */
    var totals = evaluate(lines, o), trims = 0;
    function taxableLines() { return lines.filter(function (l) { return (Number(l.item.gst) || 0) > 0; }); }
    function freeLines() { return lines.filter(function (l) { return !(Number(l.item.gst) || 0); }); }
    while (totals.grand > target + 1e-9 && trims++ < 40 && lines.length) {
      var cut = null;
      for (var k = lines.length - 1; k >= 0; k--) {
        var f = fineStep(lines[k].item, o);
        if (lines[k].qty <= f - 1e-9) continue;
        var isOnlyTaxable = o.mixTaxFree && (Number(lines[k].item.gst) || 0) > 0
          && taxableLines().length === 1 && freeLines().length > 0;
        if (isOnlyTaxable && lines[k].qty <= f + 1e-9) continue;   /* would zero it out */
        cut = { line: lines[k], f: f }; break;
      }
      if (!cut) break;
      cut.line.qty = round3(cut.line.qty - cut.f);
      if (cut.line.qty <= 1e-9) {
        delete byKey[cut.line.item.key];
        lines.splice(lines.indexOf(cut.line), 1);
      }
      totals = evaluate(lines, o);
    }

    /* 4. polish: when a rupee or two is still missing, give back a few whole units of one
          line and buy the gap back with the finest decimal item available */
    if (o.polish) {
      totals = evaluate(lines, o);
      var gap = round2(target - totals.grand);
      if (gap > 0) {
        var onLine = lines.filter(function (l) { return isDecimalUnit(l.item.uqc); })
          .map(function (l) { return l.item; });
        var adj = onLine.length ? onLine[0] : adjuster(null);
        onLine.forEach(function (p) {
          var i1 = unitValue(p, o.basisInclGst) * fineStep(p, o);
          var i2 = unitValue(adj, o.basisInclGst) * fineStep(adj, o);
          if (i1 < i2) adj = p;
        });
        if (adj && freeRoom(adj) - qtyOf(adj) < fineStep(adj, o)) adj = adjuster(adj);
        var adjInc = adj ? unitValue(adj, o.basisInclGst) * fineStep(adj, o) : 0;
        if (adj) {
          var bestPlan = null;
          var snapshot = lines.map(function (l) { return { item: l.item, qty: l.qty }; });
          for (var li = 0; li < snapshot.length; li++) {
            var L = snapshot[li], stL = coarseStep(L.item, o);
            if (L.item === adj) continue;
            for (var give = 0; give <= 25; give++) {
              var trial = snapshot.map(function (l) { return { item: l.item, qty: l.qty }; });
              if (give > 0) {
                if (trial[li].qty < give * stL - 1e-9) break;
                trial[li].qty = round3(trial[li].qty - give * stL);
              }
              var adjLine = null;
              for (var z = 0; z < trial.length; z++) if (trial[z].item === adj) adjLine = trial[z];
              if (!adjLine) { adjLine = { item: adj, qty: 0 }; trial.push(adjLine); }
              var baseQty = adjLine.qty;
              var t0 = evaluate(trial.filter(function (l) { return l.qty > 1e-9; }), o);
              var budget = round2(target + allowance - t0.gross);
              if (budget < -1e-9) continue;
              var addN = Math.floor(budget / adjInc + 1e-9);
              var maxN = Math.floor((freeRoom(adj) - baseQty) / fineStep(adj, o) + 1e-9);
              addN = Math.min(addN, Math.max(0, maxN));
              adjLine.qty = round3(baseQty + addN * fineStep(adj, o));
              var kept = trial.filter(function (l) { return l.qty > 1e-9; });
              if (!kept.length) continue;
              if (o.mixTaxFree && kept.some(function (l) { return !(Number(l.item.gst) || 0); })
                && !kept.some(function (l) { return (Number(l.item.gst) || 0) > 0; })) continue;
              var tt = evaluate(kept, o);
              if (tt.grand > target + 1e-9) continue;
              var d = round2(target - tt.grand);
              if (!bestPlan || d < bestPlan.diff - 1e-9) bestPlan = { lines: kept, diff: d, totals: tt };
              if (d <= 0) break;
            }
            if (bestPlan && bestPlan.diff <= 0) break;
          }
          if (bestPlan && bestPlan.diff < gap - 1e-9) {
            lines = bestPlan.lines;
            byKey = {};
            lines.forEach(function (l) { byKey[l.item.key] = l; });
            totals = bestPlan.totals;
          }
        }
      }
    }

    /* 5. a nil-rated invoice with no taxable line is not allowed to stand */
    if (o.mixTaxFree && lines.length && !lines.some(function (l) { return (Number(l.item.gst) || 0) > 0; })
      && taxableItems.length) {
      var cheap = null;
      taxableItems.forEach(function (p) {
        var uv = unitValue(p, o.basisInclGst) * coarseStep(p, o);
        if (!cheap || uv < cheap.uv) cheap = { p: p, uv: uv };
      });
      if (cheap && cheap.uv <= target) {
        /* drop value from the nil-rated lines, then buy one unit of the taxable item */
        var needed = cheap.uv, idx = lines.length - 1;
        while (needed > 0 && idx >= 0) {
          var l = lines[idx], uvl = unitValue(l.item, o.basisInclGst), stl = coarseStep(l.item, o);
          var give2 = Math.min(l.qty, floorTo(needed / uvl, stl) + stl);
          l.qty = round3(Math.max(0, l.qty - give2));
          needed = round2(needed - give2 * uvl);
          idx--;
        }
        lines = lines.filter(function (x) { return x.qty > 1e-9; });
        lines.push({ item: cheap.p, qty: coarseStep(cheap.p, o) });
        byKey = {}; lines.forEach(function (x) { byKey[x.item.key] = x; });
        totals = evaluate(lines, o);
        /* re-close whatever is left */
        remaining = round2(target + allowance - totals.gross);
        if (remaining > 0) { close(onInvoice, coarse, true, 40); close(onInvoice, fine, false, 40); }
        totals = evaluate(lines, o);
      }
    }

    /* 6. take the stock, never below zero */
    lines.forEach(function (l) {
      l.item.left = round3(Math.max(l.item.floor, l.item.left - l.qty));
    });

    var diff = round2(target - totals.grand);
    var status = lines.length === 0 ? (avail.length ? 'no-fit' : 'no-stock')
      : (Math.abs(diff) < o.tolerance ? 'ok' : 'short');
    var reason = '';
    if (status !== 'ok') {
      var fineLeft = pool.filter(function (p) { return isDecimalUnit(p.uqc) && freeRoom(p) > 1e-9 && p.rate > 0; });
      if (!avail.length) reason = o.minClosing > 0
        ? 'every item is down to the ' + o.minClosing + ' units that must stay in stock'
        : 'no stock left';
      else if (lines.length === 0) reason = 'the target is smaller than one unit of anything in stock';
      else if (!fineLeft.length) reason = 'no decimal-unit (KGS/LTR…) stock left to fine-tune with';
      else reason = 'the stock still on hand cannot add up to this target';
    }
    return {
      lines: lines.map(function (l) { return { item: l.item, qty: l.qty }; }),
      target: round2(target), totals: totals, diff: diff, status: status, reason: reason
    };
  }

  /* whole batch: targets in order, stock carried across */
  function run(items, targets, options) {
    var o = Object.assign({}, DEFAULTS, options || {});
    var rng = rngFrom(o.seed);
    var keep = Math.max(0, Number(o.minClosing) || 0);
    var pool = items.map(function (it, i) {
      var stock = Number(it.stock) || 0;
      return {
        key: 'i' + i, desc: it.desc, hsn: it.hsn, uqc: it.uqc,
        rate: Number(it.rate) || 0, gst: Number(it.gst) || 0,
        opening: stock, left: stock,
        floor: stock >= 1e9 ? 0 : Math.min(keep, stock),   /* never more than the item has */
        lag: 0
      };
    });
    /* sellable value = what is above the minimum closing quantity */
    var stockValue = pool.reduce(function (a, p) {
      return a + (p.opening >= 1e9 ? 0 : Math.max(0, p.opening - p.floor) * unitValue(p, o.basisInclGst));
    }, 0);
    var targetTotal = targets.reduce(function (a, t) { return a + (Number(t.target) || 0); }, 0);

    var matched = 0, short = 0, none = 0, invoiced = 0, negative = 0, done = 0;
    var out = targets.map(function (t) {
      /* pace: how much of the run is behind us vs how much of each item is gone */
      if (o.pace) {
        var left = Math.max(1, targetTotal - done);
        o.paceShare = Math.max(0.004, Math.min(1, 2.5 * (Number(t.target) || 0) / left));
        var expected = targetTotal > 0 ? Math.min(1, done / targetTotal) : 0;
        pool.forEach(function (p) {
          var cap = Math.max(0, p.opening - p.floor);
          var usedFrac = cap > 0 ? Math.min(1, (p.opening - p.left) / cap) : 1;
          p.lag = expected - usedFrac;
        });
      }
      done += Number(t.target) || 0;
      var plan = planInvoice(pool, Number(t.target) || 0, o, rng);
      plan.meta = t;
      invoiced += plan.totals.grand;
      if (plan.status === 'ok') matched++;
      else if (plan.status === 'short') short++;
      else none++;
      return plan;
    });
    pool.forEach(function (p) {
      if (p.left < p.floor - 1e-9) negative++;
      p.left = Math.max(p.floor, round3(p.left));
    });

    var decimalLeft = pool.filter(function (p) { return isDecimalUnit(p.uqc) && freeRoom(p) > 1e-6; });
    return {
      plans: out,
      stock: pool.map(function (p) {
        return {
          desc: p.desc, uqc: p.uqc, opening: p.opening,
          used: round3(p.opening - p.left), left: round3(p.left),
          minKeep: p.floor, sellable: round3(Math.max(0, p.left - p.floor))
        };
      }),
      summary: {
        stockValue: round2(stockValue), targetTotal: round2(targetTotal), invoiced: round2(invoiced),
        matched: matched, short: short, none: none, negativeStock: negative,
        minClosing: keep,
        itemsAtFloor: pool.filter(function (p) { return freeRoom(p) <= 1e-9 && p.opening < 1e9; }).length,
        itemsTotal: pool.length,
        decimalItemsLeft: decimalLeft.length,
        decimalItemsTotal: pool.filter(function (p) { return isDecimalUnit(p.uqc); }).length
      },
      options: o
    };
  }

  return {
    run: run, planInvoice: planInvoice, evaluate: evaluate,
    isKgs: isKgs, isDecimalUnit: isDecimalUnit, DEFAULTS: DEFAULTS
  };
})();
