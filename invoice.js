/* invoice.js — Tally-style invoice template + PDF engine */
var INV = (function () {

  /* ---------- numbers ---------- */
  var nfIN = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  function money(n) { n = Number(n) || 0; return nfIN.format(Math.abs(n) < 0.005 ? 0 : n); }
  function qtyFmt(n) {
    n = Number(n) || 0;
    var s = (Math.round(n * 1000) / 1000).toString();
    return s;
  }
  function round2(n) { return Math.round((Number(n) + Number.EPSILON) * 100) / 100; }

  var ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve',
    'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  var TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

  function twoWords(n) {
    if (n < 20) return ONES[n];
    var t = TENS[Math.floor(n / 10)], o = ONES[n % 10];
    return o ? t + ' ' + o : t;
  }
  function threeWords(n) {
    var h = Math.floor(n / 100), r = n % 100, s = '';
    if (h) s += ONES[h] + ' Hundred';
    if (r) s += (s ? ' ' : '') + twoWords(r);
    return s;
  }
  function intWords(n) {
    n = Math.floor(Math.abs(n));
    if (n === 0) return 'Zero';
    var parts = [];
    var crore = Math.floor(n / 10000000); n %= 10000000;
    var lakh = Math.floor(n / 100000); n %= 100000;
    var thou = Math.floor(n / 1000); n %= 1000;
    if (crore) parts.push((crore > 999 ? intWords(crore) : threeWords(crore)) + ' Crore');
    if (lakh) parts.push(threeWords(lakh) + ' Lakh');
    if (thou) parts.push(threeWords(thou) + ' Thousand');
    if (n) parts.push(threeWords(n));
    return parts.join(' ');
  }
  /* "INR Three Thousand Only" / "INR One Thousand Two Hundred and Fifty Paise Only" */
  function amountWords(amt, cur) {
    cur = cur || 'INR';
    amt = round2(amt);
    var neg = amt < 0; amt = Math.abs(amt);
    var rupees = Math.floor(amt);
    var paise = Math.round((amt - rupees) * 100);
    var s = cur + ' ' + intWords(rupees);
    if (paise) s += ' and ' + twoWords(paise) + ' Paise';
    s += ' Only';
    return (neg ? 'Minus ' : '') + s;
  }

  function esc(s) {
    return String(s === undefined || s === null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function lines(txt) {
    return String(txt || '').split(/\r?\n/).filter(function (l) { return l.trim() !== ''; });
  }
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function tallyDate(d) {
    if (!d) return '';
    if (typeof d === 'string' && !/^\d{4}-\d{2}-\d{2}/.test(d)) return d;  // already formatted
    var dt = (d instanceof Date) ? d : new Date(d);
    if (isNaN(dt)) return String(d);
    return dt.getDate() + '-' + MON[dt.getMonth()] + '-' + String(dt.getFullYear()).slice(-2);
  }
  function unitCode(u) {
    if (!u) return '';
    return String(u).split('-')[0].trim();
  }

  /* ---------- totals ---------- */
  /* inv.items: {desc, sub, hsn, gstRate, qty, unit, rate, amount} */
  function compute(inv, st) {
    var taxable = 0, qtyTotal = 0, byRate = {};
    inv.items.forEach(function (it) {
      var amt = round2(it.amount != null && it.amount !== '' ? it.amount : (Number(it.qty) || 0) * (Number(it.rate) || 0));
      it.amount = amt;
      taxable += amt;
      qtyTotal += Number(it.qty) || 0;
      var r = Number(it.gstRate) || 0;
      byRate[r] = (byRate[r] || 0) + amt;
    });
    taxable = round2(taxable);
    var sellerCode = String(st.seller.code || '').trim();
    var buyerCode = String(inv.buyer.stateCode || '').trim();
    /* IGST only when both state codes are known and differ; otherwise CGST + SGST */
    var interState = !!sellerCode && !!buyerCode && sellerCode !== buyerCode;
    var cgst = 0, sgst = 0, igst = 0, hsnRows = {};
    inv.items.forEach(function (it) {
      var r = Number(it.gstRate) || 0;
      var tax = round2(it.amount * r / 100);
      var key = (it.hsn || '') + '|' + r;
      if (!hsnRows[key]) hsnRows[key] = { hsn: it.hsn || '', rate: r, taxable: 0, c: 0, s: 0, i: 0 };
      hsnRows[key].taxable = round2(hsnRows[key].taxable + it.amount);
      if (interState) { igst += tax; hsnRows[key].i = round2(hsnRows[key].i + tax); }
      else {
        var half = round2(tax / 2);
        cgst += half; sgst += tax - half;
        hsnRows[key].c = round2(hsnRows[key].c + half);
        hsnRows[key].s = round2(hsnRows[key].s + (tax - half));
      }
    });
    cgst = round2(cgst); sgst = round2(sgst); igst = round2(igst);
    var totalTax = round2(cgst + sgst + igst);
    var gross = round2(taxable + totalTax);
    var roundOff = 0, grand = gross;
    if (st.defaults.roundOff) { grand = Math.round(gross); roundOff = round2(grand - gross); }
    return {
      taxable: taxable, qtyTotal: qtyTotal, interState: interState,
      cgst: cgst, sgst: sgst, igst: igst, totalTax: totalTax,
      gross: gross, roundOff: roundOff, grand: round2(grand),
      hsnRows: Object.keys(hsnRows).map(function (k) { return hsnRows[k]; }),
      rates: byRate
    };
  }

  /* ---------- template ---------- */
  var STYLE_ID = 'inv-style';
  var CSS = `
.inv-page{width:794px;height:1123px;background:#fff;color:#000;padding:22px 20px 14px;
  font-family:Arial,"Helvetica Neue",Helvetica,sans-serif;font-size:11px;line-height:1.28;
  display:flex;flex-direction:column;box-sizing:border-box}
.inv-page *{box-sizing:border-box}
.inv-title{text-align:center;font-weight:bold;font-size:13.5px;margin-bottom:3px;letter-spacing:.2px}
.inv-box{border:1px solid #000;flex:1;display:flex;flex-direction:column;min-height:0}
.inv-foot{text-align:center;font-size:10.5px;padding-top:4px}

.top{display:flex;border-bottom:1px solid #000}
.col-l{width:49.5%;border-right:1px solid #000;display:flex;flex-direction:column}
.col-r{width:50.5%;display:flex;flex-direction:column}
.blk{padding:3px 6px 4px;border-bottom:1px solid #000}
.blk:last-child{border-bottom:none}
.blk.grow{flex:1}
.lbl{font-size:10px}
.nm{font-weight:bold;font-size:11.5px}
.ln{font-size:11px}
.kv{display:flex;font-size:11px}
.kv .k{width:95px;flex:none}
.kv .c{width:8px;flex:none}

.r{display:flex;border-bottom:1px solid #000}
.r:last-child{border-bottom:none}
.r.grow{flex:1}
.cell{width:50%;padding:2px 6px 3px;border-right:1px solid #000;min-height:34px}
.cell:last-child{border-right:none}
.cell.full{width:100%}
.cell .v{font-weight:bold;font-size:11.5px;margin-top:1px}

table.items{width:100%;border-collapse:collapse;table-layout:fixed;height:100%}
.items-wrap{flex:1;display:flex;flex-direction:column;min-height:0;border-bottom:1px solid #000}
table.items th{border-bottom:1px solid #000;border-right:1px solid #000;font-weight:normal;font-size:10.5px;
  padding:3px 4px;vertical-align:top;height:34px}
table.items th:last-child{border-right:none}
table.items td{border-right:1px solid #000;padding:2px 4px;vertical-align:top;font-size:11px}
table.items td:last-child{border-right:none}
table.items .c-sl{width:4.2%;text-align:center}
table.items .c-par{width:44.5%}
table.items .c-hsn{width:9.5%;text-align:center}
table.items .c-gst{width:7%;text-align:center}
table.items .c-qty{width:9.8%;text-align:right}
table.items .c-rate{width:9%;text-align:right}
table.items .c-per{width:4.8%;text-align:center}
table.items .c-amt{width:11.2%;text-align:right}
table.items .item .d{font-weight:bold;font-size:11.5px}
table.items .item .s{font-style:italic;font-size:10.5px}
table.items .tax td{font-size:11px}
table.items .tax .c-par{text-align:right;padding-right:10px}
table.items tr.item,table.items tr.tax{height:17px}
table.items tr.filler{height:100%}
table.items tr.filler td{border-bottom:none}
table.items tr.totrow td{border-top:1px solid #000;font-weight:bold;font-size:12px;padding:3px 4px}
table.items tr.totrow .c-par{text-align:right;font-weight:normal;font-size:11px;padding-right:6px}

.words{border-bottom:1px solid #000;padding:2px 6px 4px}
.words .top-line{display:flex;justify-content:space-between;font-size:10px}
.words .eoe{font-style:italic}
.words .big{font-weight:bold;font-size:11.5px;margin-top:2px}

table.hsn{width:100%;border-collapse:collapse;table-layout:fixed;border-bottom:1px solid #000}
table.hsn th,table.hsn td{border:1px solid #000;border-left:none;border-top:none;padding:2px 4px;font-size:10.5px}
table.hsn th{font-weight:normal;text-align:center}
table.hsn td:last-child,table.hsn th:last-child{border-right:none}
table.hsn tr:last-child td{border-bottom:none}
table.hsn .r-right{text-align:right}
table.hsn .r-center{text-align:center}
table.hsn tr.tot td{font-weight:bold}
.taxwords{border-bottom:1px solid #000;padding:2px 6px 4px;font-size:10.5px}
.taxwords b{font-size:11px}

.bottom{display:flex;min-height:150px}
.bl{width:49.5%;border-right:1px solid #000;padding:4px 6px;display:flex;flex-direction:column;justify-content:space-between}
.br{width:50.5%;padding:4px 6px;display:flex;flex-direction:column;justify-content:space-between}
.decl{font-size:10.5px}
.decl .h{text-decoration:underline;font-weight:bold}
.qrwrap{display:flex;flex-direction:column;align-items:flex-start;gap:2px}
.qrwrap img{width:86px;height:86px}
.qrwrap .cap{font-size:10.5px;padding-left:12px}
.pan{font-size:11px;display:flex}
.pan .k{width:120px}
.bank .h{font-size:10.5px}
.bank .row{display:flex;font-size:11px}
.bank .row .k{width:115px}
.bank .row .c{width:10px}
.bank .row .v{font-weight:bold}
.sign{text-align:right}
.sign .for{font-weight:bold;font-size:11px}
.sign img{max-height:46px;margin:2px 0}
.sign .au{font-size:10.5px;margin-top:4px}
`;

  function ensureStyle(doc) {
    doc = doc || document;
    if (!doc.getElementById(STYLE_ID)) {
      var s = doc.createElement('style'); s.id = STYLE_ID; s.textContent = CSS;
      doc.head.appendChild(s);
    }
  }

  function party(title, p, showPOS, pos) {
    var h = '<div class="lbl">' + esc(title) + '</div>';
    h += '<div class="nm">' + esc(p.name) + '</div>';
    lines(p.address).forEach(function (l) { h += '<div class="ln">' + esc(l) + '</div>'; });
    if (p.gstin) h += '<div class="kv"><span class="k">GSTIN/UIN</span><span class="c">:</span><span>' + esc(p.gstin) + '</span></div>';
    if (p.state) h += '<div class="kv"><span class="k">State Name</span><span class="c">:</span><span>' + esc(p.state) + (p.stateCode ? ', Code : ' + esc(p.stateCode) : '') + '</span></div>';
    if (showPOS && pos) h += '<div class="kv"><span class="k">Place of Supply</span><span class="c">:</span><span>' + esc(pos) + '</span></div>';
    return h;
  }
  /* unit shown on the Total row only when every line uses the same unit */
  function commonUnit(inv) {
    var u = null;
    for (var i = 0; i < inv.items.length; i++) {
      var c = unitCode(inv.items[i].unit);
      if (!c) return '';
      if (u === null) u = c; else if (u !== c) return '';
    }
    return u || '';
  }
  function rcell(label, value) {
    return '<div class="cell"><div class="lbl">' + esc(label) + '</div><div class="v">' + esc(value || '') + '</div></div>';
  }

  function qrDataURL(upi, name, amount) {
    if (!upi || typeof qrcode !== 'function') return '';
    try {
      var url = 'upi://pay?pa=' + encodeURIComponent(upi) + '&pn=' + encodeURIComponent(name || '')
        + (amount ? '&am=' + encodeURIComponent(Number(amount).toFixed(2)) : '') + '&cu=INR';
      var q = qrcode(0, 'M'); q.addData(url); q.make();
      return q.createDataURL(4, 0);
    } catch (e) { return ''; }
  }

  function buildHTML(inv, st) {
    var t = compute(inv, st);
    var s = st.seller, b = st.bank, d = st.defaults;

    /* ---- top left ---- */
    var left = '<div class="blk">';
    left += '<div class="nm">' + esc(s.name) + '</div>';
    lines(s.address).forEach(function (l) { left += '<div class="ln">' + esc(l) + '</div>'; });
    if (s.state) left += '<div class="ln">State Name : ' + esc(s.state) + (s.code ? ', Code : ' + esc(s.code) : '') + '</div>';
    if (s.gstin) left += '<div class="ln">GSTIN/UIN : ' + esc(s.gstin) + '</div>';
    if (s.email) left += '<div class="ln">E-Mail : ' + esc(s.email) + '</div>';
    left += '</div>';
    left += '<div class="blk">' + party('Consignee (Ship to)', inv.consignee, false) + '</div>';
    left += '<div class="blk grow">' + party('Buyer (Bill to)', inv.buyer, true, inv.placeOfSupply) + '</div>';

    /* ---- top right ---- */
    var right = '';
    right += '<div class="r">' + rcell('Invoice No.', inv.invNo) + rcell('Dated', tallyDate(inv.date)) + '</div>';
    right += '<div class="r">' + rcell('Delivery Note', inv.deliveryNote) + rcell('Mode/Terms of Payment', inv.mode || d.mode) + '</div>';
    right += '<div class="r">' + rcell('Reference No. & Date.', (inv.refNo || inv.invNo) + (inv.date ? '  dt. ' + tallyDate(inv.date) : '')) + rcell('Other References', inv.otherRef) + '</div>';
    right += '<div class="r">' + rcell("Buyer's Order No.", inv.orderNo) + rcell('Dated', tallyDate(inv.orderDate)) + '</div>';
    right += '<div class="r">' + rcell('Dispatch Doc No.', inv.dispatchDoc) + rcell('Delivery Note Date', tallyDate(inv.deliveryNoteDate)) + '</div>';
    right += '<div class="r">' + rcell('Dispatched through', inv.dispatchedThrough) + rcell('Destination', inv.destination) + '</div>';
    right += '<div class="r grow"><div class="cell full"><div class="lbl">Terms of Delivery</div><div class="v">' + esc(inv.terms || d.terms || '') + '</div></div></div>';

    /* ---- items ---- */
    var rows = '';
    inv.items.forEach(function (it, i) {
      var unit = unitCode(it.unit);
      rows += '<tr class="item">'
        + '<td class="c-sl">' + (i + 1) + '</td>'
        + '<td class="c-par"><div class="d">' + esc(it.desc) + '</div>' + (it.sub ? '<div class="s">' + esc(it.sub) + '</div>' : '') + '</td>'
        + '<td class="c-hsn">' + esc(it.hsn || '') + '</td>'
        + '<td class="c-gst">' + (Number(it.gstRate) ? money(it.gstRate).replace(/\.00$/, '') + ' %' : '') + '</td>'
        + '<td class="c-qty">' + (it.qty !== '' && it.qty != null ? qtyFmt(it.qty) + (unit ? ' ' + esc(unit) : '') : '') + '</td>'
        + '<td class="c-rate">' + (it.rate !== '' && it.rate != null ? money(it.rate) : '') + '</td>'
        + '<td class="c-per">' + esc(unit) + '</td>'
        + '<td class="c-amt">' + money(it.amount) + '</td>'
        + '</tr>';
    });
    function taxLine(label, amount) {
      return '<tr class="tax"><td class="c-sl"></td><td class="c-par">' + esc(label) + '</td>'
        + '<td class="c-hsn"></td><td class="c-gst"></td><td class="c-qty"></td><td class="c-rate"></td>'
        + '<td class="c-per"></td><td class="c-amt">' + money(amount) + '</td></tr>';
    }
    if (t.interState && t.igst) rows += taxLine('IGST', t.igst);
    if (!t.interState && t.cgst) rows += taxLine('CGST', t.cgst);
    if (!t.interState && t.sgst) rows += taxLine('SGST', t.sgst);
    if (t.roundOff) rows += taxLine('Round Off', t.roundOff);

    var items = '<div class="items-wrap"><table class="items">'
      + '<thead><tr>'
      + '<th class="c-sl">Sl<br>No.</th><th class="c-par" style="text-align:center">Particulars</th>'
      + '<th class="c-hsn">HSN/SAC</th><th class="c-gst">GST<br>Rate</th><th class="c-qty" style="text-align:center">Quantity</th>'
      + '<th class="c-rate" style="text-align:center">Rate</th><th class="c-per">per</th><th class="c-amt" style="text-align:center">Amount</th>'
      + '</tr></thead><tbody>' + rows
      + '<tr class="filler"><td class="c-sl"></td><td class="c-par"></td><td class="c-hsn"></td><td class="c-gst"></td><td class="c-qty"></td><td class="c-rate"></td><td class="c-per"></td><td class="c-amt"></td></tr>'
      + '<tr class="totrow"><td class="c-sl"></td><td class="c-par">Total</td><td class="c-hsn"></td><td class="c-gst"></td>'
      + '<td class="c-qty">' + (t.qtyTotal ? qtyFmt(t.qtyTotal) + (commonUnit(inv) ? ' ' + esc(commonUnit(inv)) : '') : '') + '</td><td class="c-rate"></td><td class="c-per"></td>'
      + '<td class="c-amt">₹ ' + money(t.grand) + '</td></tr>'
      + '</tbody></table></div>';

    /* ---- words ---- */
    var words = '<div class="words"><div class="top-line"><span>Amount Chargeable (in words)</span><span class="eoe">E. &amp; O.E</span></div>'
      + '<div class="big">' + esc(amountWords(t.grand)) + '</div></div>';

    /* ---- HSN summary ---- */
    var hsnTable = '';
    if (d.hsnSummary && t.totalTax > 0) {
      var cols = t.interState
        ? '<th rowspan="2" style="width:22%">HSN/SAC</th><th rowspan="2" style="width:20%">Taxable<br>Value</th><th colspan="2">Integrated Tax</th><th rowspan="2" style="width:19%">Total<br>Tax Amount</th>'
        : '<th rowspan="2" style="width:22%">HSN/SAC</th><th rowspan="2" style="width:20%">Taxable<br>Value</th><th colspan="2">Central Tax</th><th colspan="2">State Tax</th><th rowspan="2" style="width:15%">Total<br>Tax Amount</th>';
      var sub = t.interState ? '<th>Rate</th><th>Amount</th>' : '<th>Rate</th><th>Amount</th><th>Rate</th><th>Amount</th>';
      var body = '';
      t.hsnRows.forEach(function (r) {
        var rate = (r.rate || 0);
        if (t.interState) {
          body += '<tr><td>' + esc(r.hsn) + '</td><td class="r-right">' + money(r.taxable) + '</td>'
            + '<td class="r-center">' + rate + '%</td><td class="r-right">' + money(r.i) + '</td>'
            + '<td class="r-right">' + money(r.i) + '</td></tr>';
        } else {
          body += '<tr><td>' + esc(r.hsn) + '</td><td class="r-right">' + money(r.taxable) + '</td>'
            + '<td class="r-center">' + (rate / 2) + '%</td><td class="r-right">' + money(r.c) + '</td>'
            + '<td class="r-center">' + (rate / 2) + '%</td><td class="r-right">' + money(r.s) + '</td>'
            + '<td class="r-right">' + money(r.c + r.s) + '</td></tr>';
        }
      });
      var totCells = t.interState
        ? '<td class="r-right">' + money(t.taxable) + '</td><td></td><td class="r-right">' + money(t.igst) + '</td><td class="r-right">' + money(t.totalTax) + '</td>'
        : '<td class="r-right">' + money(t.taxable) + '</td><td></td><td class="r-right">' + money(t.cgst) + '</td><td></td><td class="r-right">' + money(t.sgst) + '</td><td class="r-right">' + money(t.totalTax) + '</td>';
      hsnTable = '<table class="hsn"><thead><tr>' + cols + '</tr><tr>' + sub + '</tr></thead><tbody>'
        + body + '<tr class="tot"><td>Total</td>' + totCells + '</tr></tbody></table>'
        + '<div class="taxwords">Tax Amount (in words) : <b>' + esc(amountWords(t.totalTax)) + '</b></div>';
    }

    /* ---- bottom ---- */
    var qr = qrDataURL(b.upi, s.name, t.grand);
    var bl = '<div class="bl">';
    bl += '<div class="decl">' + (d.declaration ? '<span class="h">Declaration</span><br>' + esc(d.declaration).replace(/\n/g, '<br>') : '') + '</div>';
    bl += '<div class="qrwrap">' + (qr ? '<img src="' + qr + '">' : '') + '<div class="cap">Scan to pay</div></div>';
    bl += '<div class="pan"><span class="k">Company\'s PAN</span><span>: ' + esc(s.pan || '') + '</span></div>';
    bl += '</div>';

    var br = '<div class="br"><div class="bank">';
    br += '<div class="h">Company\'s Bank Details</div>';
    br += '<div class="row"><span class="k">Bank Name</span><span class="c">:</span><span class="v">' + esc(b.bank || '') + '</span></div>';
    br += '<div class="row"><span class="k">A/c No.</span><span class="c">:</span><span class="v">' + esc(b.ac || '') + '</span></div>';
    br += '<div class="row"><span class="k">Branch &amp; IFS Code</span><span class="c">:</span><span class="v">' + esc(b.ifsc || '') + '</span></div>';
    br += '</div><div class="sign"><div class="for">for ' + esc(s.name) + '</div>'
      + (d.signImg ? '<img src="' + d.signImg + '">' : '')
      + '<div class="au">Authorised Signatory</div></div></div>';

    var html = '<div class="inv-page">'
      + '<div class="inv-title">INVOICE</div>'
      + '<div class="inv-box">'
      + '<div class="top"><div class="col-l">' + left + '</div><div class="col-r">' + right + '</div></div>'
      + items + words + hsnTable
      + '<div class="bottom">' + bl + br + '</div>'
      + '</div>'
      + '<div class="inv-foot">' + esc(d.footer || '') + '</div>'
      + '</div>';
    return { html: html, totals: t };
  }

  /* ---------- rendering to PDF ---------- */
  function hostEl() {
    var h = document.getElementById('renderHost');
    if (!h) { h = document.createElement('div'); h.id = 'renderHost'; document.body.appendChild(h); }
    return h;
  }

  async function toCanvas(inv, st) {
    ensureStyle();
    var host = hostEl();
    host.innerHTML = buildHTML(inv, st).html;
    var page = host.firstElementChild;
    await new Promise(function (r) { setTimeout(r, 30); });
    return await html2canvas(page, { scale: 3, backgroundColor: '#ffffff', logging: false, useCORS: true,
      width: 794, height: 1123, windowWidth: 794, windowHeight: 1123 });
  }

  async function addPage(pdf, inv, st, first) {
    var canvas = await toCanvas(inv, st);
    var img = canvas.toDataURL('image/png');          /* PNG: crisper + smaller than JPEG for a text page */
    if (!first) pdf.addPage();
    pdf.addImage(img, 'PNG', 0, 0, 210, 297, undefined, 'FAST');
  }

  async function makePDF(invoices, st) {
    var jsPDF = window.jspdf.jsPDF;
    var pdf = new jsPDF({ orientation: 'p', unit: 'mm', format: 'a4', compress: true });
    for (var i = 0; i < invoices.length; i++) await addPage(pdf, invoices[i], st, i === 0);
    return pdf;
  }

  async function download(inv, st, filename) {
    var pdf = await makePDF([inv], st);
    pdf.save(filename || ('Invoice-' + String(inv.invNo || '').replace(/[^\w.-]+/g, '_') + '.pdf'));
  }

  async function blob(inv, st) {
    var pdf = await makePDF([inv], st);
    return pdf.output('blob');
  }

  return {
    buildHTML: buildHTML, compute: compute, ensureStyle: ensureStyle,
    money: money, amountWords: amountWords, tallyDate: tallyDate, unitCode: unitCode, round2: round2,
    download: download, blob: blob, makePDF: makePDF
  };
})();
