// The Create Entries screens: what an entry may contain, checking what the browser sends, and the
// lists the forms suggest from (customers, suppliers, open invoices, stock items).
//
// An entry is saved in the app's own database and then sent to TallyPrime (see outbox.js), which sets its
// status: "posted" or "error", or "not_synced" while it waits (the purchase-bill inbox also has "review"
// and "approved"). Bank statements are only kept: nothing is read out of the file, so there is nothing to post.

import { computeInvoice, hasRows, INVOICE_GROUPS, isUsedLine, isUsedOther, isUsedService, lineProblem, otherProblem, serviceProblem, TAX_TYPES } from '../shared/invoice.js';
import { InvalidInput } from '../store/db.js';

/** For each kind: the name of the main party field (for messages), whether an amount is required, the first status. */
export const KINDS = {
  invoice: { party: 'Customer', amount: true, status: 'not_synced' },
  'sales-order': { party: 'Customer', amount: true, status: 'not_synced' },
  ledger: { party: 'Ledger name', amount: false, status: 'not_synced' },
  'purchase-bills': { party: 'Vendor', amount: true, status: 'review' },
  'bank-statements': { party: 'File name', amount: false, status: 'review' },
  'purchase-order': { party: 'Vendor', amount: true, status: 'not_synced' },
  'debit-note': { party: 'Vendor', amount: true, status: 'not_synced' },
  'credit-note': { party: 'Customer', amount: true, status: 'not_synced' },
  'delivery-note': { party: 'Party', amount: true, status: 'not_synced' },
  'receipt-note': { party: 'Party', amount: true, status: 'not_synced' },
  'stock-item': { party: 'Item name', amount: false, status: 'not_synced' },
  contra: { party: 'Cash or bank ledger', amount: true, status: 'not_synced' },
  'stock-journal': { party: 'Source item', amount: true, status: 'not_synced' },
  receipts: { party: 'Customer', amount: true, status: 'not_synced' },
  journals: { party: 'Debit ledger', amount: true, status: 'not_synced' },
};

/** A browser may only move a purchase bill or a bank statement between these; "posted" and "error" are set by sending it to TallyPrime. */
const REVIEW_STATUSES = ['review', 'approved'];
const REVIEWED_KINDS = ['purchase-bills', 'bank-statements'];
const CHANNELS = ['manual', 'upload', 'whatsapp'];
const MAX_AMOUNT = 1e11;

const text = (value, max) => String(value ?? '').trim().slice(0, max);

/** Keeps only plain values (short text, numbers, true/false, short lists of text) so the details column stays small. */
function cleanDetails(input) {
  if (input == null) return {};
  if (typeof input !== 'object' || Array.isArray(input)) throw new InvalidInput('details must be an object');
  const out = {};
  for (const [key, value] of Object.entries(input).slice(0, 24)) {
    if (!/^[A-Za-z][A-Za-z0-9]{0,29}$/.test(key)) continue;
    if (typeof value === 'string') out[key] = value.trim().slice(0, 300);
    else if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
    else if (typeof value === 'boolean') out[key] = value;
    else if (Array.isArray(value)) out[key] = value.filter((v) => typeof v === 'string').slice(0, 50).map((v) => v.trim().slice(0, 60));
  }
  return out;
}

const isRealDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);

/** The rows of one section of an invoice: the used ones, with only the known fields. */
function cleanRows(input, used, shape, problemOf, what) {
  const rows = (Array.isArray(input) ? input : []).filter((l) => l && typeof l === 'object' && used(l));
  if (rows.length > 100) throw new InvalidInput(`An invoice can have at most 100 ${what}`);
  const lines = rows.map(shape);
  const problem = problemOf(lines);
  if (problem) throw new InvalidInput(problem);
  return lines;
}

const cleanTaxes = (input) =>
  (Array.isArray(input) ? input : [])
    .filter((t) => t && typeof t === 'object' && text(t.ledger, 120))
    .slice(0, 6)
    .map((t) => ({ ledger: text(t.ledger, 120), pct: Number(t.pct) || 0, amount: Number(t.amount) || 0 }));

