// Read models for the Collection Center, Invoices and Receipts screens,
// built from the latest Tally snapshot plus the app's own store.

import {
  ACCOUNT_MANAGERS,
  CRM_STAGES,
  customerMeta,
  customerProfile,
  getSettings,
  listEntries,
  pendingFollowUps,
} from '../store/db.js';
import { monthEndBalances, payablesBuckets } from './insights.js';

const DAY_MS = 86_400_000;
const round2 = (n) => Math.round(n * 100) / 100;
const sum = (list, fn = (x) => x.amount) => round2(list.reduce((s, x) => s + fn(x), 0));
const isSales = (v) => /sales|invoice/i.test(v.type) && !/order|note|return/i.test(v.type);
const isReceipt = (v) => /receipt/i.test(v.type) && !/note/i.test(v.type);

function isoToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function daysSince(iso, today = isoToday()) {
  if (!iso) return null;
  return Math.round((new Date(`${today}T00:00:00`) - new Date(`${iso}T00:00:00`)) / DAY_MS);
}

function addDaysIso(iso, days) {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const isDebtor = (l) => /debtor/i.test(l.primary) || /debtor/i.test(l.parent);
const isCreditor = (l) => /creditor/i.test(l.primary) || /creditor/i.test(l.parent);

function groupLookup(snapshot) {
  const map = new Map((snapshot.ledgers ?? []).map((l) => [l.name, l.parent || l.primary]));
  return (party) => map.get(party) || 'Sundry Debtors';
}

function debtorGroups(snapshot) {
  const groups = new Set((snapshot.ledgers ?? []).filter(isDebtor).map((l) => l.parent || l.primary));
  if (!groups.size) groups.add('Sundry Debtors');
  return [...groups].sort();
}

// ------------------------------------------------------ Collection Center

export function buildCollections(snapshot) {
  const today = isoToday();
  const groupOf = groupLookup(snapshot);

  const lastPayment = new Map();
  for (const v of snapshot.vouchers.filter(isReceipt)) {
    if (v.date && (!lastPayment.has(v.party) || v.date > lastPayment.get(v.party))) lastPayment.set(v.party, v.date);
  }

  const nextFollowUp = new Map();
  for (const f of pendingFollowUps().sort((a, b) => a.dueDate.localeCompare(b.dueDate))) {
    if (!nextFollowUp.has(f.party)) nextFollowUp.set(f.party, f);
  }

  const billsByParty = new Map();
  for (const bill of snapshot.receivables) {
    billsByParty.set(bill.party, [...(billsByParty.get(bill.party) ?? []), bill]);
  }

  const customers = [...billsByParty].map(([party, bills]) => {
    const totalDue = sum(bills);
    const overdueBills = bills.filter((b) => b.overdueDays > 0);
    const oldestByDue = [...bills].sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? ''))[0];
    const oldestByDate = [...bills].sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''))[0];
    const followUp = nextFollowUp.get(party);
    return {
      party,
      group: groupOf(party),
      ...customerMeta(party),
      totalDue,
      totalOverdue: sum(overdueBills),
      lastPayment: lastPayment.get(party) ?? null,
      oldestDueDate: oldestByDue?.dueDate ?? null,
      oldestDueDays: daysSince(oldestByDue?.dueDate, today),
      oldestInvoiceDate: oldestByDate?.date ?? null,
      oldestInvoiceDays: daysSince(oldestByDate?.date, today),
      nextFollowUp: followUp
        ? {
            id: followUp.id,
            date: followUp.dueDate,
            note: followUp.note,
            ptpAmount: followUp.ptpAmount ? Math.min(followUp.ptpAmount, totalDue) : null,
            ptpMode: followUp.ptpMode,
          }
        : null,
      bills: bills.map(({ ref, date, dueDate, amount, overdueDays }) => ({ ref, date, dueDate, amount, overdueDays })),
    };
  });

  const vendorAdvances = (snapshot.ledgers ?? [])
    .filter((l) => isCreditor(l) && l.closing < 0)
    .map((l) => ({ name: l.name, amount: round2(-l.closing) }))
    .sort((a, b) => b.amount - a.amount);

  return {
    company: snapshot.company,
    fetchedAt: snapshot.fetchedAt,
    summary: {
      outstanding: sum(customers, (c) => c.totalDue),
      overdue: sum(customers, (c) => c.totalOverdue),
      advancePaid: sum(vendorAdvances),
      vendorAdvances,
      branchOutstanding: 0, // branch companies are not connected in this setup
      debtors: customers.length,
    },
    customers,
    managers: ACCOUNT_MANAGERS,
    stages: CRM_STAGES,
    groups: debtorGroups(snapshot),
    settings: getSettings(),
  };
}

