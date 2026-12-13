// The Create Entries screens: what an entry may contain, checking what the browser sends, and the
// lists the forms suggest from (customers, suppliers, open invoices, stock items).
//
// An entry is saved in the app's own database and then sent to TallyPrime (see outbox.js), which sets its
// status: "posted" or "error", or "not_synced" while it waits (the purchase-bill inbox also has "review"
// and "approved"). Bank statements are only kept: nothing is read out of the file, so there is nothing to post.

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
  if (has('amount')) {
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