/** What a stock line and a service line have in common: discount, taxes, HSN code and description. */
const priced = (l) => ({
  hsn: text(l.hsn, 20),
  discMode: l.discMode === 'amt' ? 'amt' : 'pct',
  disc: Number(l.disc) || 0,
  taxAfterDiscount: l.taxAfterDiscount !== false,
  description: text(l.description, 300),
  // A line from the earlier form has a GST % instead of tax ledgers.
  ...(Array.isArray(l.taxes) ? { taxes: cleanTaxes(l.taxes) } : { gst: Number(l.gst) || 0 }),
});

/** The sections and extra blocks of an invoice, checked. Empty ones are left out. */
function cleanInvoice(input) {
  const d = input ?? {};
  const out = {};
  const sections = {
    lines: cleanRows(d.lines, isUsedLine, (l) => ({ item: text(l.item, 120), godown: text(l.godown, 120), unit: text(l.unit, 15), qty: Number(l.qty) || 0, rate: Number(l.rate) || 0, ...priced(l) }), lineProblem, 'item lines'),
    services: cleanRows(d.services, isUsedService, (l) => ({ ledger: text(l.ledger, 120), price: Number(l.price) || 0, ...priced(l) }), serviceProblem, 'service lines'),
    others: cleanRows(d.others, isUsedOther, (l) => ({ ledger: text(l.ledger, 120), amount: Math.round((Number(l.amount) || 0) * 100) / 100 }), otherProblem, 'other ledgers'),
  };
  for (const [key, rows] of Object.entries(sections)) if (rows.length) out[key] = rows;

  for (const [group, keys] of Object.entries(INVOICE_GROUPS)) {
    const source = d[group];
    if (!source || typeof source !== 'object' || Array.isArray(source)) continue;
    const block = Object.fromEntries(keys.map((key) => [key, text(source[key], 300)]).filter(([, value]) => value));
    if (Object.keys(block).length) out[group] = block;
  }
  return out;
}

/** Checks the fields of one entry. With `partial`, only the fields that were sent are checked and returned. */
export function cleanEntry(kind, body = {}, { partial = false } = {}) {
  const rule = KINDS[kind];
  if (!rule) throw new InvalidInput(`Unknown entry type "${kind}"`);
  const out = {};
  const has = (key) => !partial || body[key] !== undefined;

  if (has('party')) {
    out.party = text(body.party, 120);
    if (!out.party) throw new InvalidInput(`${rule.party} is required`);
  }
  if (has('date')) {
    const date = text(body.date, 10);
    if (!isRealDate(date)) throw new InvalidInput('Choose a valid date');
    out.date = date;
  }
  // An invoice with lines is worth what they add up to, whatever amount was sent.
  const invoice = kind === 'invoice' && has('details') ? cleanInvoice(body.details) : null;
  if (invoice && hasRows(invoice)) {
    const taxType = TAX_TYPES.includes(body.details.taxType) ? body.details.taxType : TAX_TYPES[0];
    out.amount = computeInvoice({ ...invoice, taxType }).total;
    if (!(out.amount > 0) || out.amount > MAX_AMOUNT) throw new InvalidInput('The invoice total must be greater than zero');
  } else if (has('amount')) {
    const raw = body.amount === '' || body.amount == null ? (rule.amount ? NaN : 0) : Number(body.amount);
    const amount = Math.round(raw * 100) / 100;
    if (!Number.isFinite(amount) || amount < 0 || amount > MAX_AMOUNT || (rule.amount && amount <= 0)) {
      throw new InvalidInput(rule.amount ? 'Enter an amount greater than zero' : 'The amount is not valid');
    }
    out.amount = amount;
  }
  if (has('number')) out.number = text(body.number, 40);
  if (has('narration')) out.narration = text(body.narration, 500);
  if (has('channel')) {
    if (body.channel !== undefined && !CHANNELS.includes(body.channel)) throw new InvalidInput('Unknown channel');
    out.channel = body.channel ?? 'manual';
  }
  if (has('details')) out.details = cleanDetails(body.details);
  if (invoice) Object.assign(out.details, invoice);
  if (body.status !== undefined) {
    if (!REVIEWED_KINDS.includes(kind) || !REVIEW_STATUSES.includes(body.status)) throw new InvalidInput('That status cannot be set from here');
    out.status = body.status;
  }
  return out;
}

/** A new entry from the request body: every field checked, and the first status for its kind. */
export function newEntry(kind, body) {
  const fields = cleanEntry(kind, body);
  return { kind, ...fields, status: fields.status ?? KINDS[kind].status };
}

// ------------------------------------------------------------ form lists

