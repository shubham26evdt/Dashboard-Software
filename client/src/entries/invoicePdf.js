// The invoice as a PDF laid out like a TallyPrime printout, for "Share Invoice".
// The jsPDF class is passed in, so the library is only loaded when a PDF is asked for.
import { amountInWords, computeInvoice } from '../../../server/shared/invoice.js';

const money = (n) => Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = (iso) => (iso ? iso.split('-').reverse().join('/') : '');
/** The PDF's built-in font has no rupee sign or curly quotes; anything it cannot draw becomes "?". */
const clean = (s) =>
  String(s ?? '')
    .replace(/₹/g, 'Rs.')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/\r/g, '')
    .replace(/[^\n\x20-\x7e\xa0-\xff]/g, '?');

// GST state codes: the first two digits of a GSTIN.
const STATES = {
  '01': 'Jammu & Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana', '07': 'Delhi',
  '08': 'Rajasthan', '09': 'Uttar Pradesh', 10: 'Bihar', 11: 'Sikkim', 12: 'Arunachal Pradesh', 13: 'Nagaland', 14: 'Manipur', 15: 'Mizoram',
  16: 'Tripura', 17: 'Meghalaya', 18: 'Assam', 19: 'West Bengal', 20: 'Jharkhand', 21: 'Odisha', 22: 'Chhattisgarh', 23: 'Madhya Pradesh',
  24: 'Gujarat', 26: 'Dadra & Nagar Haveli and Daman & Diu', 27: 'Maharashtra', 29: 'Karnataka', 30: 'Goa', 31: 'Lakshadweep', 32: 'Kerala',
  33: 'Tamil Nadu', 34: 'Puducherry', 35: 'Andaman & Nicobar Islands', 36: 'Telangana', 37: 'Andhra Pradesh', 38: 'Ladakh',
};

const DECLARATION = 'We declare that this invoice shows the actual price of goods described and that all particulars are true and correct.';

const PAGE = { left: 25, right: 570, top: 40, bottom: 805 };
const COL = { sn: 25, desc: 53, hsn: 263, qty: 315, rate: 365, per: 423, disc: 453, amt: 498 };
const MID = COL.qty; // the parties are left of this line, the invoice details right of it
const HALF = COL.disc; // the line between the two columns of details
const SIGN = 368; // declaration left of this line, signature right of it

/** A party's lines: name, address, GSTIN and state. */
function partyLines(p, name) {
  const code = /^\d\d/.exec(p.gstin ?? '')?.[0];
  const state = p.state || STATES[code] || '';
  return {
    name,
    rest: [p.address, p.pincode, p.gstin ? `GSTIN/UIN: ${p.gstin}` : '', state ? `State : ${state}${code ? `, Code : ${code}` : ''}` : ''].filter(Boolean).join('\n'),
  };
}

function terms(entry, d) {
  if (d.order?.terms) return d.order.terms;
  const days = d.dueDate ? Math.round((Date.parse(d.dueDate) - Date.parse(entry.date)) / 86_400_000) : 0;
  return days > 0 ? `${days} Day(s)` : 'Due on Receipt';
}

/** The local date of an ISO time, dd/mm/yyyy. */
function dayOf(iso) {
  const d = iso ? new Date(iso) : new Date();
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
}

/**
 * Returns a jsPDF document of one saved invoice; `company` is the seller.
 * `pay` (from getInvoicePayments) adds what has been received against the invoice so far, one line for each
 * instalment, and the latest balance: every copy given to the customer is then right as of that moment.
 */
