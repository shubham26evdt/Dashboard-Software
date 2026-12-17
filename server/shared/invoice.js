// The arithmetic of a sales invoice, used by the form in the browser, the server and the printed bill,
// so the three can never disagree.
//
// An invoice has stock lines (a stock item: quantity x price), service lines (an income ledger and a price)
// and other ledgers (a ledger and an amount, such as freight or a discount). A stock or service line may
// have a discount (percent or rupees) and any number of tax ledgers.

/** Kept for invoices saved with the earlier form, which had a GST type and a GST % per line. */
export const TAX_TYPES = ['Within state (CGST + SGST)', 'Other state (IGST)'];

/** The tax ledger names used when nothing else is configured. */
export const DEFAULT_TAX_LEDGERS = { cgst: 'Output CGST', sgst: 'Output SGST', igst: 'Output IGST' };

/** The extra blocks of an invoice and the fields each one may hold. */
export const INVOICE_GROUPS = {
  buyer: ['name', 'mailingName', 'address', 'state', 'pincode', 'country', 'gstin', 'registrationType', 'placeOfSupply'],
  ship: ['name', 'mailingName', 'address', 'state', 'pincode', 'gstin'],
  order: ['number', 'date', 'terms', 'reference', 'deliveryTerms'],
  dispatch: ['noteNo', 'noteDate', 'docNo', 'through', 'destination', 'carrier', 'billNo', 'billDate', 'vehicle'],
  ewayBill: [
    'supplyType', 'subType', 'subTypeDescription', 'docType', 'docNumber', 'docDate',
    'mode', 'transporterId', 'vehicleNumber', 'vehicleType', 'transporterName', 'distance',
    'transportDocType', 'transportDocNumber', 'transportDocDate',
  ],
};

export const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const filled = (v) => String(v ?? '').trim() !== '';
const sumOf = (list, key) => round2(list.reduce((s, x) => s + num(x[key]), 0));

/** Lines that have anything in them. Empty rows are ignored. */
export const isUsedLine = (l) => ['item', 'qty', 'rate'].some((k) => filled(l?.[k]));
export const isUsedService = (l) => ['ledger', 'price'].some((k) => filled(l?.[k]));
export const isUsedOther = (l) => ['ledger', 'amount'].some((k) => filled(l?.[k]));

export const hasRows = (details = {}) =>
  (details.lines ?? []).some(isUsedLine) || (details.services ?? []).some(isUsedService) || (details.others ?? []).some(isUsedOther);

/** The tax ledgers of a line. A line from the earlier form carries a GST % instead. */
function taxesOf(line, interState, names) {
  if (Array.isArray(line.taxes)) return line.taxes.filter((t) => filled(t?.ledger));
  const gst = num(line.gst);
  if (!gst) return [];
  return interState ? [{ ledger: names.igst, pct: gst }] : [{ ledger: names.cgst, pct: gst / 2 }, { ledger: names.sgst, pct: gst / 2 }];
}

/**
 * Gross, discount, taxable value and taxes of one stock line (`kind` "stock") or service line ("service").
 * A tax with a percentage is worked out from it, on the value after the discount unless the line says
 * `taxAfterDiscount: false`; a tax without one keeps the amount typed in.
 */
export function lineTotals(line, kind = 'stock', interState = false, names = DEFAULT_TAX_LEDGERS) {
  const gross = round2(kind === 'stock' ? num(line.qty) * num(line.rate) : num(line.price));
  const disc = Math.max(0, num(line.disc));
  const discount = round2(line.discMode === 'amt' ? Math.min(disc, gross) : (gross * Math.min(disc, 100)) / 100);
  const net = round2(gross - discount);
  const base = line.taxAfterDiscount === false ? gross : net;
  const taxes = taxesOf(line, interState, names).map((t) => ({
    ledger: String(t.ledger).trim(),
    pct: num(t.pct),
    amount: num(t.pct) > 0 ? round2((base * num(t.pct)) / 100) : round2(t.amount),
  }));
  const tax = sumOf(taxes, 'amount');
  return { gross, discount, net, taxes, tax, total: round2(net + tax) };
}

