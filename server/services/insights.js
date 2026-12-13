// The dashboard's lower sections: cashflow intelligence, the receivables and
// payables command centers, cashflow analytics and the inventory snapshot.
//
// Month-end balances are reconstructed from today's open bills and the voucher
// history: receivables at a past month end = today's receivables − sales booked
// since + receipts received since (payables likewise with purchases/payments).

import { totalsOf } from './sync.js';

const DAY_MS = 86_400_000;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const round2 = (n) => Math.round(n * 100) / 100;
const sumBy = (list, fn = (x) => x.amount) => round2(list.reduce((s, x) => s + fn(x), 0));
const pct = (part, whole) => (whole ? round2((part / whole) * 100) : 0);
const change = (now, before) => (before ? round2(((now - before) / Math.abs(before)) * 100) : 0);
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const daysBetween = (fromIso, toIso) => Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / DAY_MS);

const isSales = (v) => /sales|invoice/i.test(v.type) && !/order|note|return/i.test(v.type);
const isReceipt = (v) => /receipt/i.test(v.type) && !/note/i.test(v.type);
const isPurchase = (v) => /purchase/i.test(v.type) && !/order|note|return/i.test(v.type);
const isPayment = (v) => /payment/i.test(v.type);

function formatCr(n) {
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 1e7) return `${sign}₹${(abs / 1e7).toFixed(2)} Cr`;
  if (abs >= 1e5) return `${sign}₹${(abs / 1e5).toFixed(2)} L`;
  return `${sign}₹${Math.round(abs).toLocaleString('en-IN')}`;
}

/** The last `count` calendar months, oldest first, each with its (capped) month-end date. */
function lastMonths(now, count) {
  const today = iso(now);
  return Array.from({ length: count }, (_, i) => {
    const k = count - 1 - i;
    const start = new Date(now.getFullYear(), now.getMonth() - k, 1);
    const end = new Date(now.getFullYear(), now.getMonth() - k + 1, 0);
    const endIso = iso(end) > today ? today : iso(end);
    return { key: `${start.getFullYear()}-${pad(start.getMonth() + 1)}`, label: MON[start.getMonth()], year: start.getFullYear(), start: iso(start), end: endIso };
  });
}

/**
 * Receivables and payables at the end of each of the last `count` months (the current month is today's
 * balance), oldest first: [{ key, label, year, receivables, payables }].
 */
export function monthEndBalances(snapshot, now, count = 12) {
  const { vouchers } = snapshot;
  const recTotal = sumBy(snapshot.receivables);
  const payTotal = sumBy(snapshot.payables);
  const today = iso(now);
  const after = (filter, date) => sumBy(vouchers.filter((v) => v.date && v.date > date && filter(v)));
  const arAt = (date) => round2(recTotal - after(isSales, date) + after(isReceipt, date));
  const apAt = (date) => round2(payTotal - after(isPurchase, date) + after(isPayment, date));
  return lastMonths(now, count).map((m) => ({
    key: m.key,
    label: m.label,
    year: m.year,
    receivables: m.end === today ? recTotal : Math.max(0, arAt(m.end)),
    payables: m.end === today ? payTotal : Math.max(0, apAt(m.end)),
  }));
}

/** Open payable bills split by when they fall due: { overdue, week, month, later } (lists of bills). */
export function payablesBuckets(bills, now) {
  const monthEnd = iso(new Date(now.getFullYear(), now.getMonth() + 1, 0));
  const dueInDays = (b) => -b.overdueDays; // days until due (negative once overdue)
  const overdue = bills.filter((b) => b.overdueDays > 0);
  const week = bills.filter((b) => b.overdueDays <= 0 && dueInDays(b) <= 7);
  const month = bills.filter((b) => dueInDays(b) > 7 && b.dueDate && b.dueDate <= monthEnd);
  const later = bills.filter((b) => b.overdueDays <= 0 && !week.includes(b) && !month.includes(b));
  return { overdue, week, month, later };
}