export function buildInvoicePdf(jsPDF, entry, company = {}, pay = null) {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const d = entry.details ?? {};
  const t = computeInvoice(d);
  const { order = {}, dispatch = {} } = d;
  const buyer = d.buyer ?? { address: d.address, gstin: d.gstin };
  const consignee = d.ship ?? buyer;

  const font = (size, style) => {
    doc.setFont('helvetica', style);
    doc.setFontSize(size);
  };
  const text = (value, x, y, { size = 8.5, style = 'normal', align = 'left' } = {}) => {
    font(size, style);
    doc.text(value, x, y, { align });
  };
  const wrap = (value, width, size = 8.5, style = 'normal') => {
    const s = clean(value);
    if (!s) return [];
    font(size, style);
    return doc.splitTextToSize(s, width);
  };
  const box = (x, y, w, h) => doc.rect(x, y, w, h);
  doc.setLineWidth(0.6);
  doc.setProperties({ title: `Invoice ${entry.number ?? ''}` });

  text(t.taxes.length ? 'Tax Invoice' : 'Bill of Supply', (PAGE.left + PAGE.right) / 2, 32, { size: 10.5, style: 'bold', align: 'center' });

  // ---------------------------------------------------------------- the invoice details, two columns
  const cell = (label, value = '', after = '') => ({ label, value, after });
  const grid = [
    [cell('Invoice No.', entry.number, 'e-Way Bill No.'), cell('Dated', day(entry.date))],
    [cell('Delivery Note', dispatch.noteNo), cell('Mode/Terms of\nPayments', terms(entry, d))],
    [cell("Supplier's Ref."), cell('Other Reference(s)', order.reference)],
    [cell("Buyer's Order No.", order.number), cell('Dated', day(order.date))],
    [cell('Dispatch Document No.', dispatch.docNo), cell('Delivery Note Date', day(dispatch.noteDate))],
    [cell('Despatched through', dispatch.through), cell('Destination', dispatch.destination)],
    [cell('Bill of Landing/LR-RR No.', dispatch.billNo), cell('Motor Vehicle', dispatch.vehicle)],
    [cell('Terms of Delivery:', order.deliveryTerms), null],
  ];
  const widthOf = (row, i) => (row[1] === null ? PAGE.right - MID : i === 0 ? HALF - MID : PAGE.right - HALF) - 8;
  const parts = grid.map((row) =>
    row.map((c, i) => (c ? { label: wrap(c.label, widthOf(row, i)), value: wrap(c.value, widthOf(row, i), 8.5, 'bold'), after: wrap(c.after, widthOf(row, i)) } : null)),
  );
  const heights = parts.map((row) => Math.max(...row.map((c) => (c ? (c.label.length + c.value.length + c.after.length) * 10 + 7 : 0))));

  // ---------------------------------------------------------------- the three boxes on the left
  const logo = /^data:image\/(png|jpe?g);base64,/.exec(company.logo ?? '') ? company.logo : '';
  let logoSize = [0, 0];
  if (logo) {
    const image = doc.getImageProperties(logo);
    const scale = Math.min(76 / image.width, 40 / image.height);
    logoSize = [image.width * scale, image.height * scale];
  }
  const indent = logo ? logoSize[0] + 8 : 0;
  const textWidth = MID - PAGE.left - 8;
  const sellerCode = /^\d\d/.exec(company.gstin ?? '')?.[0];
  const seller = {
    name: wrap(company.name || 'Your business name', textWidth - indent, 9, 'bold'),
    rest: wrap(
      [company.address, company.gstin ? `GSTIN/UIN: ${company.gstin}` : '', STATES[sellerCode] ? `State : ${STATES[sellerCode]}, Code : ${sellerCode}` : '', company.phone, company.email]
        .filter(Boolean)
        .join('\n'),
      textWidth - indent,
    ),
  };
  const buyerName = buyer.name || entry.party;
  const party = (label, p, name) => {
    const lines = partyLines(p, name);
    return { label, name: wrap(lines.name, textWidth, 8.5, 'bold'), rest: wrap(lines.rest, textWidth) };
  };
  const goodsTo = party('Consignee', consignee, consignee.name || entry.party);
  const billTo = party('Buyer', buyer, buyerName);

  // A box grows its last row when its own text needs more room.
  const groups = [
    [0, 1, 2, (seller.name.length + seller.rest.length) * 10 + 10],
    [3, 4, 5, (1 + goodsTo.name.length + goodsTo.rest.length) * 10 + 7],
    [6, 7, null, (1 + billTo.name.length + billTo.rest.length) * 10 + 7],
  ];
  const groupHeights = groups.map(([a, b, c, needed]) => {
    const rows = [a, b, c].filter((r) => r !== null);
    const have = rows.reduce((s, r) => s + heights[r], 0);
    if (needed > have) heights[rows.at(-1)] += needed - have;
    return Math.max(have, needed);
  });

  let y = PAGE.top;
  parts.forEach((row, r) => {
    row.forEach((c, i) => {
      if (!c) return;
      const x = i === 0 ? MID : HALF;
      box(x, y, row[1] === null ? PAGE.right - MID : i === 0 ? HALF - MID : PAGE.right - HALF, heights[r]);
      let line = y + 10;
      for (const [lines, style] of [[c.label, r === 7 ? 'bold' : 'normal'], [c.value, 'bold'], [c.after, 'normal']]) {
        for (const s of lines) {
          text(s, x + 4, line, { style });
          line += 10;
        }
      }
    });
    y += heights[r];
  });

  let top = PAGE.top;
  box(PAGE.left, top, MID - PAGE.left, groupHeights[0]);
  const sellerLines = (seller.name.length + seller.rest.length) * 10;
  let line = top + Math.max(10, (groupHeights[0] - sellerLines) / 2 + 7);
  if (logo) doc.addImage(logo, /^data:image\/png/.test(logo) ? 'PNG' : 'JPEG', PAGE.left + 4, top + (groupHeights[0] - logoSize[1]) / 2, ...logoSize);
  for (const s of seller.name) {
    text(s, PAGE.left + 4 + indent, line, { size: 9, style: 'bold' });
    line += 10;
  }
  for (const s of seller.rest) {
    text(s, PAGE.left + 4 + indent, line);
    line += 10;
  }
  top += groupHeights[0];
  [goodsTo, billTo].forEach((p, i) => {
    const h = groupHeights[i + 1];
    box(PAGE.left, top, MID - PAGE.left, h);
    let at = top + 10;
    text(p.label, PAGE.left + 4, at);
    for (const s of p.name) text(s, PAGE.left + 4, (at += 10), { style: 'bold' });
    for (const s of p.rest) text(s, PAGE.left + 4, (at += 10));
    top += h;
  });

  // ---------------------------------------------------------------- the goods
  const edges = [COL.sn, COL.desc, COL.hsn, COL.qty, COL.rate, COL.per, COL.disc, COL.amt, PAGE.right];
  const rowBox = (h) => edges.slice(0, -1).forEach((x, i) => box(x, y, edges[i + 1] - x, h));
  const tableHead = () => {
    rowBox(17);
    ['S.No.', 'Description of Goods', 'HSN/SAC', 'Quantity', 'Rate', 'Per', 'Discount', 'Amount'].forEach((label, i) => text(label, edges[i] + 3, y + 11.5, { size: 8, style: 'bold' }));
    y += 17;
  };
  const room = (h, repeatHead) => {
    if (y + h <= PAGE.bottom) return;
    doc.addPage();
    doc.setLineWidth(0.6);
    y = PAGE.top;
    if (repeatHead) tableHead();
  };

  const percent = (r) => (!r.discount ? '' : r.discMode === 'amt' ? money(r.discount) : `${r.disc}%`);
  const goods = [
    ...t.stock.map((r, i) => ({ sn: `${i + 1}.`, name: r.item, about: r.description, hsn: r.hsn, qty: money(r.qty), rate: money(r.rate), per: r.unit, disc: percent(r), amount: money(r.net) })),
    ...t.services.map((r, i) => ({ sn: `${t.stock.length + i + 1}.`, name: r.ledger, about: r.description, hsn: r.hsn, rate: money(r.price), disc: percent(r), amount: money(r.net) })),
  ];
  // Taxes, other ledgers and the round-off follow the goods, named on the right as TallyPrime does.
  const taxRows = new Map();
  for (const r of [...t.stock, ...t.services]) {
    for (const x of r.taxes) {
      const key = `${x.ledger}|${x.pct}`;
      const row = taxRows.get(key) ?? { ledger: x.ledger, pct: x.pct, amount: 0 };
      row.amount += x.amount;
      taxRows.set(key, row);
    }
  }
  const extras = [
    ...[...taxRows.values()].map((x) => ({ extra: x.ledger, rate: x.pct ? String(x.pct) : '', per: x.pct ? '%' : '', amount: money(x.amount) })),
    ...t.others.map((x) => ({ extra: x.ledger, amount: money(x.amount) })),
    ...(t.roundOff ? [{ extra: 'Round Off', amount: money(t.roundOff) }] : []),
  ];
  if (!goods.length && !extras.length) goods.push({ sn: '1.', name: entry.narration || 'Sales', amount: money(entry.amount) });

  tableHead();
  for (const r of [...goods, ...extras]) {
    const name = wrap(r.name ?? r.extra, COL.hsn - COL.desc - 6, 8.5, r.extra ? 'bolditalic' : 'bold');
    const about = wrap(r.about, COL.hsn - COL.desc - 6, 8);
    const hsn = wrap(r.hsn, COL.qty - COL.hsn - 6, 8);
    const per = wrap(r.per, COL.disc - COL.per - 5, 8);
    const h = Math.max(r.extra ? 15 : 28, (name.length + about.length) * 10 + 7, hsn.length * 10 + 7);
    room(h, true);
    rowBox(h);
    const base = y + 11;
    if (r.sn) text(r.sn, COL.sn + 3, base);
    name.forEach((s, i) => text(s, r.extra ? COL.hsn - 3 : COL.desc + 3, base + i * 10, { style: r.extra ? 'bolditalic' : 'bold', align: r.extra ? 'right' : 'left' }));
    about.forEach((s, i) => text(s, COL.desc + 3, base + (name.length + i) * 10, { size: 8 }));
    hsn.forEach((s, i) => text(s, COL.hsn + 3, base + i * 10, { size: 8 }));
    if (r.qty) text(r.qty, COL.rate - 3, base, { align: 'right' });
    if (r.rate) text(r.rate, COL.per - 3, base, { align: 'right' });
    if (per.length) text(per[0], COL.per + 3, base, { size: 8 });
    if (r.disc) text(r.disc, COL.amt - 3, base, { align: 'right' });
    text(r.amount, PAGE.right - 3, base, { align: 'right' });
    y += h;
  }

  room(17, true);
  rowBox(17);
  text('Total', COL.hsn - 3, y + 11.5, { style: 'bold', align: 'right' });
  if (t.stock.length) text(money(t.stock.reduce((s, r) => s + r.qty, 0)), COL.rate - 3, y + 11.5, { style: 'bold', align: 'right' });
  text(money(entry.amount), PAGE.right - 3, y + 11.5, { style: 'bold', align: 'right' });
  y += 17;

  // ---------------------------------------------------------------- words, declaration, signature
  const words = wrap(amountInWords(entry.amount).replace(/^Rupees /, 'Indian Rupee '), PAGE.right - PAGE.left - 8, 8.5, 'bold');
  const remarks = wrap(entry.narration && goods.length ? `Remarks: ${entry.narration}` : '', PAGE.right - PAGE.left - 8);
  const wordsHeight = 17 + (words.length + remarks.length) * 10;
  room(wordsHeight);
  box(PAGE.left, y, PAGE.right - PAGE.left, wordsHeight);
  text('Amount Chargeable (in words)', PAGE.left + 4, y + 11);
  text('E.&O.E', PAGE.right - 40, y + 11, { style: 'italic', align: 'right' });
  [...words.map((s) => [s, 'bold']), ...remarks.map((s) => [s, 'normal'])].forEach(([s, style], i) => text(s, PAGE.left + 4, y + 21 + i * 10, { style }));
  y += wordsHeight;

  // ---------------------------------------------------------------- payments received so far, and the balance
  if (pay && pay.paid > 0) {
    // The block has to fit on one page: past this many payments the oldest are folded into "Received earlier".
    const MAX_LISTED = 38;
    const listed = pay.payments.slice(-MAX_LISTED);
    const folded = pay.payments.slice(0, pay.payments.length - listed.length).reduce((n, p) => n + p.amount, 0);
    const earlier = Math.round((pay.earlier + folded) * 100) / 100;
    const lines = [
      ...listed.map((p) => [day(p.date), `${p.kind} ${p.number}`, p.mode, money(p.amount)]),
      ...(earlier > 0 ? [['', 'Received earlier', '', money(earlier)]] : []),
    ];
    const ROW = 14;
    const head = 33;
    const height = head + lines.length * ROW + 2 * 16 + 4;
    room(height);
    box(PAGE.left, y, PAGE.right - PAGE.left, height);
    text('Payments received', PAGE.left + 4, y + 12, { style: 'bold' });
    const at = [PAGE.left + 4, PAGE.left + 90, PAGE.left + 290];
    ['Date', 'Against', 'Mode'].forEach((label, i) => text(label, at[i], y + 26, { size: 8, style: 'bold' }));
    text('Amount', PAGE.right - 4, y + 26, { size: 8, style: 'bold', align: 'right' });
    doc.line(PAGE.left, y + 30, PAGE.right, y + 30);
    lines.forEach((cells, i) => {
      const base = y + head + 8 + i * ROW;
      cells.slice(0, 3).forEach((value, c) => text(clean(value), at[c], base));
      text(cells[3], PAGE.right - 4, base, { align: 'right' });
    });
    const sumAt = y + head + lines.length * ROW + 2;
    doc.line(PAGE.left, sumAt, PAGE.right, sumAt);
    text('Total received', PAGE.right - 100, sumAt + 12, { style: 'bold', align: 'right' });
    text(money(pay.paid), PAGE.right - 4, sumAt + 12, { style: 'bold', align: 'right' });
    text(`${pay.balance > 0 ? 'Balance due' : 'Paid in full'} as on ${dayOf(pay.asOf)}`, PAGE.right - 100, sumAt + 28, { size: 9.5, style: 'bold', align: 'right' });
    text(`Rs. ${money(Math.max(0, pay.balance))}`, PAGE.right - 4, sumAt + 28, { size: 9.5, style: 'bold', align: 'right' });
    y += height;
  }

  const fineWidth = SIGN - PAGE.left - 8;
  const fine = wrap(
    [company.declaration || DECLARATION, company.terms ? `Terms: ${company.terms}` : '', company.bank ? `\nBank Details\n${company.bank}` : ''].filter(Boolean).join('\n'),
    fineWidth,
  );
  const fineHeight = Math.max(80, fine.length * 10 + 24);
  room(fineHeight);
  box(PAGE.left, y, SIGN - PAGE.left, fineHeight);
  box(SIGN, y, PAGE.right - SIGN, fineHeight);
  text('Declaration', PAGE.left + 4, y + 11);
  font(8.5, 'normal');
  doc.line(PAGE.left + 4, y + 13, PAGE.left + 4 + doc.getTextWidth('Declaration'), y + 13);
  fine.forEach((s, i) => text(s, PAGE.left + 4, y + 23 + i * 10));
  text('Authorised Signatory', SIGN + 4, y + fineHeight / 2);
  wrap(company.name, PAGE.right - SIGN - 8, 8.5, 'bold').forEach((s, i) => text(s, SIGN + 4, y + fineHeight / 2 + 10 + i * 10, { style: 'bold' }));
  y += fineHeight;

  text('This is a Computer Generated Invoice', (PAGE.left + PAGE.right) / 2, y + 11, { size: 7, align: 'center' });
  return doc;
}
