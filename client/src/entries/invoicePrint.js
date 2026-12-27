// The printable tax invoice. It opens in its own window; "Save as PDF" is chosen in the print dialog.
import { amountInWords, computeInvoice } from '../../../server/shared/invoice.js';

const html = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const money = (n) => Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = (iso) => (iso ? iso.split('-').reverse().join('/') : '');
const lines = (s) => html(s).replace(/\n/g, '<br>');

/** "Indian Rupee Twenty-Nine Thousand Five Hundred Only" */
const inWords = (n) =>
  amountInWords(n)
    .replace(/^Rupees /, 'Indian Rupee ')
    .replace(/(Twenty|Thirty|Forty|Fifty|Sixty|Seventy|Eighty|Ninety) (One|Two|Three|Four|Five|Six|Seven|Eight|Nine)\b/g, '$1-$2');

/** Which tax a ledger is, so the items table can give each its own column. */
const taxKind = (ledger) =>
  /igst|integrated/i.test(ledger) ? 'IGST' : /cgst|central/i.test(ledger) ? 'CGST' : /sgst|utgst|state tax/i.test(ledger) ? 'SGST' : ledger;

/** The percentage and amount of one kind of tax on one line. */
function taxOf(row, kind) {
  const own = row.taxes.filter((t) => taxKind(t.ledger) === kind);
  return { pct: own.reduce((s, t) => s + (t.pct || 0), 0), amount: own.reduce((s, t) => s + t.amount, 0), any: own.length > 0 };
}

/** "Due on Receipt", "Net 30", or whatever was typed as the terms of payment. */
function paymentTerms(entry, d) {
  if (d.order?.terms) return d.order.terms;
  if (!d.dueDate || d.dueDate <= entry.date) return 'Due on Receipt';
  return `Net ${Math.round((Date.parse(d.dueDate) - Date.parse(entry.date)) / 86_400_000)}`;
}

function address(p, name) {
  return [
    name ? `<b class="who">${html(name)}</b>` : '',
    p.address ? lines(p.address) : '',
    html([p.pincode, p.state].filter(Boolean).join(' ')),
    html(p.country),
    p.gstin ? `GSTIN ${html(p.gstin)}` : '',
  ]
    .filter(Boolean)
    .join('<br>');
}

/** The local date of an ISO time, dd/mm/yyyy. */
function dayOf(iso) {
  const d = iso ? new Date(iso) : new Date();
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
}

