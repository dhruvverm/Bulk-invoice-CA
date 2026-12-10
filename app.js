/* app.js — import excel, map columns, list payments, download invoices */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var KEY = 'invtool.settings.v1';

  /* ---------------- settings ---------------- */
  var DEFAULTS = {
    seller: {
      name: 'YOUR FIRM NAME',
      address: 'Address line 1\nAddress line 2',
      state: '', code: '',
      email: '',
      gstin: '', pan: ''
    },
    bank: { bank: '', ac: '', ifsc: '', upi: '' },
    buyer: {
      name: 'Customer Name',
      address: 'Customer address line 1\nCity - PIN code',
      gstin: '', state: '', stateCode: '', pos: '',
      sameShip: true, shipName: '', shipAddress: ''
    },
    defaults: {
      prefix: '26-27/', start: 1, date: new Date().toISOString().slice(0, 10), gst: 0,
      desc: 'Supply of Goods', sub: '', terms: '', mode: '',
      roundOff: true, hsnSummary: true, declaration: '',
      footer: 'This is a Computer Generated Invoice', signImg: ''
    }
  };
  var S = load();

  function load() {
    try {
      var raw = localStorage.getItem(KEY);
      if (!raw) return JSON.parse(JSON.stringify(DEFAULTS));
      var o = JSON.parse(raw);
      return {
        seller: Object.assign({}, DEFAULTS.seller, o.seller),
        bank: Object.assign({}, DEFAULTS.bank, o.bank),
        buyer: Object.assign({}, DEFAULTS.buyer, o.buyer),
        defaults: Object.assign({}, DEFAULTS.defaults, o.defaults)
      };
    } catch (e) { return JSON.parse(JSON.stringify(DEFAULTS)); }
  }
  function save() { localStorage.setItem(KEY, JSON.stringify(S)); }

  function fillForm() {
    $('s_name').value = S.seller.name; $('s_addr').value = S.seller.address;
    $('s_state').value = S.seller.state; $('s_code').value = S.seller.code;
    $('s_email').value = S.seller.email; $('s_gstin').value = S.seller.gstin; $('s_pan').value = S.seller.pan;
    $('b_bank').value = S.bank.bank; $('b_ac').value = S.bank.ac; $('b_ifsc').value = S.bank.ifsc; $('b_upi').value = S.bank.upi;
    $('c_name').value = S.buyer.name; $('c_addr').value = S.buyer.address; $('c_gstin').value = S.buyer.gstin;
    $('c_state').value = S.buyer.state; $('c_code').value = S.buyer.stateCode; $('c_pos').value = S.buyer.pos;
    $('c_sameShip').checked = !!S.buyer.sameShip; $('c_shipname').value = S.buyer.shipName; $('c_shipaddr').value = S.buyer.shipAddress;
    $('d_prefix').value = S.defaults.prefix; $('d_start').value = S.defaults.start; $('d_date').value = S.defaults.date;
    $('d_gst').value = S.defaults.gst; $('d_desc').value = S.defaults.desc; $('d_sub').value = S.defaults.sub;
    $('d_terms').value = S.defaults.terms; $('d_mode').value = S.defaults.mode;
    $('d_round').checked = !!S.defaults.roundOff; $('d_hsnsum').checked = !!S.defaults.hsnSummary;
    $('d_decl').value = S.defaults.declaration; $('d_footer').value = S.defaults.footer;
    $('signPrev').innerHTML = S.defaults.signImg ? '<img src="' + S.defaults.signImg + '">' : '';
  }
  function readForm() {
    S.seller = { name: $('s_name').value, address: $('s_addr').value, state: $('s_state').value, code: $('s_code').value,
      email: $('s_email').value, gstin: $('s_gstin').value, pan: $('s_pan').value };
    S.bank = { bank: $('b_bank').value, ac: $('b_ac').value, ifsc: $('b_ifsc').value, upi: $('b_upi').value };
    S.buyer = { name: $('c_name').value, address: $('c_addr').value, gstin: $('c_gstin').value, state: $('c_state').value,
      stateCode: $('c_code').value, pos: $('c_pos').value, sameShip: $('c_sameShip').checked,
      shipName: $('c_shipname').value, shipAddress: $('c_shipaddr').value };
    S.defaults = Object.assign({}, S.defaults, {
      prefix: $('d_prefix').value, start: Number($('d_start').value) || 1, date: $('d_date').value,
      gst: Number($('d_gst').value) || 0, desc: $('d_desc').value, sub: $('d_sub').value,
      terms: $('d_terms').value, mode: $('d_mode').value,
      roundOff: $('d_round').checked, hsnSummary: $('d_hsnsum').checked,
      declaration: $('d_decl').value, footer: $('d_footer').value
    });
  }

  /* ---------------- ui helpers ---------------- */
  var toastT;
  function toast(msg) {
    var el = $('toast'); el.textContent = msg; el.classList.remove('hidden');
    clearTimeout(toastT); toastT = setTimeout(function () { el.classList.add('hidden'); }, 2600);
  }
  function busy(on, text) {
    $('busyText').textContent = text || 'Working…';
    $('busy').classList.toggle('hidden', !on);
  }
  function openDrawer() { fillForm(); $('drawer').classList.remove('hidden'); $('drawerBg').classList.remove('hidden'); }
  function closeDrawer() { $('drawer').classList.add('hidden'); $('drawerBg').classList.add('hidden'); }

  /* ---------------- excel import ---------------- */
  var WB = null, SHEET = null, HEADERS = [], DATA = [], MAP = {}, INVOICES = [];

  var FIELDS = [
    { k: 'invNo', label: 'Invoice No.', re: /invoice\s*(no|#|num)|bill\s*(no|#)|voucher\s*no|^inv/i },
    { k: 'date', label: 'Date', re: /date/i },
    { k: 'party', label: 'Party / Buyer name', re: /party|customer|buyer|client|name\s*of|vendor/i },
    { k: 'partyAddr', label: 'Buyer address', re: /address|addr/i },
    { k: 'partyGstin', label: 'Buyer GSTIN', re: /gstin|uin|gst\s*no/i },
    { k: 'partyState', label: 'Buyer state', re: /state(?!.*code)/i },
    { k: 'partyCode', label: 'Buyer state code', re: /state.*code|^code$/i },
    { k: 'desc', label: 'Particulars / Description', re: /descr|particular|item|narration|product|service/i },
    { k: 'sub', label: 'Sub-line (italic)', re: /remark|period|month|note/i },
    { k: 'hsn', label: 'HSN/SAC', re: /hsn|sac/i },
    { k: 'gst', label: 'GST Rate %', re: /gst\s*(rate|%)|tax\s*(rate|%)|^tax$|rate\s*of\s*tax/i },
    { k: 'qty', label: 'Quantity', re: /qty|quantity/i },
    { k: 'unit', label: 'Unit / per (UQC)', re: /uqc|unit|uom|^per$/i },
    { k: 'rate', label: 'Rate (per unit)', re: /^rate$|rate\b(?!.*tax)|price|mrp/i },
    { k: 'amount', label: 'Taxable amount', re: /taxable|amount|value|^total$/i }
  ];

  function handleFile(f) {
    var r = new FileReader();
    r.onload = function (e) {
      try {
        WB = XLSX.read(e.target.result, { type: 'array', cellDates: true });
      } catch (err) { toast('Could not read that file: ' + err.message); return; }
      $('fileInfo').classList.remove('hidden');
      $('fileInfo').innerHTML = '<span>✔ <b>' + f.name + '</b> loaded — ' + WB.SheetNames.length + ' sheet(s)</span>';
      var sel = $('sheetSel'); sel.innerHTML = '';
      WB.SheetNames.forEach(function (n) { var o = document.createElement('option'); o.value = n; o.textContent = n; sel.appendChild(o); });
      sel.value = WB.SheetNames[0];
      $('cardMap').classList.remove('hidden');
      loadSheet();
    };
    r.readAsArrayBuffer(f);
  }

  function loadSheet() {
    SHEET = WB.Sheets[$('sheetSel').value];
    var aoa = XLSX.utils.sheet_to_json(SHEET, { header: 1, raw: false, dateNF: 'yyyy-mm-dd', defval: '' });
    var hr = Math.max(1, Number($('headerRow').value) || 1);
    HEADERS = (aoa[hr - 1] || []).map(function (h, i) { return String(h || '').trim() || ('Column ' + (i + 1)); });
    DATA = aoa.slice(hr).filter(function (row) {
      return row.some(function (c) { return String(c).trim() !== ''; });
    });
    autoMap();
    renderMap();
    build();
  }

  function autoMap() {
    MAP = {};
    var used = {};
    FIELDS.forEach(function (f) {
      for (var i = 0; i < HEADERS.length; i++) {
        if (used[i]) continue;
        if (f.re.test(HEADERS[i])) { MAP[f.k] = i; used[i] = true; break; }
      }
    });
    /* amount column: prefer 'taxable' over plain 'total' */
    var tx = HEADERS.findIndex(function (h) { return /taxable/i.test(h); });
    if (tx >= 0) {
      if (MAP.amount != null && MAP.amount !== tx) used[MAP.amount] = false;  /* free e.g. a 'Total' column */
      MAP.amount = tx; used[tx] = true;
    }
    /* rate missing? find the numeric column where qty x col ≈ amount */
    if (MAP.rate == null && MAP.qty != null && MAP.amount != null) {
      for (var c = 0; c < HEADERS.length; c++) {
        if (used[c] || c === MAP.qty || c === MAP.amount) continue;
        var hits = 0, tried = 0;
        for (var r = 0; r < Math.min(DATA.length, 8); r++) {
          var q = num(DATA[r][MAP.qty]), a = num(DATA[r][MAP.amount]), v = num(DATA[r][c]);
          if (!q || !a || !v) continue;
          tried++;
          if (Math.abs(q * v - a) <= Math.max(1, a * 0.02)) hits++;
        }
        if (tried && hits === tried) { MAP.rate = c; used[c] = true; break; }
      }
    }
  }

  function renderMap() {
    var g = $('mapGrid'); g.innerHTML = '';
    FIELDS.forEach(function (f) {
      var wrap = document.createElement('label');
      wrap.textContent = f.label;
      var sel = document.createElement('select');
      sel.innerHTML = '<option value="">— none —</option>' + HEADERS.map(function (h, i) {
        return '<option value="' + i + '">' + h.replace(/</g, '&lt;') + '</option>';
      }).join('');
      sel.value = MAP[f.k] != null ? MAP[f.k] : '';
      sel.onchange = function () { MAP[f.k] = sel.value === '' ? null : Number(sel.value); build(); };
      wrap.appendChild(sel);
      g.appendChild(wrap);
    });
  }

  function num(v) {
    if (v === null || v === undefined) return 0;
    var s = String(v).replace(/[₹,\s]/g, '').replace(/[()]/g, '');
    var n = parseFloat(s);
    return isFinite(n) ? n : 0;
  }
  function cell(row, k) { return MAP[k] == null ? '' : (row[MAP[k]] === undefined ? '' : row[MAP[k]]); }

  /* ---------------- build invoice objects ---------------- */
  function build() {
    var d = S.defaults;
    var groups = [];
    var byNo = {};
    var group = $('groupByInv').checked && MAP.invNo != null;

    DATA.forEach(function (row) {
      var qtyRaw = MAP.qty != null ? String(cell(row, 'qty')).trim() : '';
      var rateRaw = MAP.rate != null ? String(cell(row, 'rate')).trim() : '';
      var qty = qtyRaw === '' ? '' : num(qtyRaw);          /* blank cell stays blank on the invoice */
      var rate = rateRaw === '' ? '' : num(rateRaw);
      var amount = MAP.amount != null ? num(cell(row, 'amount')) : (qty && rate ? qty * rate : 0);
      if (rate === '' && qty) rate = INV.round2(amount / qty);
      var item = {
        desc: String(cell(row, 'desc') || '').trim() || d.desc || 'Supply of Goods',
        sub: String(cell(row, 'sub') || d.sub || '').trim(),
        hsn: String(cell(row, 'hsn') || '').trim(),
        gstRate: MAP.gst != null ? num(cell(row, 'gst')) : d.gst,
        qty: qty, unit: String(cell(row, 'unit') || '').trim(),
        rate: rate, amount: amount
      };
      var invNo = String(cell(row, 'invNo') || '').trim();
      var buyer = {
        name: String(cell(row, 'party') || '').trim() || S.buyer.name,
        address: String(cell(row, 'partyAddr') || '').trim() || S.buyer.address,
        gstin: String(cell(row, 'partyGstin') || '').trim() || S.buyer.gstin,
        state: String(cell(row, 'partyState') || '').trim() || S.buyer.state,
        stateCode: String(cell(row, 'partyCode') || '').trim() || S.buyer.stateCode
      };
      var dateVal = MAP.date != null && String(cell(row, 'date')).trim() !== '' ? cell(row, 'date') : d.date;

      if (group && invNo) {
        if (byNo[invNo]) { byNo[invNo].items.push(item); return; }
        byNo[invNo] = { invNo: invNo, date: dateVal, buyer: buyer, items: [item] };
        groups.push(byNo[invNo]);
      } else {
        groups.push({ invNo: invNo, date: dateVal, buyer: buyer, items: [item] });
      }
    });

    INVOICES = groups.map(function (g, i) {
      var inv = {
        invNo: g.invNo || (d.prefix + (Number(d.start) + i)),
        date: g.date,
        buyer: g.buyer,
        consignee: S.buyer.sameShip ? g.buyer :
          { name: S.buyer.shipName || g.buyer.name, address: S.buyer.shipAddress || g.buyer.address,
            gstin: g.buyer.gstin, state: g.buyer.state, stateCode: g.buyer.stateCode },
        placeOfSupply: S.buyer.pos || g.buyer.state,
        terms: d.terms, mode: d.mode,
        items: g.items
      };
      inv.totals = INV.compute(inv, S);
      return inv;
    });
    renderCheck();
    renderRows();
    $('cardRows').classList.toggle('hidden', INVOICES.length === 0);
  }

  function renderCheck() {
    var box = $('mapCheck');
    if (!DATA.length) { box.innerHTML = '<span class="warn">No data rows found.</span>'; return; }
    var i0 = INVOICES[0];
    if (!i0) { box.innerHTML = ''; return; }
    var it = i0.items[0];
    var calc = (Number(it.qty) || 0) * (Number(it.rate) || 0);
    var okCalc = !it.qty || Math.abs(calc - it.amount) <= Math.max(1, it.amount * 0.02);
    box.innerHTML = '<b>First row check:</b> ' +
      (it.qty ? it.qty + ' × ' + INV.money(it.rate) + ' = ' + INV.money(calc) + ' ' +
        (okCalc ? '<span class="ok">✔ matches the taxable value ' + INV.money(it.amount) + '</span>'
          : '<span class="bad">✘ sheet says taxable ' + INV.money(it.amount) + ' — please check the column mapping</span>') + ' · '
        : '') +
      'GST ' + (it.gstRate || 0) + '% · Total <b>₹ ' + INV.money(i0.totals.grand) + '</b> · ' +
      INVOICES.length + ' invoices will be created (' + DATA.length + ' rows)';
  }

  /* ---------------- rows table ---------------- */
  function renderRows() {
    var q = ($('search').value || '').toLowerCase().trim();
    var tb = $('rowsBody'); tb.innerHTML = '';
    var shown = 0, sumTaxable = 0, sumTax = 0, sumGrand = 0;

    INVOICES.forEach(function (inv, idx) {
      var it = inv.items[0], t = inv.totals;
      sumTaxable += t.taxable; sumTax += t.totalTax; sumGrand += t.grand;
      var hay = (inv.invNo + ' ' + inv.buyer.name + ' ' + inv.items.map(function (x) { return x.desc + ' ' + x.hsn; }).join(' ') + ' ' + t.grand).toLowerCase();
      if (q && hay.indexOf(q) === -1) return;
      shown++;
      var tr = document.createElement('tr');
      tr.innerHTML =
        '<td><input type="checkbox" class="pick" data-i="' + idx + '" checked></td>' +
        '<td><input class="cell inv-no" data-i="' + idx + '" value="' + attr(inv.invNo) + '" style="width:92px"></td>' +
        '<td><input class="cell inv-date" data-i="' + idx + '" value="' + attr(INV.tallyDate(inv.date)) + '" style="width:85px"></td>' +
        '<td class="party" title="' + attr(inv.buyer.name) + '">' + esc(inv.buyer.name) + '</td>' +
        '<td class="party" title="' + attr(it.desc) + '">' + esc(it.desc) + (inv.items.length > 1 ? ' <span class="pill">+' + (inv.items.length - 1) + '</span>' : '') +
        (it.hsn ? ' <span class="pill">' + esc(it.hsn) + '</span>' : '') + '</td>' +
        '<td class="num">' + (it.qty ? esc(it.qty + ' ' + INV.unitCode(it.unit)) : '') + '</td>' +
        '<td class="num">' + (it.rate ? INV.money(it.rate) : '') + '</td>' +
        '<td class="num">' + INV.money(t.taxable) + '</td>' +
        '<td class="num">' + (t.totalTax ? INV.money(t.totalTax) + ' <span class="pill">' + (it.gstRate || 0) + '%</span>' : '—') + '</td>' +
        '<td class="num"><b>' + INV.money(t.grand) + '</b></td>' +
        '<td><button class="btn sm" data-prev="' + idx + '">👁 Preview</button> ' +
        '<button class="btn sm primary" data-pdf="' + idx + '">⬇ PDF</button></td>';
      tb.appendChild(tr);
    });

    $('rowsFoot').innerHTML = 'Showing <b>' + shown + '</b> of ' + INVOICES.length + ' invoices · ' +
      'Taxable <b>₹ ' + INV.money(sumTaxable) + '</b> · GST <b>₹ ' + INV.money(sumTax) + '</b> · ' +
      'Grand total <b>₹ ' + INV.money(sumGrand) + '</b>';
  }
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
  function attr(s) { return esc(s).replace(/"/g, '&quot;'); }

  /* ---------------- actions ---------------- */
  function fileName(inv) {
    return 'Invoice-' + String(inv.invNo || 'NA').replace(/[^\w.-]+/g, '_') + '-' +
      String(inv.buyer.name || '').replace(/[^\w.-]+/g, '_').slice(0, 24) + '.pdf';
  }
  async function downloadInvoice(inv) {
    busy(true, 'Building the PDF…');
    try { await INV.download(inv, S, fileName(inv)); toast('PDF downloaded'); }
    catch (e) { toast('PDF failed: ' + e.message); console.error(e); }
    busy(false);
  }
  function downloadOne(idx) { return downloadInvoice(INVOICES[idx]); }
  function picked() {
    var set = [].slice.call(document.querySelectorAll('.pick')).filter(function (c) { return c.checked; })
      .map(function (c) { return Number(c.dataset.i); });
    return set.length ? set.map(function (i) { return INVOICES[i]; }) : INVOICES.slice();
  }
  async function downloadZip(listIn) {
    var list = listIn && listIn.length ? listIn : picked();
    if (!list.length) return toast('No invoice is selected');
    var zip = new JSZip();
    for (var i = 0; i < list.length; i++) {
      busy(true, 'PDF ' + (i + 1) + ' of ' + list.length + '…');
      var b = await INV.blob(list[i], S);
      zip.file(fileName(list[i]), b);
    }
    busy(true, 'Building the ZIP…');
    var out = await zip.generateAsync({ type: 'blob' });
    saveBlob(out, 'Invoices-' + list.length + '.zip');
    busy(false); toast(list.length + ' PDFs downloaded as a ZIP');
  }
  async function downloadMerged(listIn) {
    var list = listIn && listIn.length ? listIn : picked();
    if (!list.length) return toast('No invoice is selected');
    busy(true, 'Merging…');
    try {
      var jsPDF = window.jspdf.jsPDF;
      var pdf = new jsPDF({ orientation: 'p', unit: 'mm', format: 'a4', compress: true });
      for (var i = 0; i < list.length; i++) {
        busy(true, 'Page ' + (i + 1) + ' of ' + list.length + '…');
        var canvas = await renderCanvas(list[i]);
        if (i) pdf.addPage();
        pdf.addImage(canvas.toDataURL('image/png'), 'PNG', 0, 0, 210, 297, undefined, 'FAST');
      }
      pdf.save('All-Invoices-' + list.length + '.pdf');
      toast(list.length + ' invoices in one PDF');
    } catch (e) { toast('Failed: ' + e.message); console.error(e); }
    busy(false);
  }
  async function renderCanvas(inv) {
    INV.ensureStyle();
    var host = document.getElementById('renderHost') || (function () {
      var h = document.createElement('div'); h.id = 'renderHost'; document.body.appendChild(h); return h;
    })();
    host.innerHTML = INV.buildHTML(inv, S).html;
    await new Promise(function (r) { setTimeout(r, 20); });
    return await html2canvas(host.firstElementChild, { scale: 3, backgroundColor: '#fff', logging: false,
      width: 794, height: 1123, windowWidth: 794, windowHeight: 1123 });
  }
  function saveBlob(blob, name) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name; a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
  }

  var previewObj = null;
  function previewInvoice(inv) {
    previewObj = inv;
    INV.ensureStyle();
    $('modalTitle').textContent = 'Invoice ' + inv.invNo + ' — ' + inv.buyer.name;
    $('previewHost').innerHTML = INV.buildHTML(inv, S).html;
    $('modal').classList.remove('hidden');
  }
  function preview(idx) { previewInvoice(INVOICES[idx]); }
  function printInvoice() {
    if (!previewObj) return;
    var inv = previewObj;
    var w = window.open('', '_blank', 'width=900,height=1000');
    var css = document.getElementById('inv-style').textContent;
    w.document.write('<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + esc(inv.invNo) + '</title><style>' + css +
      '@page{size:A4;margin:0}body{margin:0}</style></head><body>' + INV.buildHTML(inv, S).html + '</body></html>');
    w.document.close();
    setTimeout(function () { w.focus(); w.print(); }, 400);
  }

  /* ---------------- wiring ---------------- */
  function wire() {
    $('btnChoose').onclick = function (e) { e.stopPropagation(); $('file').click(); };
    $('drop').onclick = function () { $('file').click(); };
    $('file').onchange = function () { if (this.files[0]) handleFile(this.files[0]); };
    ['dragenter', 'dragover'].forEach(function (ev) {
      $('drop').addEventListener(ev, function (e) { e.preventDefault(); $('drop').classList.add('over'); });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      $('drop').addEventListener(ev, function (e) { e.preventDefault(); $('drop').classList.remove('over'); });
    });
    $('drop').addEventListener('drop', function (e) {
      if (e.dataTransfer.files && e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]);
    });
    $('sheetSel').onchange = loadSheet;
    $('headerRow').onchange = loadSheet;
    $('groupByInv').onchange = build;
    $('search').oninput = renderRows;
    $('chkAll').onchange = function () {
      var v = this.checked;
      [].slice.call(document.querySelectorAll('.pick')).forEach(function (c) { c.checked = v; });
    };
    $('rowsBody').addEventListener('click', function (e) {
      var p = e.target.closest('[data-prev]'), f = e.target.closest('[data-pdf]');
      if (p) preview(Number(p.dataset.prev));
      if (f) downloadOne(Number(f.dataset.pdf));
    });
    $('rowsBody').addEventListener('change', function (e) {
      var el = e.target;
      if (el.classList.contains('inv-no')) INVOICES[Number(el.dataset.i)].invNo = el.value;
      if (el.classList.contains('inv-date')) INVOICES[Number(el.dataset.i)].date = el.value;
    });
    $('btnZip').onclick = function () { downloadZip(); };
    $('btnMerged').onclick = function () { downloadMerged(); };

    $('btnSettings').onclick = openDrawer;
    $('btnCloseDrawer').onclick = closeDrawer;
    $('drawerBg').onclick = closeDrawer;
    $('btnSaveSettings').onclick = function () {
      readForm(); save(); closeDrawer();
      if (DATA.length) build();
      toast('Settings saved');
    };
    $('btnResetSettings').onclick = function () {
      if (!confirm('Reset all settings to the defaults?')) return;
      S = JSON.parse(JSON.stringify(DEFAULTS)); save(); fillForm(); if (DATA.length) build();
    };
    $('d_sign').onchange = function () {
      var f = this.files[0]; if (!f) return;
      var r = new FileReader();
      r.onload = function (e) { S.defaults.signImg = e.target.result; $('signPrev').innerHTML = '<img src="' + e.target.result + '">'; };
      r.readAsDataURL(f);
    };
    $('btnModalClose').onclick = function () { $('modal').classList.add('hidden'); };
    $('btnModalPdf').onclick = function () { if (previewObj) downloadInvoice(previewObj); };
    $('btnModalPrint').onclick = printInvoice;
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { $('modal').classList.add('hidden'); closeDrawer(); } });
  }

  /* shared with target.js (second mode) */
  window.INVTOOL = {
    settings: function () { return S; },
    preview: previewInvoice,
    download: downloadInvoice,
    zip: downloadZip,
    merged: downloadMerged,
    fileName: fileName,
    busy: busy,
    toast: toast,
    esc: esc,
    attr: attr
  };

  /* expose for quick testing */
  window.__INVTOOL = {
    get invoices() { return INVOICES; }, get settings() { return S; },
    get headers() { return HEADERS; }, get map() { return MAP; }, get data() { return DATA; },
    loadArrayBuffer: function (buf, name) {
      WB = XLSX.read(buf, { type: 'array', cellDates: true });
      $('fileInfo').classList.remove('hidden');
      $('fileInfo').innerHTML = '<span>✔ <b>' + (name || 'file') + '</b> loaded</span>';
      var sel = $('sheetSel'); sel.innerHTML = '';
      WB.SheetNames.forEach(function (n) { var o = document.createElement('option'); o.value = n; o.textContent = n; sel.appendChild(o); });
      $('cardMap').classList.remove('hidden');
      loadSheet();
    },
    preview: preview, renderCanvas: renderCanvas
  };

  fillForm(); wire();
})();
