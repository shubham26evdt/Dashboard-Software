// Screens that mix several kinds of figures, cut down to what a restricted user may see. Whatever is not allowed
// is left out of the answer altogether, not just hidden on screen. (Other people's customers are already gone:
// see scopeSnapshot in auth/access.js.)

import { getSettings } from '../store/db.js';
import { buildDashboard } from './metrics.js';

const pick = (object, keep) => Object.fromEntries(Object.entries(object).filter(([k]) => keep(k)));

export function dashboardFor(snapshot, access) {
  if (access.full) return buildDashboard(snapshot);
  const can = access.can;
  // Month-on-month figures compare with whole-company totals, so they are left out for someone who sees only part.
  const data = buildDashboard(snapshot, new Date(), { visible: access.allows, history: access.allDebtors });
  // Figures and sentences that put receivables, payables and cash together.
  const overview = access.allDebtors && can('cash.receivables') && can('cash.payables') && can('cash.bank');

  const kpiKey = { receivables: 'cash.receivables', payables: 'cash.payables', cash: 'cash.bank', dueToday: 'view.invoices' };
  const priorityKeys = {
    invoicesDue: ['view.invoices', 'crm.collection'],
    followUps: ['crm.task', 'crm.collection'],
    badDebtors: ['metric.baddebtors', 'crm.collection'],
    tasksToday: ['view.invoices', 'crm.collection'],
    upcomingPayments: ['view.bills'],
    reminders: ['crm.collection'],
  };

  const { intelligence, receivables, payables, analytics, monthly } = data.insights;
  const cards = {
    ...(can('cash.receivables') && { receivables: intelligence.receivables }),
    ...(can('cash.payables') && { payables: intelligence.payables }),
    ...(can('cash.inventory') && { inventory: intelligence.inventory }),
    ...(can('cash.bank') && { cash: intelligence.cash }),
    ...(overview && { net: intelligence.net }),
  };

  const monthKeys = {
    receivables: can('cash.receivables') || can('cash.debtors'),
    payables: can('cash.payables'),
    sales: can('report.trend'),
    collections: can('report.trend'),
    purchases: can('report.payments'),
    payments: can('report.payments'),
    collectionDays: can('debtor.days'),
  };

  let owed = null;
  if (can('cash.debtors')) {
    owed = { ...receivables, trend: can('report.trend') };
    if (!can('metric.ageing')) delete owed.ageing;
    if (!can('debtor.days')) delete owed.collectionDays;
    if (!can('debtor.sales')) delete owed.salesThisMonth;
    if (!can('debtor.collection')) delete owed.collectionsThisMonth;
    if (!can('report.top-customers')) delete owed.topCustomers;
    if (!overview) delete owed.insight;
  }

  return {
    company: data.company,
    fetchedAt: data.fetchedAt,
    netWorking: overview ? data.netWorking : null,
    kpis: data.kpis.filter((k) => can(kpiKey[k.key])),
    highlights: overview ? data.highlights : [],
    alerts: overview ? data.alerts : [],
    priorities: data.priorities.filter((p) => (priorityKeys[p.key] ?? []).every(can)),
    insights: {
      intelligence: Object.keys(cards).length ? cards : null,
      receivables: owed,
      payables: can('cash.payables') ? { ...payables, trend: can('report.payments') } : null,
      analytics: overview ? analytics : null,
      monthly: monthly.map((m) => pick(m, (k) => monthKeys[k] ?? true)),
      asOf: data.insights.asOf,
    },
  };
}

export function collectionsFor(data, access) {
  if (access.full) return data;
  const summary = { ...data.summary };
  if (!access.can('cash.advance')) {
    delete summary.advancePaid;
    delete summary.vendorAdvances;
  }
  return { ...data, summary, settings: { autoReminders: getSettings().autoReminders } };
}

export function purchasesFor(data, access) {
  if (access.full || (access.allDebtors && access.can('cash.receivables'))) return data;
  return { ...data, position: null, setOff: [], months: data.months.map((m) => pick(m, (k) => k !== 'receivables')) };
}

export function reportsFor(data, access) {
  if (access.full) return data;
  const can = access.can;
  const { thisMonth, stats } = data;
  const statKeys = {
    managers: can('report.sales-manager'),
    totalSales: can('report.debtor-summary') && can('debtor.sales'),
    customers: can('report.top-customers'),
    inactiveCustomers: can('report.inactive-customer'),
    items: can('report.top-item'),
  };
  return {
    ...data,
    thisMonth: {
      grossSales: can('debtor.sales') ? thisMonth.grossSales : null,
      receivables: can('cash.receivables') ? thisMonth.receivables : null,
      avgCollectionDays: can('debtor.days') ? thisMonth.avgCollectionDays : null,
    },
    stats: pick(stats, (k) => statKeys[k]),
  };
}

export function stockFor(data, access) {
  if (access.full || access.can('stock.cost')) return data;
  return { ...data, items: data.items.map(({ value, avgCostPrice, ...item }) => item) };
}