// --------------------------------------------------------------- Invoices

const billKey = (party, ref) => `${party}\n${ref}`; // two customers can have a bill of the same number

/**
 * What was paid against each invoice, in the order it was paid: the receipts (and credit notes) that settle a
 * bill of that customer with the invoice's number, each with the part of it that went to that bill. One receipt can pay several
 * invoices, and several receipts can pay one: that is how a bill is paid in instalments.
 */
function paymentsByBill(snapshot) {
  const byRef = new Map();
  for (const v of snapshot.vouchers) {
    const kind = isReceipt(v) ? 'Receipt' : /credit note/i.test(v.type) ? 'Credit note' : null;
    if (!kind) continue;
    for (const a of v.allocations ?? []) {
      if (!/agst/i.test(a.type) || !(a.amount > 0)) continue;
      const key = billKey(a.party ?? v.party, a.ref);
      if (!byRef.has(key)) byRef.set(key, []);
      byRef.get(key).push({ date: v.date, number: v.number, kind, mode: kind === 'Receipt' ? (MODE_LABELS[v.mode.toLowerCase()] ?? v.mode) : '', amount: round2(a.amount) });
    }
  }
  for (const list of byRef.values()) list.sort((x, y) => (x.date ?? '').localeCompare(y.date ?? '') || String(x.number).localeCompare(String(y.number), undefined, { numeric: true }));
  return byRef;
}

/** Receipts saved in the dashboard that TallyPrime has not taken yet (it was closed): what each says it pays, by invoice. */
function waitingByBill() {
  const waiting = new Map();
  for (const e of listEntries('receipts')) {
    if (e.status !== 'not_synced' || e.details?.regular === false) continue;
    (e.details?.invoices ?? []).forEach((ref, i) => waiting.set(ref, round2((waiting.get(ref) ?? 0) + (Number(e.details?.applied?.[i]) || 0))));
  }
  return waiting;
}

export function buildInvoices(snapshot) {
  const today = isoToday();
  const groupOf = groupLookup(snapshot);
  const outstanding = new Map(snapshot.receivables.map((b) => [b.ref, b]));
  const payments = paymentsByBill(snapshot);
  const waiting = waitingByBill();
  const seen = new Set();

  const fromVouchers = snapshot.vouchers.filter(isSales).map((v) => {
    const number = v.refs[0] || v.number;
    seen.add(number);
    const bill = outstanding.get(number);
    const dueDate = bill?.dueDate ?? (v.creditDays != null && v.date ? addDaysIso(v.date, v.creditDays) : v.date);
    const balance = bill?.amount ?? 0;
    return { date: v.date, number, voucherNumber: v.number, party: v.party, amount: v.amount, dueDate, balance };
  });

  // Outstanding bills older than the voucher history window.
  const olderBills = snapshot.receivables
    .filter((b) => !seen.has(b.ref))
    .map((b) => ({ date: b.date, number: b.ref, voucherNumber: b.ref, party: b.party, amount: b.amount, dueDate: b.dueDate, balance: b.amount, older: true }));

  const invoices = [...fromVouchers, ...olderBills]
    .map((inv) => {
      const overdueDays = daysSince(inv.dueDate, today) ?? 0;
      const status = inv.balance <= 0 ? 'paid' : overdueDays > 0 ? 'overdue' : 'due';
      // `paid` is what the bill has lost since it was raised (always right); `payments` itemises it as far as the
      // vouchers go, and `earlier` is the rest (paid before the history TallyPrime is asked for, or adjusted there).
      // A bill older than that history only knows what is still owed, so it shows no payments.
      const known = !inv.older;
      const list = known ? (payments.get(billKey(inv.party, inv.number)) ?? []) : [];
      const paid = known ? Math.max(0, round2(inv.amount - inv.balance)) : 0;
      const earlier = Math.max(0, round2(paid - sum(list, (p) => p.amount)));
      const { older, ...rest } = inv;
      return { ...rest, group: groupOf(inv.party), overdueDays, status, paid, payments: list, earlier, waiting: waiting.get(inv.number) ?? 0 };
    })
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || b.number.localeCompare(a.number));

  return { company: snapshot.company, fetchedAt: snapshot.fetchedAt, invoices, groups: debtorGroups(snapshot) };
}