/** `pay`: what has been received against the invoice so far (see getInvoicePayments), or null. */
function page(entry, company, pay) {
  const d = entry.details ?? {};
  const t = computeInvoice(d);
  const rows = [
    ...t.stock.map((r) => ({ ...r, name: r.item, quantity: `${money(r.qty)}<br>${html(r.unit)}`, unitPrice: r.rate })),
    ...t.services.map((r) => ({ ...r, name: r.ledger, quantity: '', unitPrice: r.price })),
  ];
  const kinds = [...new Set(rows.flatMap((r) => r.taxes.map((x) => taxKind(x.ledger))))];
  const discounted = rows.some((r) => r.discount);
  const { order = {}, dispatch = {} } = d;
  const buyer = d.buyer ?? { address: d.address, gstin: d.gstin };
  const ship = d.ship ?? buyer;
  const buyerName = buyer.name || entry.party;

  const stateName = buyer.placeOfSupply || ship.state || buyer.state || '';
  const stateCode = /^\d\d/.exec(buyer.gstin ?? '')?.[0] ?? '';
  const supply = stateName ? `${stateName}${stateCode ? ` (${stateCode})` : ''}` : '';

  const head =
    '<tr><th rowspan="2" class="sr">#</th><th rowspan="2">Item &amp; Description</th><th rowspan="2">HSN/SAC</th><th rowspan="2" class="n">Qty</th><th rowspan="2" class="n">Rate</th>' +
    (discounted ? '<th rowspan="2" class="n">Disc.</th>' : '') +
    kinds.map((k) => `<th colspan="2" class="c">${html(k)}</th>`).join('') +
    '<th rowspan="2" class="n">Amount</th></tr>' +
    `<tr>${kinds.map(() => '<th class="n">%</th><th class="n">Amt</th>').join('')}</tr>`;

  const discountText = (r) => (!r.discount ? '' : r.discMode === 'amt' ? money(r.discount) : `${r.disc}%`);
  const body = rows.length
    ? rows
        .map(
          (r, i) =>
            `<tr><td class="sr">${i + 1}</td><td>${html(r.name)}${r.description ? `<div class="soft">${lines(r.description)}</div>` : ''}</td><td>${html(r.hsn)}</td>` +
            `<td class="n">${r.quantity}</td><td class="n">${money(r.unitPrice)}</td>` +
            (discounted ? `<td class="n">${discountText(r)}</td>` : '') +
            kinds
              .map((k) => {
                const x = taxOf(r, k);
                return `<td class="n">${x.pct ? `${x.pct}%` : ''}</td><td class="n">${x.any ? money(x.amount) : ''}</td>`;
              })
              .join('') +
            `<td class="n">${money(r.net)}</td></tr>`,
        )
        .join('')
    : t.others.length
      ? ''
      : `<tr><td class="sr">1</td><td>${html(entry.narration || 'Sales')}</td><td></td><td></td><td></td><td class="n">${money(entry.amount)}</td></tr>`;

  // One total line for each tax at each rate, such as "IGST18 (18%)".
  const taxTotals = new Map();
  for (const r of rows) {
    for (const x of r.taxes) {
      const label = x.pct ? `${taxKind(x.ledger)}${x.pct} (${x.pct}%)` : taxKind(x.ledger);
      taxTotals.set(label, (taxTotals.get(label) ?? 0) + x.amount);
    }
  }
  const total = (label, value, cls = '') => `<tr class="${cls}"><td>${label}</td><td class="n">${money(value)}</td></tr>`;
  const totals =
    (rows.length || t.others.length ? total('Sub Total', t.taxable) : '') +
    [...taxTotals].map(([label, value]) => total(html(label), value)).join('') +
    t.others.map((x) => total(html(x.ledger), x.amount)).join('') +
    (t.roundOff ? total('Round off', t.roundOff) : '') +
    total('Total', entry.amount, 'strong') +
    (pay?.paid > 0 ? total('Payments received', pay.paid) : '') +
    total(pay?.paid > 0 && !(pay.balance > 0) ? 'Paid in full' : 'Balance Due', pay?.paid > 0 ? Math.max(0, pay.balance) : entry.amount, 'due');

  // The instalments, one line each, under the items: the copy given to the customer shows the latest balance.
  const payments =
    pay?.paid > 0
      ? `<div class="pays"><b>Payments received</b><table><thead><tr><th>Date</th><th>Against</th><th>Mode</th><th class="n">Amount</th></tr></thead><tbody>` +
        pay.payments.map((p) => `<tr><td>${day(p.date)}</td><td>${html(p.kind)} ${html(p.number)}</td><td>${html(p.mode)}</td><td class="n">${money(p.amount)}</td></tr>`).join('') +
        (pay.earlier > 0 ? `<tr><td></td><td>Received earlier</td><td></td><td class="n">${money(pay.earlier)}</td></tr>` : '') +
        `<tr class="sum"><td colspan="3" class="n">Total received</td><td class="n">${money(pay.paid)}</td></tr>` +
        `<tr class="sum"><td colspan="3" class="n">${pay.balance > 0 ? 'Balance due' : 'Paid in full'} as on ${dayOf(pay.asOf)}</td><td class="n">${money(Math.max(0, pay.balance))}</td></tr>` +
        '</tbody></table></div>'
      : '';

  const transport = [
    ['Order No.', order.number],
    ['Order Date', day(order.date)],
    ['Delivery Note', dispatch.noteNo],
    ['Dispatched Through', dispatch.through],
    ['Destination', dispatch.destination],
    ['LR-RR No.', dispatch.billNo],
    ['Vehicle No.', dispatch.vehicle],
  ]
    .filter(([, value]) => value)
    .map(([label, value]) => `${label}: ${html(value)}`)
    .join(' &nbsp;·&nbsp; ');

  const logo = /^data:image\/(png|jpe?g);base64,[A-Za-z0-9+/=]+$/.test(company.logo ?? '') ? `<img src="${company.logo}" alt="">` : '';
  const notes = [company.notes, entry.narration && rows.length ? entry.narration : ''].filter(Boolean).join('\n');

  return `<!doctype html><html><head><meta charset="utf-8"><title>Invoice ${html(entry.number)}</title><style>
    @page { size: A4; margin: 10mm; }
    * { box-sizing: border-box; }
    body { margin: 0 auto; max-width: 190mm; font: 11.5px/1.38 Helvetica, Arial, sans-serif; color: #111; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .sheet { min-height: 270mm; border: 1px solid #a9a9a9; }
    .soft, .label { color: #555; }
    .n { text-align: right; white-space: nowrap; }
    .c { text-align: center; }
    .top { display: grid; grid-template-columns: ${logo ? '52mm' : '4mm'} 1fr auto; align-items: center; padding: 6px 8px 5px 10px; border-bottom: 1px solid #a9a9a9; }
    .top img { max-width: 46mm; max-height: 24mm; }
    .top h2 { margin: 0 0 4px; font-size: 16px; }
    .top h1 { align-self: end; margin: 0; font-size: 28px; font-weight: 400; white-space: nowrap; }
    .split { display: grid; grid-template-columns: 1fr 1fr; border-bottom: 1px solid #a9a9a9; }
    .split > div + div { border-left: 1px solid #a9a9a9; }
    .split > div { padding: 4px 6px; }
    .split.head { background: #f2f2f4; font-weight: 700; }
    .meta dl { display: grid; grid-template-columns: 38mm 1fr; margin: 0; row-gap: 2px; }
    .meta dt { color: #555; }
    .meta dd { margin: 0; font-weight: 700; }
    .parties { min-height: 30mm; }
    .parties .who { font-size: 12.5px; }
    .note { padding: 7px 12px; border-bottom: 1px solid #a9a9a9; }
    table { width: 100%; border-collapse: collapse; }
    .items th, .items td { padding: 3px 6px; border: 1px solid #a9a9a9; border-top: 0; text-align: left; vertical-align: top; }
    .items th { background: #f2f2f4; font-weight: 700; vertical-align: bottom; }
    .items th.n, .items td.n { text-align: right; }
    .items th.c { text-align: center; }
    .items tr > :first-child { border-left: 0; }
    .items tr > :last-child { border-right: 0; }
    .items .sr { width: 9mm; text-align: center; }
    thead { display: table-header-group; }
    tr { page-break-inside: avoid; }
    .bottom { display: grid; grid-template-columns: 1fr 44%; align-items: start; }
    .words { padding: 8px 8px 10px; }
    .words b.big { display: block; margin-bottom: 10px; font-style: italic; }
    .words p { margin: 0 0 10px; }
    .totals { border-left: 1px solid #a9a9a9; border-bottom: 1px solid #a9a9a9; padding: 4px 0; }
    .totals td { padding: 3px 8px; text-align: right; }
    .totals .strong td { font-weight: 700; }
    .totals .due td { font-weight: 700; font-size: 13px; }
    .pays { padding: 6px 8px 8px; border-top: 1px solid #a9a9a9; }
    .pays table { margin-top: 3px; }
    .pays th, .pays td { padding: 3px 6px; border: 1px solid #a9a9a9; text-align: left; }
    .pays th { background: #f2f2f4; }
    .pays th.n, .pays td.n { text-align: right; }
    .pays .sum td { font-weight: 700; }
  </style></head><body><div class="sheet">
    <div class="top">
      <div>${logo}</div>
      <div>
        <h2>${html(company.name || 'Your business name')}</h2>
        ${[company.address ? lines(company.address) : '', company.gstin ? `GSTIN ${html(company.gstin)}` : '', html(company.phone), html(company.email), html(company.website)].filter(Boolean).join('<br>')}
      </div>
      <h1>TAX INVOICE</h1>
    </div>
    <div class="split meta">
      <div><dl>
        <dt>#</dt><dd>: ${html(entry.number)}</dd>
        <dt>Invoice Date</dt><dd>: ${day(entry.date)}</dd>
        <dt>Terms</dt><dd>: ${html(paymentTerms(entry, d))}</dd>
        <dt>Due Date</dt><dd>: ${day(d.dueDate || entry.date)}</dd>
      </dl></div>
      <div>${supply ? `<dl><dt>Place Of Supply</dt><dd>: ${html(supply)}</dd></dl>` : ''}</div>
    </div>
    <div class="split head"><div>Bill To</div><div>Ship To</div></div>
    <div class="split parties">
      <div>${address(buyer, buyerName)}</div>
      <div>${address(ship, ship.name && ship.name !== buyerName ? ship.name : '')}</div>
    </div>
    ${company.declaration ? `<div class="note">${lines(company.declaration)}</div>` : ''}
    ${transport ? `<div class="note">${transport}</div>` : ''}
    <table class="items"><thead>${head}</thead><tbody>${body}</tbody></table>
    <div class="bottom">
      <div class="words">
        <span class="label">Total In Words</span><b class="big">${inWords(entry.amount)}</b>
        ${notes ? `<p><span class="label">Notes</span><br>${lines(notes)}</p>` : ''}
        ${company.bank ? `<p>${lines(company.bank)}</p>` : ''}
        ${company.terms ? `<p><span class="label">Terms &amp; Conditions</span><br>${lines(company.terms)}</p>` : ''}
      </div>
      <table class="totals">${totals}</table>
    </div>
    ${payments}
  </div>
    <script>addEventListener('load', function () { setTimeout(function () { print(); }, 250); });</script>
  </body></html>`;
}

/** Opens a window right away (inside the click, so it is not blocked). Fill it with showInvoice. */
export const openInvoiceWindow = () => window.open('', '_blank');

export function showInvoice(win, entry, company, pay = null) {
  if (!win) return false;
  win.document.open();
  win.document.write(page(entry, company ?? {}, pay));
  win.document.close();
  return true;
}