export function buildInsights(snapshot, now, ctx) {
  const { receivables: rec, payables: pay, vouchers } = snapshot;
  const totals = totalsOf(snapshot);
  const { receivables: recTotal, payables: payTotal, cashAndBank: cash, net } = totals;
  const today = iso(now);
  const months = lastMonths(now, 12);
  const monthStart = months[11].start;
  const balances = monthEndBalances(snapshot, now, 12);

  // ------------------------------------------------- month-end balances
  const after = (filter, date) => sumBy(vouchers.filter((v) => v.date && v.date > date && filter(v)));
  const arAt = (date) => round2(recTotal - after(isSales, date) + after(isReceipt, date));
  const apAt = (date) => round2(payTotal - after(isPurchase, date) + after(isPayment, date));
  const inMonth = (filter, m) => sumBy(vouchers.filter((v) => v.date && v.date >= m.start && v.date <= m.end && filter(v)));

  const monthly = months.map((m, i) => {
    const open = rec.filter((b) => b.date && b.date <= m.end);
    const openAmount = sumBy(open);
    return {
      key: m.key,
      label: m.label,
      year: m.year,
      receivables: balances[i].receivables,
      payables: balances[i].payables,
      sales: inMonth(isSales, m),
      collections: inMonth(isReceipt, m),
      purchases: inMonth(isPurchase, m),
      payments: inMonth(isPayment, m),
      // Amount-weighted age of the bills that were already raised by that month end.
      collectionDays: openAmount ? Math.round(sumBy(open, (b) => b.amount * daysBetween(b.date, m.end)) / openAmount) : 0,
    };
  });

  // ---------------------------------------------------------- receivables
  const overdueBills = rec.filter((b) => b.overdueDays > 0);
  const recOverdue = sumBy(overdueBills);
  const weightedAge = recTotal ? Math.round(sumBy(rec, (b) => b.amount * b.ageDays) / recTotal) : 0;
  const oldest = [...overdueBills].sort((a, b) => b.overdueDays - a.overdueDays)[0] ?? null;
  const beyond45 = sumBy(overdueBills.filter((b) => b.overdueDays > 45));

  const buckets = (edges) =>
    edges.map(([label, lo, hi]) => {
      const amount = sumBy(overdueBills.filter((b) => b.overdueDays >= lo && b.overdueDays <= hi));
      return { label, amount, pct: pct(amount, recOverdue) };
    });
  const ageing = {
    15: buckets([['1–15 Days', 1, 15], ['16–30 Days', 16, 30], ['31–45 Days', 31, 45], ['>45 Days', 46, Infinity]]),
    30: buckets([['1–30 Days', 1, 30], ['31–60 Days', 31, 60], ['61–90 Days', 61, 90], ['>90 Days', 91, Infinity]]),
  };

  // Top customers by sales this month (ties broken by what they owe).
  const owed = new Map();
  for (const b of rec) owed.set(b.party, (owed.get(b.party) ?? 0) + b.amount);
  const salesThisMonth = new Map();
  for (const v of vouchers.filter((x) => x.date && x.date >= monthStart && isSales(x))) {
    salesThisMonth.set(v.party, (salesThisMonth.get(v.party) ?? 0) + v.amount);
  }
  const topCustomers = [...new Set([...salesThisMonth.keys(), ...owed.keys()])]
    .map((party) => ({ party, amount: round2(salesThisMonth.get(party) ?? 0), owed: round2(owed.get(party) ?? 0) }))
    .sort((a, b) => b.amount - a.amount || b.owed - a.owed)
    .slice(0, 5)
    .map(({ party, amount }) => ({ party, amount }));

  // ------------------------------------------------------------- payables
  const { overdue: payOverdueBills, week: dueWeek, month: dueMonth, later } = payablesBuckets(pay, now);
  const payOverdue = sumBy(payOverdueBills);
  const vendorTotals = new Map();
  for (const b of pay) vendorTotals.set(b.party, (vendorTotals.get(b.party) ?? 0) + b.amount);
  const top5Vendors = [...vendorTotals.values()].sort((a, b) => b - a).slice(0, 5).reduce((s, x) => s + x, 0);
  const cashThisWeek = sumBy(dueWeek);

  // ---------------------------------------------------- cashflow analytics
  const last6 = monthly.slice(-6);
  const prevMonth = monthly[10];
  const arChange = change(recTotal, prevMonth.receivables);
  const apChange = change(payTotal, prevMonth.payables);
  const largest = Math.abs(apChange) > Math.abs(arChange) ? { label: 'Payables', pct: apChange } : { label: 'Receivables', pct: arChange };
  const yearAgo = new Date(now.getFullYear() - 1, now.getMonth() + 1, 0);
  const yearAgoIso = iso(yearAgo);
  const yearAgoLabel = `${MON[yearAgo.getMonth()]} ${yearAgo.getFullYear()}`;
  const arYearAgo = Math.max(0, arAt(yearAgoIso));
  const apYearAgo = Math.max(0, apAt(yearAgoIso));

  // -------------------------------------------------------------- stock
  const stock = snapshot.stock;
  const inventory = stock
    ? (() => {
        const value = sumBy(stock, (s) => s.value);
        return { value, negative: stock.filter((s) => s.qty < 0).length };
      })()
    : null;

  // ---------------------------------------------------- written insights
  const recOverduePct = pct(recOverdue, recTotal);
  const payOverduePct = pct(payOverdue, payTotal);
  const beyondShare = pct(beyond45, recTotal);
  const severe = recOverduePct >= 80;

  const collectionInsight = [
    rec.length && overdueBills.length === rec.length
      ? beyondShare >= 99.99
        ? 'All receivables are overdue, entirely beyond 45 days.'
        : `All receivables are overdue; ${beyondShare.toFixed(0)}% is beyond 45 days.`
      : `${recOverduePct.toFixed(0)}% of receivables are overdue and ${beyondShare.toFixed(0)}% is beyond 45 days.`,
    severe ? 'This indicates severe collection issues.' : recOverduePct >= 50 ? 'Collections need attention.' : 'Collections are broadly on track.',
    `With ${ctx.badDebtors} bad debtor${ctx.badDebtors === 1 ? '' : 's'} and ${ctx.followUps} open follow-up${ctx.followUps === 1 ? '' : 's'}, ${
      severe ? 'immediate and aggressive collection action is crucial today.' : 'keep the follow-ups moving this week.'
    }`,
  ].join(' ');

  const salesMonths = monthly.filter((m) => m.sales > 0).length;
  const collectionMonths = monthly.filter((m) => m.collections > 0).length;
  const thisMonthRow = monthly[11];
  const analyticsInsight = [
    `Net cash position is ${net >= 0 ? 'positive' : 'negative'}${
      recOverduePct >= 99.99 && payOverduePct >= 99.9
        ? ', but all receivables and payables are overdue.'
        : `; ${recOverduePct.toFixed(0)}% of receivables and ${payOverduePct.toFixed(0)}% of payables are overdue.`
    }`,
    `${salesMonths <= 6 ? 'Sales are sporadic' : 'Sales are steady'}, and ${
      collectionMonths === 0
        ? 'collections are consistently zero'
        : thisMonthRow.collections
          ? 'collections are coming in this month'
          : 'nothing has been collected yet this month'
    }.`,
    beyondShare >= 50
      ? `The main risk is the severe ageing of ${beyondShare >= 99.99 ? 'all' : `${beyondShare.toFixed(0)}% of`} receivables beyond 45 days.`
      : !ctx.cashHealthy
        ? 'The main risk is thin cash cover for upcoming payables.'
        : 'No single risk dominates right now.',
  ].join(' ');

  return {
    intelligence: {
      receivables: { value: recTotal, momPct: round2(ctx.recMoM) },
      payables: { value: payTotal, momPct: round2(ctx.payMoM) },
      inventory: inventory ? { value: inventory.value, review: inventory.negative > 0 || inventory.value < 0 } : null,
      cash: { value: cash, healthy: ctx.cashHealthy },
      net: { value: net, label: formatCr(net) },
    },
    receivables: {
      total: recTotal,
      overduePct: recOverduePct,
      notOverdue: round2(recTotal - recOverdue),
      overdue: recOverdue,
      collectionDays: weightedAge,
      oldest: oldest ? { days: oldest.overdueDays, party: oldest.party } : null,
      ageing,
      beyond45Pct: pct(beyond45, recOverdue),
      topCustomers,
      salesThisMonth: thisMonthRow.sales,
      collectionsThisMonth: thisMonthRow.collections,
      insight: collectionInsight,
    },
    payables: {
      total: payTotal,
      overduePct: payOverduePct,
      overdueBills: payOverdueBills.length,
      cashThisWeek,
      vendorConcentrationPct: payTotal ? pct(top5Vendors, payTotal) : null,
      vendors: vendorTotals.size,
      timeline: [
        { key: 'overdue', label: 'Overdue', amount: payOverdue, count: payOverdueBills.length },
        { key: 'week', label: 'Due this week', amount: sumBy(dueWeek), count: dueWeek.length },
        { key: 'month', label: 'Due this month', amount: sumBy(dueMonth), count: dueMonth.length },
        { key: 'later', label: 'Not overdue', amount: sumBy(later), count: later.length },
      ],
    },
    analytics: {
      receivablesNow: recTotal,
      payablesNow: payTotal,
      net,
      netLabel: formatCr(net),
      positiveMonths: last6.filter((m) => m.receivables - m.payables > 0).length,
      largestChange: largest,
      yoy: {
        label: yearAgoLabel,
        receivables: { now: recTotal, before: arYearAgo, pct: change(recTotal, arYearAgo) },
        payables: { now: payTotal, before: apYearAgo, pct: change(payTotal, apYearAgo) },
      },
      insight: analyticsInsight,
    },
    inventory,
    monthly,
    asOf: today,
  };
}