const isDebtor = (l) => /debtor/i.test(l.primary) || /debtor/i.test(l.parent);
const isCreditor = (l) => /creditor/i.test(l.primary) || /creditor/i.test(l.parent);
const byName = (a, b) => a.localeCompare(b);

/**
 * What the entry forms suggest: who the customers and suppliers are, which invoices are open, which stock
 * items exist. `ledgers` is the list of every ledger name in TallyPrime when it could be read.
 */
export function entryOptions(snapshot, { ledgers: tallyLedgers } = {}) {
  const ledgers = snapshot?.ledgers ?? [];
  const customers = new Map(ledgers.filter(isDebtor).map((l) => [l.name, l.parent || l.primary || 'Sundry Debtors']));
  for (const bill of snapshot?.receivables ?? []) if (!customers.has(bill.party)) customers.set(bill.party, 'Sundry Debtors');
  const suppliers = new Set(ledgers.filter(isCreditor).map((l) => l.name));
  for (const bill of snapshot?.payables ?? []) suppliers.add(bill.party);

  const bills = {};
  for (const bill of snapshot?.receivables ?? []) {
    (bills[bill.party] ??= []).push({ ref: bill.ref, amount: bill.amount, date: bill.date, dueDate: bill.dueDate });
  }
  for (const list of Object.values(bills)) list.sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''));

  const stock = snapshot?.stock ?? [];
  return {
    customers: [...customers].map(([name, group]) => ({ name, group })).sort((a, b) => a.name.localeCompare(b.name)),
    suppliers: [...suppliers].sort(byName),
    ledgers: [...new Set([...(tallyLedgers ?? []), ...ledgers.map((l) => l.name)])].sort(byName),
    bills,
    stockItems: stock.map((s) => ({ name: s.name, unit: s.unit })).sort((a, b) => a.name.localeCompare(b.name)),
    stockGroups: [...new Set(stock.map((s) => s.group))].sort(byName),
    groups: [...new Set(customers.values())].sort(byName),
  };
}

// ------------------------------------------------------------ the sales invoice

const low = (v) => String(v ?? '').trim().toLowerCase();

/** Whether a ledger sits under `root`, directly or through sub-groups. */
function under(ledger, root, parents) {
  let group = low(ledger.parent);
  for (let depth = 0; group && depth < 12; depth += 1) {
    if (group === low(root)) return true;
    group = parents.get(group);
  }
  return false;
}

/** What was typed on earlier invoices, newest first, so it does not have to be typed again. */
function remembered(invoices) {
  const items = {};
  const services = {};
  const parties = {};
  for (const e of invoices) {
    const d = e.details ?? {};
    for (const l of d.lines ?? []) items[l.item] ??= { rate: l.rate, hsn: l.hsn ?? '', taxes: l.taxes ?? [] };
    for (const l of d.services ?? []) services[l.ledger] ??= { price: l.price, hsn: l.hsn ?? '', taxes: l.taxes ?? [] };
    if (d.buyer || d.ship) parties[e.party] ??= { buyer: d.buyer ?? {}, ship: d.ship ?? null };
  }
  return { items, services, parties };
}

/**
 * The lists of the Create Sales Invoice screen. `ledgers` and `groups` are TallyPrime's (name and parent);
 * `defaults` are the ledger and godown names the connector uses on its own, which it can create.
 */
export function invoiceOptions({ ledgers = [], groups = [], godowns = [], voucherTypes = [], invoices = [], defaults }) {
  const parents = new Map(groups.map((g) => [low(g.name), low(g.parent)]));
  const unique = (list) => [...new Set(list.filter(Boolean))].sort(byName);
  const listed = (root) => ledgers.filter((l) => under(l, root, parents)).map((l) => l.name);
  return {
    salesLedgers: unique([...listed('Sales Accounts'), defaults.salesLedger]),
    taxLedgers: unique([...listed('Duties & Taxes'), ...Object.values(defaults.taxLedgers)]),
    godowns: unique([...godowns.map((g) => g.name), defaults.godown]),
    // Where money can be received: the receipt screen's "Account" list.
    bankLedgers: unique([...listed('Bank Accounts'), ...listed('Bank OD A/c'), ...listed('Cash-in-Hand')]),
    voucherTypes: [...new Set(['Sales', ...voucherTypes.map((v) => v.name)])],
    memory: remembered(invoices),
    invoiceDefaults: defaults,
  };
}
