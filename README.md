# Bulk Invoice for CA — Excel to Tally-style GST invoice PDFs

**Live: https://dhruvverm.github.io/Bulk-invoice-CA/**

Import an Excel/CSV sheet → every row gets a **⬇ PDF** button → you get a proper GST invoice
PDF in the classic Tally layout. Useful when a month's payments sit in one sheet and each of
them needs its own invoice.

Everything runs in your browser. No upload, no server, no account — your sheet never leaves
your computer, and your company details are stored only in your own browser (localStorage).

## Use it

1. Open the live link above (or double-click `Start Invoice Tool.command` after downloading
   this repo, which serves the folder locally).
2. Open **⚙ Company Settings** once — firm name, address, state + state code, GSTIN, PAN,
   bank details, invoice number series, default buyer — then **Save**. It is remembered.
3. **Step 1** — drag in your Excel file. (`sample/demo-sheet.xlsx` is there to try it out.)
4. **Step 2** — columns are mapped automatically; fix any dropdown that looks wrong. The line
   below confirms whether `Qty × Rate = Taxable` matches your sheet.
5. **Step 3** — every row is listed with **👁 Preview** and **⬇ PDF**. Or take the lot:
   **All PDFs (ZIP)** / **All in one PDF**.

## Two modes

**Sheet → invoices** — your sheet already has the quantities; every row becomes an invoice.

**Targets → invoices** — you have an Item Master (rate, GST, opening stock) and a target amount
per invoice; the tool picks the items and works out the quantities itself:

1. Import the **Item Master** — item, HSN/SAC, UQC, rate, GST %, opening stock.
2. Import a **targets** sheet (invoice no., date, party, GSTIN, state, target amount) or build the
   targets right there: *N invoices, a total to split, party, first date*.
3. Set the **allocation rules** and press **Generate invoices**.

What it guarantees:

- the invoice total lands **at or below the target**, short by less than the tolerance (₹1 default)
- a **nil-rated (0 % GST) item never goes alone** — the invoice always carries a taxable item too
- **every item keeps a minimum closing quantity** (10 by default, and settable) — an item
  already down to it is never picked, so no item is emptied
- **the draw is paced across the run**: one line of every invoice goes to the item furthest
  behind, so the stock lasts to the last invoice instead of a few items carrying it. Give
  targets that add up to the sellable stock and every item finishes on exactly its minimum
- **stock is respected and never goes negative** — quantities are capped by what is left after the
  earlier invoices, and a Remaining Qty table shows what each item has left
- items are picked **in proportion to the stock still on them**, so nothing runs dry early and long
  runs (thousands of invoices) keep matching; a slice of the decimal-unit stock is held back purely
  for the final adjustment
- when a target genuinely cannot be reached, the invoice says **why** (no stock left / no
  decimal-unit stock left to fine-tune with / the mix cannot add up)
- a line keeps **at least the minimum units** (5 by default) when that item has the stock and the
  target can afford it
- **decimal units** (KGS, LTR, MTR, GMS…) may carry decimals — 0.1 steps, with a 0.001 adjusting
  step that lands the exact figure; every other UQC stays whole numbers
- items per invoice **vary** with the target and the stock — not a fixed count
- each invoice shows a **Match status**: matched / short by ₹X / not possible
- unlike a formula-only workbook it **creates the item lines itself**, so brand-new invoices need no
  prepared template

`sample/item-master.xlsx` and `sample/targets.xlsx` are there to try it on.

## What it fills in for you

- **Invoice number** from the sheet, else an automatic series (`26-27/1, 26-27/2 …`).
- **Date** from the sheet, else the date in Settings — printed Tally style, `3-Jul-26`.
- **GST**: buyer's state code same as yours → **CGST + SGST**; different state → **IGST**.
  (Both state codes must be filled for IGST to kick in.)
- **HSN/SAC tax summary** table on GST invoices, plus tax amount in words.
- **Round off** line and **amount in words** in the Indian system (Lakh / Crore).
- **Scan-to-pay UPI QR** when you put a UPI ID in Settings — amount already filled in.
- **Signature image** upload — printed above "Authorised Signatory".

## What your sheet needs

No fixed format. Map whatever you have in Step 2; anything missing falls back:

| Field | If missing |
|---|---|
| Invoice No. | automatic series |
| Date | the date in Settings |
| Party name, address, GSTIN, state, state code | the default buyer in Settings |
| Particulars / Description | the fallback text in Settings |
| HSN/SAC, UQC / unit | left blank on the invoice |
| Quantity, Rate | Rate falls back to Taxable ÷ Qty |
| GST Rate % | the default GST in Settings |
| Taxable amount | Qty × Rate |

Tick **"Group rows with the same Invoice No. into one invoice"** when one invoice has several
line items.

## Built with

Plain HTML/CSS/JS — no build step. [SheetJS](https://sheetjs.com) reads the workbook,
[html2canvas](https://html2canvas.hertzen.com) + [jsPDF](https://github.com/parallax/jsPDF)
render the A4 page, [JSZip](https://stuk.github.io/jszip/) packs the bulk download, and a small
QR generator draws the UPI code. All of them sit in `vendor/`, so it works offline too.

```
index.html      app shell
app.js          sheet mode: import, column mapping, invoice list, bulk actions
target.js       target mode: item master, targets, results
allocate.js     the allocation engine (target -> item quantities, stock aware)
invoice.js      the Tally invoice template, GST maths, amount in words, PDF engine
app.css         styling
sample/         demo spreadsheets
```

## License

MIT
