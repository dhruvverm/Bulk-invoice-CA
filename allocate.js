/* allocate.js — target-amount invoice engine
   Given an item master (rate, GST, opening stock) and a target amount per invoice,
   work out which items and what quantities land the invoice within the tolerance of
   the target without ever exceeding available stock.

   Rules (same as the workbook):
   - invoice total is kept AT OR BELOW the target; shortfall under the tolerance (default Rs 1)
   - items per invoice vary; not a fixed count
   - a line keeps at least `minUnits` units when that item has that much stock and the
     target can afford it
   - KGS lines may carry decimals (coarse step 0.1, fine step 0.001 for the balancing line);
     every other UQC is whole numbers
   - stock is consumed across invoices in order; later invoices only see what is left
*/
var ALLOC = (function () {
  'use strict';

  function round2(n) { return Math.round((Number(n) + Number.EPSILON) * 100) / 100; }
  function round3(n) { return Math.round((Number(n) + Number.EPSILON) * 1000) / 1000; }
  function floorTo(v, step) { return Math.floor(v / step + 1e-9) * step; }
  function isKgs(u) { return /^\s*(KGS|KG|KILOGRAM)/i.test(String(u || '')); }

  var DEFAULTS = {
    basisInclGst: true,   /* target is the invoice total incl. GST; false = taxable value */
    tolerance: 1,         /* rupees */
    minUnits: 5,
    minLines: 2,
    maxLines: 6,
    kgsStep: 0.1,         /* normal KGS quantities */
    kgsFine: 0.001,       /* balancing line */
    roundOff: true,       /* invoice total rounded to whole rupees */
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
  function shuffle(arr, rng) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1)); var t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  }

  function unitValue(it, basisInclGst) {
    return basisInclGst ? it.rate * (1 + (Number(it.gst) || 0) / 100) : it.rate;
  }
  function coarseStep(it, o) { return isKgs(it.uqc) ? o.kgsStep : 1; }
  function fineStep(it, o) { return isKgs(it.uqc) ? o.kgsFine : 1; }

  /* what the invoice actually totals — mirrors INV.compute() */
  function evaluate(lines, o) {
    var taxable = 0, tax = 0;
    lines.forEach(function (l) {
      var amt = round2(l.qty * l.item.rate);
      taxable += amt;
      tax += round2(amt * (Number(l.item.gst) || 0) / 100);
    });
    taxable = round2(taxable); tax = round2(tax);
    var gross = round2(taxable + tax);
    return { taxable: taxable, tax: tax, gross: gross, grand: o.roundOff ? Math.round(gross) : gross };
  }

  /* one invoice */
  function planInvoice(pool, target, opts, rng) {
    var o = opts;
    var avail = pool.filter(function (p) { return p.left > 1e-9 && p.rate > 0; });
    if (!avail.length || !(target > 0)) {
      return { lines: [], target: target, totals: evaluate([], o), diff: target, status: 'no-stock' };
    }

    /* the balancing item: the one whose smallest possible step is worth the least.
       It is kept as a normal line, so the fine adjustment hides inside its quantity. */
    var balancer = null, bestInc = Infinity;
    avail.forEach(function (p) {
      var inc = unitValue(p, o.basisInclGst) * fineStep(p, o);
      if (inc < bestInc - 1e-12) { bestInc = inc; balancer = p; }
    });

    var want = Math.min(avail.length, o.minLines + Math.floor(rng() * (o.maxLines - o.minLines + 1)));
    var chosen = shuffle(avail.slice(), rng).slice(0, want);
    if (balancer && chosen.indexOf(balancer) === -1) chosen[chosen.length - 1] = balancer;

    var lines = [], byKey = {};
    function qtyOf(p) { return byKey[p.key] ? byKey[p.key].qty : 0; }
    function addQty(p, q) {
      if (byKey[p.key]) byKey[p.key].qty = round3(byKey[p.key].qty + q);
      else { byKey[p.key] = { item: p, qty: round3(q) }; lines.push(byKey[p.key]); }
    }
    function room(p) { return p.left - qtyOf(p); }

    var remaining = target;

    /* 1. spread the target over the chosen lines, coarse steps, >= minUnits where it fits */
    chosen.forEach(function (p, idx) {
      var leftLines = chosen.length - idx;
      var uv = unitValue(p, o.basisInclGst), st = coarseStep(p, o);
      var share = remaining * (0.55 + rng() * 0.9) / (leftLines + 0.6);
      var qty = floorTo(Math.min(share / uv, p.left, remaining / uv), st);
      if (qty > 0 && qty < o.minUnits && p.left >= o.minUnits && o.minUnits * uv <= remaining) {
        qty = floorTo(Math.min(o.minUnits, p.left, remaining / uv), st);
      }
      if (qty <= 0) return;
      addQty(p, qty);
      remaining = round2(remaining - qty * uv);
    });

    /* 2. close the gap. Coarse steps on the lines already on the invoice first (keeps
          quantities natural), then fine steps, then — only if still short — a new line. */
    function close(cands, stepOf, limit) {
      var guard = 0, added = 0;
      while (remaining > 1e-9 && guard++ < limit) {
        var best = null;
        cands().forEach(function (p) {
          var st = stepOf(p), uv = unitValue(p, o.basisInclGst), inc = uv * st;
          if (room(p) < st - 1e-9 || inc > remaining + 1e-9) return;
          if (!best || inc > best.inc + 1e-12) best = { p: p, inc: inc, st: st };
        });
        if (!best) return added;
        var n = Math.min(Math.floor(remaining / best.inc + 1e-9), Math.floor(room(best.p) / best.st + 1e-9));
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
    /* rounding the invoice off to whole rupees lets us aim a shade above the target */
    var allowance = o.roundOff ? 0.49 : 0;

    for (var pass = 0; pass < 8; pass++) {
      /* re-sync the budget against what the invoice really totals, so per-line GST
         rounding cannot leave a rupee on the table */
      var now = evaluate(lines, o);
      remaining = round2(target + allowance - now.gross);
      if (remaining <= 1e-9) break;
      var moved = close(onInvoice, coarse, 60) + close(onInvoice, fine, 60);
      if (!moved && remaining >= o.tolerance) {
        moved += close(anyItem, coarse, 40) + close(anyItem, fine, 40);
      }
      if (!moved) break;
    }

    /* 3. real totals; per-line GST rounding or the round-off line can tip a rupee over
          the target — trim the finest line back until it sits at or below it */
    var totals = evaluate(lines, o), trims = 0;
    while (totals.grand > target + 1e-9 && trims++ < 30 && lines.length) {
      var cut = null;
      for (var i = lines.length - 1; i >= 0; i--) {
        var f = fineStep(lines[i].item, o);
        if (lines[i].qty > f - 1e-9) { cut = { line: lines[i], f: f }; break; }
      }
      if (!cut) break;
      cut.line.qty = round3(cut.line.qty - cut.f);
      if (cut.line.qty <= 1e-9) {
        delete byKey[cut.line.item.key];
        lines.splice(lines.indexOf(cut.line), 1);
      }
      totals = evaluate(lines, o);
    }

    /* 4. consume the stock */
    lines.forEach(function (l) { l.item.left = round3(l.item.left - l.qty); });

    var diff = round2(target - totals.grand);
    return {
      lines: lines.map(function (l) { return { item: l.item, qty: l.qty }; }),
      target: round2(target), totals: totals, diff: diff,
      status: lines.length === 0 ? (avail.length ? 'no-fit' : 'no-stock')
        : (Math.abs(diff) < o.tolerance ? 'ok' : 'short')
    };
  }

  /* whole batch: targets in order, stock carried across */
  function run(items, targets, options) {
    var o = Object.assign({}, DEFAULTS, options || {});
    var rng = rngFrom(o.seed);
    var pool = items.map(function (it, i) {
      return {
        key: 'i' + i, desc: it.desc, hsn: it.hsn, uqc: it.uqc,
        rate: Number(it.rate) || 0, gst: Number(it.gst) || 0,
        opening: Number(it.stock) || 0, left: Number(it.stock) || 0
      };
    });
    var out = targets.map(function (t) {
      var plan = planInvoice(pool, Number(t.target) || 0, o, rng);
      plan.meta = t;
      return plan;
    });
    return {
      plans: out,
      stock: pool.map(function (p) {
        return { desc: p.desc, uqc: p.uqc, opening: p.opening, used: round3(p.opening - p.left), left: round3(p.left) };
      }),
      options: o
    };
  }

  return { run: run, planInvoice: planInvoice, evaluate: evaluate, isKgs: isKgs, DEFAULTS: DEFAULTS };
})();