// --------------------------------------------------------------- Receipts

const MODE_LABELS = { 'e-fund transfer': 'NEFT / RTGS', 'cheque/dd': 'Cheque / DD', others: 'Others' };

export function buildReceipts(snapshot) {
  const groupOf = groupLookup(snapshot);
  const receipts = snapshot.vouchers
    .filter(isReceipt)
    .map((v) => ({
      number: v.number,
      refs: v.refs,
      date: v.date,
      party: v.party,
      group: groupOf(v.party),
      mode: MODE_LABELS[v.mode.toLowerCase()] ?? v.mode,
      amount: v.amount,
    }))
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || Number(b.number) - Number(a.number));

  return { company: snapshot.company, fetchedAt: snapshot.fetchedAt, receipts, groups: debtorGroups(snapshot) };
}

// ---------------------------------------------------------------- Ledgers

/** One row per customer: contact details, what they owe, and their account manager. */
// -------------------------------------------------------------- Stock Items

/**
 * Stock items for the Stock Items page: what is in stock now (quantity, value, cost rate) and what was
 * sold of each item between `from` and `to` (ISO dates, either may be left out): quantity, value before
 * tax, average price and the last sale. `available: false` when Tally did not return the items;
 * `salesAvailable: false` when it did not return the sales lines.
 */
