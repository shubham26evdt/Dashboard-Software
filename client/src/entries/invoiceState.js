// What the Create Sales Invoice screen holds while it is filled in, and how that becomes a saved entry.

import { computeInvoice, DEFAULT_TAX_LEDGERS, INVOICE_GROUPS, lineTotals, TAX_TYPES } from '../../../server/shared/invoice.js';
import { addDaysIso, isoToday } from './config.js';

export const GODOWN = 'Main Location';

export const emptyTaxRow = () => ({ ledger: '', pct: '', amount: '' });

const pricing = () => ({ hsn: '', discountOn: false, discMode: 'pct', disc: '', taxAfterDiscount: true, taxes: [], taxRow: emptyTaxRow(), description: '' });

export const emptyDraft = {
  stock: (godown = GODOWN) => ({ item: '', godown, qty: '1', unit: '', rate: '', ...pricing() }),
  service: () => ({ ledger: '', price: '', ...pricing() }),
  other: () => ({ ledger: '', amount: '' }),
};

/** A section's form as the row it adds: without the form-only fields, with the tax still in the boxes. */
export function draftToRow(kind, draft) {
  if (kind === 'other') return { ledger: draft.ledger.trim(), amount: draft.amount };
  const { discountOn, taxRow, ...row } = draft;
  const pending = taxRow.ledger.trim() && (Number(taxRow.pct) > 0 || Number(taxRow.amount) > 0) ? [taxRow] : [];
  return { ...row, disc: discountOn ? row.disc : '', taxes: [...row.taxes, ...pending] };
}

export function rowToDraft(kind, row, godown) {
  if (kind === 'other') return { ledger: row.ledger, amount: String(row.amount) };
  const base = emptyDraft[kind](godown);
  const text = (v) => (v === undefined || v === null || v === 0 ? '' : String(v));
  return {
    ...base,
    ...row,
    ...(kind === 'stock' ? { qty: text(row.qty), rate: text(row.rate) } : { price: text(row.price) }),
    discountOn: Number(row.disc) > 0,
    disc: text(row.disc),
    taxes: (row.taxes ?? []).map((t) => ({ ledger: t.ledger, pct: text(t.pct), amount: text(t.amount) })),
    taxRow: emptyTaxRow(),
  };
}

/** Whether anything was typed into a section's form that has not been added yet. */
export function isDirtyDraft(kind, draft, godown) {
  const empty = emptyDraft[kind](godown);
  return Object.keys(empty).some((k) => JSON.stringify(draft[k]) !== JSON.stringify(empty[k]));
}

/** The figures in a section's summary box. */
export function draftTotals(kind, draft) {
  if (kind === 'other') {
    const amount = Number(draft.amount) || 0;
    return { gross: amount, discount: 0, net: amount, taxes: [], total: amount };
  }
  return lineTotals(draftToRow(kind, draft), kind);
}

// ------------------------------------------------------------- the whole invoice

/** One object per extra block, holding every one of its fields as text. */
function blocks(source = {}, defaults = {}) {
  return Object.fromEntries(
    Object.entries(INVOICE_GROUPS).map(([group, keys]) => [group, Object.fromEntries(keys.map((k) => [k, source[group]?.[k] ?? defaults[group]?.[k] ?? '']))]),
  );
}

/**
 * The form for a new invoice (`preset` can name the customer), or for a saved one. Invoices saved by the
 * earlier form are read into the same shape: a GST % becomes its tax ledgers, a bare amount a service line.
 */
export function initialInvoice({ entry, preset, salesLedger = '', taxLedgers = DEFAULT_TAX_LEDGERS }) {
  const d = entry?.details ?? {};
  const defaults = { buyer: { country: 'India' } };
  const header = {
    party: entry?.party ?? preset?.party ?? '',
    date: entry?.date ?? isoToday(),
    number: entry?.number ?? '',
    salesLedger: entry ? (d.salesLedger ?? '') : salesLedger,
    voucherType: d.voucherType || 'Sales',
    dueDate: entry ? (d.dueDate ?? '') : addDaysIso(isoToday(), 30),
    narration: entry?.narration ?? '',
    shipSame: !d.ship,
    lines: [],
    services: [],
    others: [],
    ...blocks(d, defaults),
  };
  if (!entry) return header;

  const t = computeInvoice(d, taxLedgers);
  const asTaxes = (row) => (row.taxes ?? []).map((x) => ({ ledger: x.ledger, pct: x.pct || '', amount: x.pct ? '' : x.amount }));
  header.lines = (d.lines ?? []).map((l, i) => ({ ...l, godown: l.godown || GODOWN, taxes: l.taxes ?? asTaxes(t.stock[i] ?? {}) }));
  header.services = (d.services ?? []).map((l, i) => ({ ...l, taxes: l.taxes ?? asTaxes(t.services[i] ?? {}) }));
  header.others = d.others ?? [];
  if (!d.buyer) header.buyer = { ...header.buyer, address: d.address ?? '', gstin: d.gstin ?? '' };
  if (!header.lines.length && !header.services.length && !header.others.length && Number(entry.amount) > 0) {
    header.services = [{ ledger: salesLedger || 'Sales', price: entry.amount, hsn: '', disc: '', discMode: 'pct', taxAfterDiscount: true, taxes: [], description: '' }];
    header.salesLedger ||= salesLedger || 'Sales';
  }
  return header;
}

const trimmed = (block) => Object.fromEntries(Object.entries(block).map(([k, v]) => [k, String(v ?? '').trim()]).filter(([, v]) => v));

/** The body to send to the server for this invoice. `number` is '' when the dashboard should number it. */
export function invoicePayload(inv, { number, group }) {
  const buyer = trimmed(inv.buyer);
  // "India" alone is only the default in the box, not a detail somebody gave.
  const hasBuyer = Object.keys(buyer).some((k) => k !== 'country');
  const details = {
    salesLedger: inv.salesLedger.trim(),
    voucherType: inv.voucherType,
    dueDate: inv.dueDate,
    taxType: TAX_TYPES[0],
    lines: inv.lines,
    services: inv.services,
    others: inv.others,
    order: trimmed(inv.order),
    dispatch: trimmed(inv.dispatch),
    ...(hasBuyer ? { buyer, gstin: buyer.gstin ?? '', address: buyer.address ?? '' } : {}),
    ...(inv.shipSame ? {} : { ship: trimmed(inv.ship) }),
    ...(group ? { group } : {}),
  };
  return { party: inv.party.trim(), date: inv.date, number, narration: inv.narration.trim(), amount: computeInvoice(details).total, details };
}

/** What still stops this invoice being created, as sentences. */
export function invoiceErrors(inv) {
  const out = [];
  if (!inv.party.trim()) out.push('Select the customer.');
  if (!inv.salesLedger.trim()) out.push('Select the sales ledger.');
  if (!inv.date) out.push('Choose the invoice date.');
  if (!inv.lines.length && !inv.services.length && !inv.others.length) out.push('Add at least one item.');
  else if (computeInvoice(inv).total <= 0) out.push('The invoice total must be greater than zero.');
  return out;
}