/** Totals of the whole invoice. The total is rounded to the rupee. `names` are the tax ledgers for lines that only have a GST %. */
export function computeInvoice(details = {}, names = DEFAULT_TAX_LEDGERS) {
  const interState = details.taxType === TAX_TYPES[1];
  const stock = (details.lines ?? []).filter(isUsedLine).map((l) => ({ ...l, qty: num(l.qty), rate: num(l.rate), disc: num(l.disc), ...lineTotals(l, 'stock', interState, names) }));
  const services = (details.services ?? []).filter(isUsedService).map((l) => ({ ...l, price: num(l.price), disc: num(l.disc), ...lineTotals(l, 'service', interState, names) }));
  const others = (details.others ?? []).filter(isUsedOther).map((l) => ({ ledger: String(l.ledger ?? '').trim(), amount: round2(num(l.amount)) }));

  const priced = [...stock, ...services];
  const byLedger = new Map();
  for (const t of priced.flatMap((l) => l.taxes)) byLedger.set(t.ledger, round2((byLedger.get(t.ledger) ?? 0) + t.amount));
  const taxes = [...byLedger].map(([ledger, amount]) => ({ ledger, amount }));

  const gross = sumOf(priced, 'gross');
  const discount = sumOf(priced, 'discount');
  const taxable = sumOf(priced, 'net');
  const tax = sumOf(taxes, 'amount');
  const other = sumOf(others, 'amount');
  const exact = round2(taxable + tax + other);
  const total = Math.round(exact);
  return { stock, services, others, taxes, gross, discount, taxable, tax, other, total, roundOff: round2(total - exact) };
}

// ------------------------------------------------------------------- checking

function discountProblem(l, gross, at) {
  if (num(l.disc) < 0) return `${at}: the discount cannot be negative`;
  if (l.discMode === 'amt') return num(l.disc) >= gross && num(l.disc) > 0 ? `${at}: the discount must be less than the price` : '';
  return num(l.disc) >= 100 ? `${at}: the discount must be below 100%` : '';
}

function taxProblem(l, at) {
  if (num(l.gst) < 0 || num(l.gst) > 100) return `${at}: the GST rate is not valid`;
  for (const t of Array.isArray(l.taxes) ? l.taxes : []) {
    if (num(t.pct) < 0 || num(t.pct) > 100) return `${at}: the tax rate of "${t.ledger}" is not valid`;
    if (num(t.amount) < 0) return `${at}: the tax amount of "${t.ledger}" cannot be negative`;
  }
  return '';
}

/** Why these stock lines cannot be saved, or '' when they can. */
export function lineProblem(lines) {
  for (const [i, l] of lines.entries()) {
    const at = `Item line ${i + 1}`;
    if (!filled(l.item)) return `${at}: choose the item`;
    if (!(num(l.qty) > 0)) return `${at}: enter a quantity greater than zero`;
    if (!(num(l.rate) > 0)) return `${at}: enter a rate greater than zero`;
    const problem = discountProblem(l, round2(num(l.qty) * num(l.rate)), at) || taxProblem(l, at);
    if (problem) return problem;
  }
  return '';
}

export function serviceProblem(lines) {
  for (const [i, l] of lines.entries()) {
    const at = `Service line ${i + 1}`;
    if (!filled(l.ledger)) return `${at}: choose the ledger`;
    if (!(num(l.price) > 0)) return `${at}: enter a price greater than zero`;
    const problem = discountProblem(l, num(l.price), at) || taxProblem(l, at);
    if (problem) return problem;
  }
  return '';
}

export function otherProblem(lines) {
  for (const [i, l] of lines.entries()) {
    if (!filled(l.ledger)) return `Other ledger ${i + 1}: choose the ledger`;
    if (!num(l.amount)) return `Other ledger ${i + 1}: enter an amount`;
  }
  return '';
}

// ------------------------------------------------------------------- in words

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const below100 = (n) => (n < 20 ? ONES[n] : [TENS[Math.floor(n / 10)], ONES[n % 10]].filter(Boolean).join(' '));
const below1000 = (n) => [n >= 100 ? `${ONES[Math.floor(n / 100)]} Hundred` : '', below100(n % 100)].filter(Boolean).join(' ');

function words(n) {
  const parts = [];
  if (n >= 1e7) parts.push(`${words(Math.floor(n / 1e7))} Crore`);
  if (n % 1e7 >= 1e5) parts.push(`${below100(Math.floor((n % 1e7) / 1e5))} Lakh`);
  if (n % 1e5 >= 1000) parts.push(`${below100(Math.floor((n % 1e5) / 1000))} Thousand`);
  if (n % 1000) parts.push(below1000(n % 1000));
  return parts.join(' ');
}

/** "Rupees One Lakh Twenty Thousand Only", with paise when there are any. */
export function amountInWords(amount) {
  const paise = Math.round(num(amount) * 100);
  const rupees = Math.floor(paise / 100);
  const rest = paise % 100;
  return `Rupees ${words(rupees) || 'Zero'}${rest ? ` and ${below100(rest)} Paise` : ''} Only`;
}
