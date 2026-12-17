/* target.js — "Targets → invoices" mode: Item Master + target amounts, allocated by ALLOC */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var BIG = 1e9;   /* stands in for "stock not tracked" */

  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
  function attr(s) { return esc(s).replace(/"/g, '&quot;'); }
  function num(v) {
    if (v === null || v === undefined) return 0;
    var n = parseFloat(String(v).replace(/[₹,\s]/g, '').replace(/[()]/g, ''));
    return isFinite(n) ? n : 0;
  }
  function round2(n) { return Math.round((Number(n) + Number.EPSILON) * 100) / 100; }

  /* ---------------- generic sheet importer ---------------- */
  function Importer(cfg) {
    var self = this;
    this.cfg = cfg; this.wb = null; this.headers = []; this.rows = []; this.map = {};
    var drop = $(cfg.dropId), file = $(cfg.fileId);
    drop.onclick = function () { file.click(); };
    file.onchange = function () { if (this.files[0]) self.load(this.files[0]); };
    ['dragenter', 'dragover'].forEach(function (ev) {
      drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add('over'); });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove('over'); });
    });
    drop.addEventListener('drop', function (e) {
      if (e.dataTransfer.files && e.dataTransfer.files[0]) self.load(e.dataTransfer.files[0]);
    });
    $(cfg.sheetId).onchange = function () { self.readSheet(); };
    $(cfg.headerId).onchange = function () { self.readSheet(); };
  }
  Importer.prototype.load = function (f) {
    var self = this, r = new FileReader();
    r.onload = function (e) {
      try { self.loadBuffer(new Uint8Array(e.target.result), f.name); }
      catch (err) { INVTOOL.toast('Could not read that file: ' + err.message); }
    };
    r.readAsArrayBuffer(f);
  };
  Importer.prototype.loadBuffer = function (buf, name) {
    this.wb = XLSX.read(buf, { type: 'array', cellDates: true });
    this.name = name || 'file';
    var sel = $(this.cfg.sheetId); sel.innerHTML = '';
    this.wb.SheetNames.forEach(function (n) {
      var o = document.createElement('option'); o.value = n; o.textContent = n; sel.appendChild(o);
    });
    $(this.cfg.pickId).classList.remove('hidden');
    this.readSheet();
  };
  Importer.prototype.readSheet = function () {
    if (!this.wb) return;
    var ws = this.wb.Sheets[$(this.cfg.sheetId).value];
    var aoa = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' });
    var hr = Math.max(1, Number($(this.cfg.headerId).value) || 1);
    this.headers = (aoa[hr - 1] || []).map(function (h, i) { return String(h || '').trim() || ('Column ' + (i + 1)); });
    this.rows = aoa.slice(hr).filter(function (row) {
      return row.some(function (c) { return String(c).trim() !== ''; });
    });
    this.autoMap(); this.renderMap();
    if (this.cfg.onChange) this.cfg.onChange(this);
  };
  Importer.prototype.autoMap = function () {
    var self = this; this.map = {}; var used = {};
    this.cfg.fields.forEach(function (f) {
      for (var i = 0; i < self.headers.length; i++) {
        if (used[i]) continue;
        if (f.re.test(self.headers[i])) { self.map[f.k] = i; used[i] = true; break; }
      }
    });
  };
  Importer.prototype.renderMap = function () {
    var self = this, g = $(this.cfg.mapId); g.innerHTML = '';
    this.cfg.fields.forEach(function (f) {
      var wrap = document.createElement('label'); wrap.textContent = f.label;
      var sel = document.createElement('select');
      sel.innerHTML = '<option value="">— none —</option>' + self.headers.map(function (h, i) {
        return '<option value="' + i + '">' + esc(h) + '</option>';
      }).join('');
      sel.value = self.map[f.k] != null ? self.map[f.k] : '';
      sel.onchange = function () {
        self.map[f.k] = sel.value === '' ? null : Number(sel.value);
        if (self.cfg.onChange) self.cfg.onChange(self);
      };
      wrap.appendChild(sel); g.appendChild(wrap);
    });
  };
  Importer.prototype.cell = function (row, k) {
    return this.map[k] == null ? '' : (row[this.map[k]] === undefined ? '' : row[this.map[k]]);
  };

  /* ---------------- the two importers ---------------- */
  var ITEM_FIELDS = [
    { k: 'desc', label: 'Item / Description', re: /item|desc|particular|product|goods|name/i },
    { k: 'hsn', label: 'HSN/SAC', re: /hsn|sac/i },
    { k: 'uqc', label: 'UQC / unit', re: /uqc|unit|uom|^per$/i },
    { k: 'rate', label: 'Rate', re: /rate|price|mrp|value/i },
    { k: 'gst', label: 'GST %', re: /gst|tax/i },
    { k: 'stock', label: 'Opening stock', re: /stock|balance|qty|quantity/i }
  ];
  var TARGET_FIELDS = [
    { k: 'invNo', label: 'Invoice No.', re: /invoice\s*(no|#|num)|bill\s*(no|#)|voucher|^inv/i },
    { k: 'date', label: 'Date', re: /date/i },
    { k: 'party', label: 'Party / Buyer', re: /party|customer|buyer|client|name/i },
    { k: 'gstin', label: 'Buyer GSTIN', re: /gstin|uin/i },
    { k: 'state', label: 'Buyer state', re: /state(?!.*code)/i },
    { k: 'code', label: 'Buyer state code', re: /state.*code|^code$/i },
    { k: 'target', label: 'Target amount', re: /target|amount|value|total/i }
  ];

  var itemImp, tgImp, TARGETS = [], RESULT = null, INVOICES = [];

  function items() {
    if (!itemImp || !itemImp.rows.length) return [];
    return itemImp.rows.map(function (row) {
      var stockMapped = itemImp.map.stock != null;
      return {
        desc: String(itemImp.cell(row, 'desc') || '').trim() || 'Item',
        hsn: String(itemImp.cell(row, 'hsn') || '').trim(),
        uqc: String(itemImp.cell(row, 'uqc') || '').trim(),
        rate: num(itemImp.cell(row, 'rate')),
        gst: num(itemImp.cell(row, 'gst')),
        stock: stockMapped ? num(itemImp.cell(row, 'stock')) : BIG
      };
    }).filter(function (it) { return it.rate > 0; });
  }

  function itemSummary() {
    var list = items(), box = $('tmSummary');
    if (!list.length) { box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    var withStock = list.filter(function (i) { return i.stock > 0; });
    var value = list.reduce(function (a, i) { return a + (i.stock >= BIG ? 0 : i.stock * i.rate); }, 0);
    var kgs = list.filter(function (i) { return ALLOC.isDecimalUnit(i.uqc); }).length;
    box.innerHTML = '<b>' + list.length + ' items</b> · ' + withStock.length + ' with stock · ' + kgs + ' in decimal units (KGS/LTR…) · ' +
      (itemImp.map.stock == null ? '<span class="warn">no stock column mapped — stock will not be limited</span>'
        : 'stock value <b>₹ ' + INV.money(value) + '</b>');
  }

  /* ---------------- targets ---------------- */
  function renderTargets() {
    var b = $('tgBody'); b.innerHTML = '';
    TARGETS.forEach(function (t, i) {
      var tr = document.createElement('tr');
      tr.innerHTML = '<td>' + (i + 1) + '</td>' +
        '<td><input class="cell t-no" data-i="' + i + '" value="' + attr(t.invNo || '') + '" style="width:92px"></td>' +
        '<td><input class="cell t-date" data-i="' + i + '" value="' + attr(INV.tallyDate(t.date)) + '" style="width:88px"></td>' +
        '<td><input class="cell t-party" data-i="' + i + '" value="' + attr(t.party || '') + '" style="width:150px"></td>' +
        '<td class="num"><input class="cell t-amt num" data-i="' + i + '" value="' + attr(t.target) + '" style="width:100px;text-align:right"></td>' +
        '<td><button class="btn sm" data-del="' + i + '">✕</button></td>';
      b.appendChild(tr);
    });
    $('tgWrap').classList.toggle('hidden', !TARGETS.length);
    var sum = TARGETS.reduce(function (a, t) { return a + (Number(t.target) || 0); }, 0);
    $('tgFoot').innerHTML = TARGETS.length ? '<b>' + TARGETS.length + '</b> targets · total <b>₹ ' + INV.money(sum) + '</b>' : '';
  }

  function targetsFromSheet() {
    if (!tgImp || !tgImp.rows.length || tgImp.map.target == null) return;
    var S = INVTOOL.settings();
    TARGETS = tgImp.rows.map(function (row, i) {
      return {
        invNo: String(tgImp.cell(row, 'invNo') || '').trim(),
        date: String(tgImp.cell(row, 'date') || '').trim() || S.defaults.date,
        party: String(tgImp.cell(row, 'party') || '').trim(),
        gstin: String(tgImp.cell(row, 'gstin') || '').trim(),
        state: String(tgImp.cell(row, 'state') || '').trim(),
        code: String(tgImp.cell(row, 'code') || '').trim(),
        target: num(tgImp.cell(row, 'target'))
      };
    }).filter(function (t) { return t.target > 0; });
    renderTargets();
  }

  function quickTargets() {
    var n = Math.max(1, Number($('qNum').value) || 1);
    var total = Number($('qTotal').value) || 0;
    var party = $('qParty').value.trim();
    var start = $('qDate').value || INVTOOL.settings().defaults.date;
    var prefix = $('qPrefix').value || INVTOOL.settings().defaults.prefix || '';
    var vary = $('qVary').checked;
    if (total <= 0) return INVTOOL.toast('Put in the total amount to split');

    var w = [], sum = 0;
    for (var i = 0; i < n; i++) { var x = vary ? 0.6 + Math.random() * 0.8 : 1; w.push(x); sum += x; }
    var amounts = w.map(function (x) { return Math.max(1, Math.round(total * x / sum)); });
    var drift = amounts.reduce(function (a, b) { return a + b; }, 0) - total;
    amounts[n - 1] = Math.max(1, amounts[n - 1] - drift);

    var d0 = new Date(start);
    TARGETS = amounts.map(function (amt, i) {
      var d = new Date(d0.getTime()); d.setDate(d.getDate() + i);
      return {
        invNo: prefix + (i + 1), date: d.toISOString().slice(0, 10),
        party: party, gstin: '', state: '', code: '', target: amt
      };
    });
    renderTargets();
  }

  /* ---------------- options ---------------- */
  function options() {
    var S = INVTOOL.settings();
    return {
      basisInclGst: $('oBasis').value === 'total',
      tolerance: Math.max(0.01, Number($('oTol').value) || 1),
      minUnits: Math.max(0, Number($('oMin').value) || 0),
      minLines: Math.max(1, Number($('oLinesMin').value) || 1),
      maxLines: Math.max(1, Number($('oLinesMax').value) || 1),
      kgsStep: Number($('oKgs').value) || 0.1,
      kgsFine: Number($('oFine').value) || 0.001,
      reserveFrac: Number($('oReserve').value) || 0,
      minClosing: Math.max(0, Number($('oKeep').value) || 0),
      pace: $('oPace').checked,
      mixTaxFree: $('oMixFree').checked,
      polish: $('oPolish').checked,
      roundOff: !!S.defaults.roundOff,
      seed: Number($('oSeed').value) || 1
    };
  }

  /* ---------------- generate ---------------- */
  function invoiceFrom(plan, i) {
    var S = INVTOOL.settings(), m = plan.meta || {};
    var buyer = {
      name: m.party || S.buyer.name,
      address: S.buyer.address,
      gstin: m.gstin || S.buyer.gstin,
      state: m.state || S.buyer.state,
      stateCode: m.code || S.buyer.stateCode
    };
    return {
      invNo: m.invNo || ((S.defaults.prefix || '') + (Number(S.defaults.start || 1) + i)),
      date: m.date || S.defaults.date,
      buyer: buyer,
      consignee: S.buyer.sameShip ? buyer : {
        name: S.buyer.shipName || buyer.name, address: S.buyer.shipAddress || buyer.address,
        gstin: buyer.gstin, state: buyer.state, stateCode: buyer.stateCode
      },
      placeOfSupply: S.buyer.pos || buyer.state,
      terms: S.defaults.terms, mode: S.defaults.mode,
      items: plan.lines.map(function (l) {
        return {
          desc: l.item.desc, sub: S.defaults.sub || '', hsn: l.item.hsn,
          gstRate: l.item.gst, qty: l.qty, unit: l.item.uqc,
          rate: l.item.rate, amount: round2(l.qty * l.item.rate)
        };
      })
    };
  }

  function generate() {
    var list = items();
    if (!list.length) return INVTOOL.toast('Import the Item Master first');
    if (!TARGETS.length) return INVTOOL.toast('Add some targets first');
    INVTOOL.busy(true, 'Allocating ' + TARGETS.length + ' invoices…');
    setTimeout(function () {
      try {
        RESULT = ALLOC.run(list, TARGETS, options());
        var S = INVTOOL.settings();
        INVOICES = RESULT.plans.map(function (p, i) {
          var inv = invoiceFrom(p, i);
          inv.totals = INV.compute(inv, S);
          inv.plan = p;
          return inv;
        });
        renderOut();
        $('cardOut').classList.remove('hidden');
        $('cardOut').scrollIntoView({ behavior: 'smooth', block: 'start' });
      } catch (e) { INVTOOL.toast('Allocation failed: ' + e.message); console.error(e); }
      INVTOOL.busy(false);
    }, 20);
  }

  function statusTag(inv) {
    var p = inv.plan, diff = round2(p.target - inv.totals.grand);
    var why = p.reason ? ' title="' + attr(p.reason) + '"' : '';
    if (p.status === 'no-stock') return '<span class="tag bad"' + why + '>no stock left</span>';
    if (p.status === 'no-fit') return '<span class="tag bad"' + why + '>target too small</span>';
    if (Math.abs(diff) < options().tolerance) return '<span class="tag ok">✔ matched</span>';
    return '<span class="tag short"' + why + '>short by ₹ ' + INV.money(diff) + '</span>';
  }

  function renderOut() {
    var body = $('outBody'); body.innerHTML = '';
    var tol = options().tolerance, matched = 0, short = 0, none = 0, sumT = 0, sumG = 0;
    INVOICES.forEach(function (inv, idx) {
      var p = inv.plan, diff = round2(p.target - inv.totals.grand);
      sumT += p.target; sumG += inv.totals.grand;
      if (p.status === 'no-stock' || p.status === 'no-fit') none++;
      else if (Math.abs(diff) < tol) matched++; else short++;
      var tr = document.createElement('tr');
      tr.innerHTML =
        '<td><input type="checkbox" class="opick" data-i="' + idx + '" checked></td>' +
        '<td>' + esc(inv.invNo) + '</td>' +
        '<td>' + esc(INV.tallyDate(inv.date)) + '</td>' +
        '<td class="party" title="' + attr(inv.buyer.name) + '">' + esc(inv.buyer.name) + '</td>' +
        '<td class="num">' + inv.items.length + '</td>' +
        '<td class="num">' + INV.money(p.target) + '</td>' +
        '<td class="num"><b>' + INV.money(inv.totals.grand) + '</b></td>' +
        '<td class="num">' + (diff ? INV.money(diff) : '0.00') + '</td>' +
        '<td>' + statusTag(inv) + '</td>' +
        '<td><button class="btn sm" data-oprev="' + idx + '">👁 Preview</button> ' +
        '<button class="btn sm primary" data-opdf="' + idx + '">⬇ PDF</button></td>';
      body.appendChild(tr);
    });
    $('outChips').innerHTML =
      '<span class="tag ok">' + matched + ' matched</span>' +
      (short ? '<span class="tag short">' + short + ' short</span>' : '') +
      (none ? '<span class="tag bad">' + none + ' not possible</span>' : '');
    $('outFoot').innerHTML = '<b>' + INVOICES.length + '</b> invoices · targets <b>₹ ' + INV.money(sumT) +
      '</b> · invoiced <b>₹ ' + INV.money(sumG) + '</b> · difference <b>₹ ' + INV.money(sumT - sumG) + '</b>';
    renderCapacity(matched, short, none, sumT);

    var sb = $('stockBody'); sb.innerHTML = '';
    (RESULT ? RESULT.stock : []).forEach(function (s) {
      var tr = document.createElement('tr');
      tr.innerHTML = '<td>' + esc(s.desc) + '</td><td>' + esc(INV.unitCode(s.uqc)) + '</td>' +
        '<td class="num">' + (s.opening >= BIG ? '—' : s.opening) + '</td>' +
        '<td class="num">' + s.used + '</td>' +
        '<td class="num"><b>' + (s.left >= BIG ? '—' : s.left) + '</b></td>' +
        '<td class="num">' + (s.opening >= BIG ? '—' : (s.minKeep || 0)) + '</td>';
      sb.appendChild(tr);
    });
  }

  /* why some invoices could not reach their target, in plain words */
  function renderCapacity(matched, short, none, sumT) {
    var box = $('capacity');
    if (!box) {
      box = document.createElement('div'); box.id = 'capacity'; box.className = 'capacity';
      $('outFoot').parentNode.insertBefore(box, $('outFoot').nextSibling);
    }
    var sum = RESULT ? RESULT.summary : null;
    if (!sum) { box.className = 'capacity'; box.textContent = ''; return; }
    var reasons = {};
    INVOICES.forEach(function (inv) { if (inv.plan.reason) reasons[inv.plan.reason] = (reasons[inv.plan.reason] || 0) + 1; });
    var msg = 'Sellable stock (above the ' + sum.minClosing + ' kept on every item) is worth <b>₹ ' + INV.money(sum.stockValue) + '</b>' +
      (sum.stockValue ? ' against targets of <b>₹ ' + INV.money(sum.targetTotal) + '</b>' : '') + '. ' +
      'Decimal-unit items left: <b>' + sum.decimalItemsLeft + ' of ' + sum.decimalItemsTotal + '</b>' +
      ' — those are what let an invoice land exactly. Items already down to the minimum: <b>' +
      sum.itemsAtFloor + ' of ' + sum.itemsTotal + '</b>.';
    if (!short && !none) {
      box.className = 'capacity';
      box.innerHTML = '✔ Every invoice hit its target. ' + msg;
      return;
    }
    var list = Object.keys(reasons).map(function (r) { return reasons[r] + ' × ' + r; }).join('; ');
    box.className = 'capacity ' + (none ? 'bad' : 'warn');
    box.innerHTML = (short + none) + ' of ' + INVOICES.length + ' invoices could not reach their target — ' +
      esc(list) + '.<br>' + msg +
      (sum.decimalItemsLeft === 0 && sum.decimalItemsTotal > 0
        ? '<br><b>Tip:</b> add stock to a cheap KGS/LTR item (or raise “Stock held back for adjusting”) and the exact match comes back.'
        : '');
  }

  function pickedOut() {
    var sel = [].slice.call(document.querySelectorAll('.opick')).filter(function (c) { return c.checked; })
      .map(function (c) { return INVOICES[Number(c.dataset.i)]; })
      .filter(function (inv) { return inv.items.length; });
    return sel.length ? sel : INVOICES.filter(function (inv) { return inv.items.length; });
  }

  /* ---------------- wiring ---------------- */
  function wire() {
    document.querySelectorAll('.mode-btn').forEach(function (b) {
      b.onclick = function () {
        document.querySelectorAll('.mode-btn').forEach(function (x) { x.classList.remove('active'); });
        b.classList.add('active');
        $('modeSheet').classList.toggle('hidden', b.dataset.mode !== 'sheet');
        $('modeTarget').classList.toggle('hidden', b.dataset.mode !== 'target');
      };
    });

    itemImp = new Importer({
      dropId: 'tmDrop', fileId: 'tmFile', pickId: 'tmPick', sheetId: 'tmSheet',
      headerId: 'tmHeader', mapId: 'tmMap', fields: ITEM_FIELDS, onChange: itemSummary
    });
    tgImp = new Importer({
      dropId: 'tgDrop', fileId: 'tgFile', pickId: 'tgPick', sheetId: 'tgSheet',
      headerId: 'tgHeader', mapId: 'tgMap', fields: TARGET_FIELDS, onChange: targetsFromSheet
    });

    $('qMake').onclick = quickTargets;
    $('qDate').value = INVTOOL.settings().defaults.date;
    $('qPrefix').value = INVTOOL.settings().defaults.prefix || '';

    $('tgBody').addEventListener('change', function (e) {
      var el = e.target, i = Number(el.dataset.i);
      if (el.classList.contains('t-no')) TARGETS[i].invNo = el.value;
      if (el.classList.contains('t-date')) TARGETS[i].date = el.value;
      if (el.classList.contains('t-party')) TARGETS[i].party = el.value;
      if (el.classList.contains('t-amt')) { TARGETS[i].target = num(el.value); renderTargets(); }
    });
    $('tgBody').addEventListener('click', function (e) {
      var d = e.target.closest('[data-del]');
      if (d) { TARGETS.splice(Number(d.dataset.del), 1); renderTargets(); }
    });

    $('btnGenerate').onclick = generate;
    $('outBody').addEventListener('click', function (e) {
      var p = e.target.closest('[data-oprev]'), f = e.target.closest('[data-opdf]');
      if (p) INVTOOL.preview(INVOICES[Number(p.dataset.oprev)]);
      if (f) INVTOOL.download(INVOICES[Number(f.dataset.opdf)]);
    });
    $('outAll').onchange = function () {
      var v = this.checked;
      [].slice.call(document.querySelectorAll('.opick')).forEach(function (c) { c.checked = v; });
    };
    $('btnOutZip').onclick = function () { INVTOOL.zip(pickedOut()); };
    $('btnOutMerged').onclick = function () { INVTOOL.merged(pickedOut()); };
  }

  wire();

  window.__TARGET = {
    get targets() { return TARGETS; }, set targets(v) { TARGETS = v; renderTargets(); },
    get invoices() { return INVOICES; }, get result() { return RESULT; },
    items: items, generate: generate, quick: quickTargets,
    loadItems: function (buf, name) { itemImp.loadBuffer(buf, name); },
    loadTargets: function (buf, name) { tgImp.loadBuffer(buf, name); },
    mapOf: function (which) { return which === 'items' ? itemImp.map : tgImp.map; }
  };
})();
