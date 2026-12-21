// Turns a Tally snapshot into everything the dashboard shows.

import { config } from '../config.js';
import { pendingFollowUps, remindersThisMonth, snapshotDaysAgo } from '../store/db.js';
import { totalsOf } from './sync.js';
import { buildInsights } from './insights.js';

const round2 = (n) => Math.round(n * 100) / 100;
const sumBy = (list, fn = (x) => x.amount) => list.reduce((s, x) => s + fn(x), 0);
const pct = (part, whole) => (whole ? (part / whole) * 100 : 0);
const change = (now, before) => (before ? ((now - before) / Math.abs(before)) * 100 : 0);
const arrowPct = (n) => `${n < 0 ? '▼' : '▲'} ${Math.abs(n).toFixed(2)}%`;

export function formatINR(n) {
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 1e7) return `${sign}₹${(abs / 1e7).toFixed(2)} Cr`;
  if (abs >= 1e5) return `${sign}₹${(abs / 1e5).toFixed(2)} L`;
  return `${sign}₹${Math.round(abs).toLocaleString('en-IN')}`;
}

/** `visible(party)` limits the follow-up and reminder counts; `history: false` leaves out month-on-month changes. */
export function buildDashboard(snapshot, now = new Date(), { visible = () => true, history = true } = {}) {
  const { overdueAlertDays, badDebtDays, upcomingWindowDays, slowCollectionDays, cashHealthyRatio } = config.rules;
  const { receivables: rec, payables: pay, vouchers } = snapshot;
  const totals = totalsOf(snapshot);
  const { receivables: recTotal, payables: payTotal, cashAndBank: cash, net } = totals;

  // Receivables
  const recOverdue = rec.filter((b) => b.overdueDays > 0);
  const recOverdueAmount = sumBy(recOverdue);
  const recBeyondAlert = rec.filter((b) => b.overdueDays > overdueAlertDays);
  const recBeyondAmount = sumBy(recBeyondAlert);
  const overduePct = pct(recOverdueAmount, recTotal);
  const dueToday = rec.filter((b) => b.overdueDays === 0);
  const dueSoon = rec.filter((b) => b.overdueDays <= 0 && b.overdueDays >= -upcomingWindowDays);
  const badDebtors = new Set(rec.filter((b) => b.overdueDays > badDebtDays).map((b) => b.party));
  const weightedAge = recTotal ? sumBy(rec, (b) => b.amount * b.ageDays) / recTotal : 0;

  // Payables
  const payOverduePct = pct(sumBy(pay.filter((b) => b.overdueDays > 0)), payTotal);
  const paymentsSoon = pay.filter((b) => b.overdueDays <= 0 && b.overdueDays >= -upcomingWindowDays);

  // This month's activity (the voucher history covers the last 12 months)
  const monthStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
  const thisMonth = vouchers.filter((v) => v.date && v.date >= monthStart);
  const sales = sumBy(thisMonth.filter((v) => /sales|invoice/i.test(v.type)));
  const collections = sumBy(thisMonth.filter((v) => /receipt/i.test(v.type)));

  // Month over month, against the daily snapshot from ~30 days ago
  const prev = history ? snapshotDaysAgo(30, now) : null;
  const recMoM = prev ? change(recTotal, prev.receivables) : 0;
  const payMoM = prev ? change(payTotal, prev.payables) : 0;
  const netMoM = prev ? change(net, prev.net) : 0;

  const cashHealthy = cash >= payTotal * cashHealthyRatio;
  const followUps = pendingFollowUps().filter((f) => visible(f.party)).length;
  const reminders = remindersThisMonth(now).filter((r) => visible(r.party)).length;

  // ------------------------------------------------------------ highlights
  const highlights = [];
  if (Math.abs(recMoM) < 2) {
    highlights.push({ tone: 'green', text: 'Receivables are stable this month.' });
  } else {
    highlights.push({
      tone: recMoM > 0 ? 'amber' : 'green',
      text: `Receivables are ${recMoM > 0 ? 'up' : 'down'} ${Math.abs(recMoM).toFixed(2)}% this month.`,
    });
  }
  if (recTotal >= payTotal * 1.5) {
    highlights.push({ tone: 'blue', text: 'Cashflow is healthy; receivables comfortably cover payables.' });
  } else if (recTotal >= payTotal) {
    highlights.push({ tone: 'blue', text: 'Receivables cover payables, but only with a thin margin.' });
  } else {
    highlights.push({ tone: 'red', text: 'Payables exceed receivables; plan collections before paying out.' });
  }
  if (!sales && !collections) {
    highlights.push({ tone: 'green', text: 'Sales and collections are zero this month.' });
  } else if (sales && collections) {
    highlights.push({ tone: 'green', text: `Sales of ${formatINR(sales)} and collections of ${formatINR(collections)} so far this month.` });
  } else if (collections) {
    highlights.push({ tone: 'green', text: `Collections of ${formatINR(collections)} so far this month; no sales booked yet.` });
  } else {
    highlights.push({ tone: 'green', text: `Sales of ${formatINR(sales)} so far this month; no collections yet.` });
  }

  // ---------------------------------------------------------------- alerts
  const alerts = [];
  if (rec.length && recOverdue.length === rec.length) {
    alerts.push(
      recBeyondAlert.length === rec.length
        ? `All receivables are overdue, entirely beyond ${overdueAlertDays} days.`
        : `All receivables are overdue; ${pct(recBeyondAmount, recTotal).toFixed(0)}% is beyond ${overdueAlertDays} days.`,
    );
  } else if (overduePct >= 50) {
    alerts.push(`${overduePct.toFixed(0)}% of receivables are overdue.`);
  }
  if (payOverduePct >= 90) alerts.push('Almost all payables are currently overdue.');
  else if (payOverduePct >= 50) alerts.push(`${payOverduePct.toFixed(0)}% of payables are currently overdue.`);
  if (weightedAge > slowCollectionDays) {
    alerts.push(`Average collection days are very high at ${Math.round(weightedAge)} days.`);
  }
  if (!cashHealthy) alerts.push(`Cash & bank covers less than ${Math.round(cashHealthyRatio * 100)}% of payables.`);

  // ------------------------------------------------------------- response
  const positive = net >= 0;
  return {
    company: snapshot.company,
    fetchedAt: snapshot.fetchedAt,
    netWorking: {
      amount: net,
      momPct: round2(netMoM),
      overduePct: round2(overduePct),
      receivables: recTotal,
      payables: payTotal,
      cashAndBank: cash,
      headline: positive ? 'Money owed to you outweighs what you owe' : 'What you owe outweighs money owed to you',
      comparison: positive ? 'receivables over payables' : 'payables over receivables',
    },
    kpis: [
      { key: 'receivables', label: 'Receivables', value: recTotal, format: 'inr', icon: 'download', tone: 'green', badge: { text: arrowPct(recMoM), tone: 'green' } },
      { key: 'payables', label: 'Payables', value: payTotal, format: 'inr', icon: 'credit-card', tone: 'blue', badge: { text: arrowPct(payMoM), tone: 'blue' } },
      {
        key: 'cash',
        label: 'Cash & bank',
        value: cash,
        format: 'inr',
        icon: 'landmark',
        tone: 'green',
        badge: cashHealthy ? { text: '▲ Healthy', tone: 'green' } : { text: 'Low', tone: 'red' },
      },
      {
        key: 'dueToday',
        label: 'Invoices due today',
        value: dueToday.length,
        format: 'count',
        icon: 'file-text',
        tone: 'red',
        badge: recOverdue.length ? { text: 'Attention', tone: 'red' } : { text: 'On track', tone: 'green' },
      },
    ],
    highlights,
    alerts,
    priorities: [
      { key: 'invoicesDue', title: 'Invoices Due', value: dueSoon.length, unit: 'invoices', action: 'Review', href: '#/collection', dot: 'green' },
      { key: 'followUps', title: 'Follow-ups Pending', value: followUps, unit: 'tasks', action: 'Start calls', href: '#/collection?tab=actions', dot: 'blue' },
      { key: 'badDebtors', title: 'Bad Debtors', value: badDebtors.size, unit: 'accounts', action: 'View', href: '#/collection?filter=bad', dot: 'green' },
      { key: 'tasksToday', title: 'Tasks Due Today', value: recOverdue.length, unit: 'invoices overdue', action: 'View', href: '#/collection?filter=overdue', dot: 'blue', valueTone: 'blue' },
      { key: 'upcomingPayments', title: 'Upcoming Payments', value: paymentsSoon.length, unit: 'bills', action: 'Schedule', href: '#/purchases/bills', dot: 'green' },
      { key: 'reminders', title: 'Reminders Sent', value: reminders, unit: 'this month', action: 'View log', href: '#/communication', dot: 'green' },
    ],
    insights: buildInsights(snapshot, now, { recMoM, payMoM, cashHealthy, badDebtors: badDebtors.size, followUps }),
    stats: {
      weightedBillAgeDays: round2(weightedAge),
      receivablesOverduePct: round2(overduePct),
      payablesOverduePct: round2(payOverduePct),
      salesThisMonth: sales,
      collectionsThisMonth: collections,
    },
  };
}