export function buildStock(snapshot, { from, to } = {}) {
  const base = { company: snapshot.company, fetchedAt: snapshot.fetchedAt };
  const empty = { ...base, available: false, items: [], groups: [], categories: [], salesAvailable: false, salesSince: null };
  if (!snapshot.stock) return empty;

  const sold = new Map();
  for (const line of snapshot.salesLines ?? []) {
    if ((from && line.date < from) || (to && line.date > to)) continue;
    const s = sold.get(line.name) ?? { qty: 0, amount: 0, last: '' };
    s.qty += line.qty;
    s.amount += line.amount;
    if (line.date > s.last) s.last = line.date;
    sold.set(line.name, s);
  }

  const items = snapshot.stock
    .map(({ name, group, category, unit, qty, rate, value }) => {
      const s = sold.get(name);
      const qtySold = round2(s?.qty ?? 0);
      const salesValue = round2(s?.amount ?? 0);
      return {
        name,
        group,
        category: category ?? '',
        unit,
        qty,
        value,
        qtySold,
        salesValue,
        avgSalesPrice: qtySold ? round2(salesValue / qtySold) : 0,
        avgCostPrice: rate,
        lastSaleDate: s?.last || null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  const distinct = (key) => [...new Set(items.map((i) => i[key]).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  return {
    ...base,
    available: true,
    items,
    groups: distinct('group'),
    categories: distinct('category'),
    salesAvailable: Boolean(snapshot.salesLines),
    salesSince: snapshot.salesSince ?? null,
  };
}

// --------------------------------------------------------------- Purchases

const isPurchase = (v) => /purchase/i.test(v.type) && !/order|note|return/i.test(v.type);
const isPayment = (v) => /^payment/i.test(v.type);
const isDebitNote = (v) => /debit\s*note/i.test(v.type);

/**
 * What is owed to suppliers, for the Payables and Bills screens: every purchase bill of the last 12
 * months (open and paid) plus older bills still open, the open ones by supplier, the payables timeline
 * and month-end AR vs AP, and suppliers who are also customers (their dues can be set off).
 */
export function buildPurchases(snapshot, now = new Date()) {
  const today = isoToday();
  const open = new Map(snapshot.payables.map((b) => [b.ref, b]));
  const payments = snapshot.vouchers.filter(isPayment);

  // Which payments settled which bill.
  const paidBy = new Map();
  for (const p of payments) for (const ref of new Set(p.refs ?? [])) paidBy.set(ref, [...(paidBy.get(ref) ?? []), p.number]);

  const seen = new Set();
  const fromVouchers = snapshot.vouchers.filter(isPurchase).map((v) => {
    const ref = v.refs?.[0] || v.number;
    seen.add(ref);
    const bill = open.get(ref);
    const dueDate = bill?.dueDate ?? (v.creditDays != null && v.date ? addDaysIso(v.date, v.creditDays) : v.date);
    return { ref, party: v.party, date: v.date, dueDate, amount: v.amount, balance: bill?.amount ?? 0 };
  });
  // Open bills older than the voucher history window.
  const older = snapshot.payables
    .filter((b) => !seen.has(b.ref))
    .map((b) => ({ ref: b.ref, party: b.party, date: b.date, dueDate: b.dueDate, amount: b.amount, balance: b.amount }));

  const bills = [...fromVouchers, ...older]
    .map((b) => {
      const overdueDays = daysSince(b.dueDate, today) ?? 0;
      const status = b.balance <= 0 ? 'paid' : overdueDays > 0 ? 'overdue' : 'due';
      return { ...b, overdueDays, status, payments: paidBy.get(b.ref) ?? [] };
    })
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || a.ref.localeCompare(b.ref));

  const unpaid = bills.filter((b) => b.balance > 0);
  const byParty = new Map();
  for (const b of unpaid) byParty.set(b.party, [...(byParty.get(b.party) ?? []), b]);
  const vendors = [...byParty]
    .map(([party, list]) => {
      const overdue = list.filter((b) => b.status === 'overdue');
      return {
        party,
        bills: list.length,
        payable: sum(list, (b) => b.balance),
        overdue: sum(overdue, (b) => b.balance),
        oldestDue: list.map((b) => b.dueDate).filter(Boolean).sort()[0] ?? null,
        overdueDays: overdue.length ? Math.max(...overdue.map((b) => b.overdueDays)) : 0,
      };
    })
    .sort((a, b) => b.payable - a.payable || a.party.localeCompare(b.party));

  const overdue = unpaid.filter((b) => b.status === 'overdue');
  const buckets = payablesBuckets(snapshot.payables, now);
  const timeline = [
    ['overdue', 'Overdue'],
    ['week', 'Due this week'],
    ['month', 'Due this month'],
    ['later', 'Not overdue'],
  ].map(([key, label]) => ({ key, label, amount: sum(buckets[key]), count: buckets[key].length }));

  // A supplier that is also a customer: what you owe them and what they owe you.
  const weOwe = new Map();
  for (const b of snapshot.payables) weOwe.set(b.party, round2((weOwe.get(b.party) ?? 0) + b.amount));
  const owedToUs = new Map();
  for (const b of snapshot.receivables) owedToUs.set(b.party, round2((owedToUs.get(b.party) ?? 0) + b.amount));
  const setOff = [...weOwe]
    .filter(([party]) => owedToUs.has(party))
    .map(([party, owe]) => ({ party, owe, due: owedToUs.get(party) }))
    .sort((a, b) => Math.min(b.owe, b.due) - Math.min(a.owe, a.due) || a.party.localeCompare(b.party));

  const payable = sum(unpaid, (b) => b.balance);
  const receivable = sum(snapshot.receivables);
  return {
    company: snapshot.company,
    fetchedAt: snapshot.fetchedAt,
    bills,
    vendors,
    totals: {
      payable,
      overdue: sum(overdue, (b) => b.balance),
      overdueBills: overdue.length,
      openBills: unpaid.length,
      paidBills: bills.length - unpaid.length,
      vendors: vendors.length,
      paid: sum(payments),
      payments: payments.length,
      settledBills: paidBy.size,
    },
    timeline,
    months: monthEndBalances(snapshot, now, 12),
    position: { receivables: receivable, payables: payable, net: round2(receivable - payable) },
    setOff,
  };
}

/** Vouchers of one kind (payments made), newest first. */
function voucherList(snapshot, test) {
  const vouchers = snapshot.vouchers
    .filter(test)
    .map((v) => ({ number: v.number, refs: v.refs ?? [], date: v.date, party: v.party, mode: MODE_LABELS[(v.mode ?? '').toLowerCase()] ?? v.mode ?? '', amount: v.amount }))
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || String(b.number).localeCompare(String(a.number), undefined, { numeric: true }));
  return {
    company: snapshot.company,
    fetchedAt: snapshot.fetchedAt,
    vouchers,
    totals: { count: vouchers.length, amount: sum(vouchers), parties: new Set(vouchers.map((v) => v.party)).size },
  };
}

/** Payments made to suppliers (Payment vouchers of the last 12 months), with the bills each one settled. */
export const buildPayments = (snapshot) => voucherList(snapshot, isPayment);

/**
 * Debit notes raised to suppliers (last 12 months). The part adjusted against bills ("Agst Ref") is
 * settled; what is left is the balance, and a note with none left is closed.
 */
export function buildDebitNotes(snapshot) {
  const notes = snapshot.vouchers
    .filter(isDebitNote)
    .map((v) => {
      const against = (v.allocations ?? []).filter((a) => /agst/i.test(a.type));
      const balance = Math.max(0, round2(v.amount - against.reduce((s, a) => s + a.amount, 0)));
      return {
        number: v.number,
        date: v.date,
        party: v.party,
        amount: v.amount,
        balance,
        status: balance > 0.005 ? 'open' : 'closed',
        reference: v.reference ?? '',
        against: against.map((a) => a.ref),
      };
    })
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || String(b.number).localeCompare(String(a.number), undefined, { numeric: true }));
  return {
    company: snapshot.company,
    fetchedAt: snapshot.fetchedAt,
    notes,
    totals: { count: notes.length, amount: sum(notes), open: notes.filter((n) => n.status === 'open').length, balance: sum(notes, (n) => n.balance) },
  };
}

export function buildLedgers(snapshot) {
  const owed = new Map();
  for (const bill of snapshot.receivables) owed.set(bill.party, round2((owed.get(bill.party) ?? 0) + bill.amount));
  const parties = new Set([...owed.keys(), ...(snapshot.ledgers ?? []).filter(isDebtor).map((l) => l.name)]);

  const ledgers = [...parties]
    .map((party) => {
      const profile = customerProfile(party);
      const main = profile.contacts.find((c) => c.primary) ?? profile.contacts[0];
      const email = profile.contacts.find((c) => c.email)?.email ?? null;
      const phone = main?.phone ?? profile.contacts.find((c) => c.phone)?.phone ?? null;
      return {
        party,
        email,
        phone: phone ? `91${phone}` : null,
        receivables: owed.get(party) ?? 0,
        manager: profile.manager,
      };
    })
    .sort((a, b) => b.receivables - a.receivables || a.party.localeCompare(b.party));

  return { company: snapshot.company, fetchedAt: snapshot.fetchedAt, ledgers };
}

// ---------------------------------------------------------------- Reports

/** A customer with no sales invoice in this many days counts as inactive. */
const INACTIVE_AFTER_DAYS = 90;

/** Headline numbers for the Reports hub: "this month" panel and the stat on each report card. */
export function buildReports(snapshot) {
  const today = isoToday();
  const monthStart = `${today.slice(0, 7)}-01`;
  const cutoff = addDaysIso(today, -INACTIVE_AFTER_DAYS);

  const sales = snapshot.vouchers.filter(isSales);
  const grossSales = sum(sales.filter((v) => v.date && v.date >= monthStart));

  const receivables = sum(snapshot.receivables);
  const weightedAge = receivables ? snapshot.receivables.reduce((s, b) => s + b.amount * (b.ageDays ?? 0), 0) / receivables : 0;

  const lastSale = new Map();
  for (const v of sales) {
    if (v.date && (!lastSale.has(v.party) || v.date > lastSale.get(v.party))) lastSale.set(v.party, v.date);
  }
  const { ledgers } = buildLedgers(snapshot);

  return {
    company: snapshot.company,
    fetchedAt: snapshot.fetchedAt,
    thisMonth: { grossSales, receivables, avgCollectionDays: Math.round(weightedAge) },
    stats: {
      managers: new Set(ledgers.map((l) => l.manager).filter(Boolean)).size,
      totalSales: grossSales,
      customers: ledgers.length,
      inactiveCustomers: ledgers.filter((l) => !(lastSale.get(l.party) >= cutoff)).length,
      items: snapshot.stock ? snapshot.stock.length : null,
    },
  };
}
