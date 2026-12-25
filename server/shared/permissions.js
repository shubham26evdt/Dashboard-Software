// What a user of the dashboard may be allowed to do, and what each access type starts with. The server enforces it
// (auth/access.js) and the screens use the same list to show what is allowed and hide what is not.
//
// Who is who:
//   super admin  whoever supplies the dashboard. Everything, including the number of user slots.
//   admin        the business that uses it. Everything, and it creates its own users.
//   user         someone the admin added, with one of the access types below.

export const ACCESS_TYPES = [
  { id: 'admin', label: 'Admin Rights' },
  { id: 'accountant', label: 'Accountant Access' },
  { id: 'purchase', label: 'Purchase Manager' },
  { id: 'sales', label: 'Sales Manager' },
  { id: 'warehouse', label: 'Warehouse Access' },
];

/** The access types whose permissions can be changed (Admin Rights always has everything). */
export const EDITABLE_TYPES = ['accountant', 'purchase', 'sales', 'warehouse'];

export const accessLabel = (id) => ACCESS_TYPES.find((t) => t.id === id)?.label ?? '';

/** The switches above each access type. The first three set every row of their area at once. */
export const SWITCHES = [
  { id: 'sales', label: 'Sales Access' },
  { id: 'inventory', label: 'Inventory Access' },
  { id: 'purchase', label: 'Purchase Access' },
  { id: 'allDebtors', label: 'All Debtor Access' },
];

export const DEFAULT_SWITCHES = {
  accountant: { sales: true, inventory: true, purchase: true, allDebtors: true },
  purchase: { sales: false, inventory: true, purchase: true, allDebtors: false },
  sales: { sales: true, inventory: false, purchase: false, allDebtors: true },
  warehouse: { sales: false, inventory: true, purchase: false, allDebtors: false },
};

// [category, key, label, area, who has it to start with: a = accountant, p = purchase, s = sales, w = warehouse]
const ROWS = [
  ['Bill Management', 'bills.add', 'Add Bills', 'purchase', 'a'],
  ['Cashflow', 'cash.inventory', 'Current Inventory', 'inventory', 'apw'],
  ['Cashflow', 'cash.bank', 'Cash & Bank Balance', null, 'ap'],
  ['Cashflow', 'cash.receivables', 'Receivables', 'sales', 'a'],
  ['Cashflow', 'cash.payables', 'Payables', 'purchase', 'ap'],
  ['Cashflow', 'cash.advance', 'Advance Paid', 'purchase', 'ap'],
  ['Cashflow', 'cash.debtors', 'Outstanding Debtors', 'sales', 'a'],
  ['Cashflow', 'cash.managers', 'Filter Manager Groups', 'sales', ''],
  ['Collection Metrics', 'metric.baddebtors', 'Bad Debtors', 'sales', 'aps'],
  ['Collection Metrics', 'metric.ageing', 'Ageing Summary', 'sales', 'as'],
  ['Collection Metrics', 'metric.contacts', 'Contact Details remaining', 'sales', 'as'],
  ['Create Entry', 'create.invoice', 'Create Invoice', 'sales', 'as'],
  ['Create Entry', 'create.receipts', 'Create Receipt', 'sales', 'as'],
  ['Create Entry', 'create.sales-order', 'Create Sales Order', 'sales', 'aps'],
  ['Create Entry', 'create.ledger', 'Create Ledger', null, 'ap'],
  ['Create Entry', 'create.credit-note', 'Create Credit Note', 'sales', 'as'],
  ['Create Entry', 'create.delivery-note', 'Create Delivery Note', 'sales', 'as'],
  ['Create Entry', 'create.purchase-order', 'Create Purchase Order', 'purchase', 'ap'],
  ['Create Entry', 'create.debit-note', 'Create Debit Note', 'purchase', 'ap'],
  ['Create Entry', 'create.receipt-note', 'Create Receipt Note', 'purchase', 'ap'],
  ['Create Entry', 'create.stock-item', 'Create Stock Item', 'inventory', 'ap'],
  ['Create Entry', 'create.stock-journal', 'Create Stock Journal', 'inventory', 'a'],
  ['Create Entry', 'create.contra', 'Create Contra Entry', null, 'a'],
  ['Create Entry', 'create.journals', 'Create Journal', null, 'a'],
  ['Create Entry', 'create.bank-statements', 'Banking To Tally (bank statements)', null, 'a'],
  ['CRM', 'crm.task', 'Add New Task', 'sales', 'as'],
  ['CRM', 'crm.collection', 'Collection CRM', 'sales', 'as'],
  ['CRM', 'crm.manage', 'Manage CRM', 'sales', ''],
  ['Dashboard', 'view.customers', 'Customers', null, 'aps'],
  ['Dashboard', 'view.invoices', 'Invoices', 'sales', 'as'],
  ['Dashboard', 'view.receipts', 'Receipts', 'sales', 'as'],
  ['Dashboard', 'view.payments', 'Payments', 'purchase', 'ap'],
  ['Dashboard', 'view.debit-notes', 'Dr Note', 'purchase', 'ap'],
  ['Dashboard', 'view.bills', 'Bills', 'purchase', 'ap'],
  ['Debtor Summary', 'debtor.days', 'Average Collection Period', 'sales', 'a'],
  ['Debtor Summary', 'debtor.sales', 'Total Sale', 'sales', 'as'],
  ['Debtor Summary', 'debtor.collection', 'Total Collection', 'sales', 'as'],
  ['Outbox', 'outbox.send', 'Outbox', null, 'aps'],
  ['Payables', 'view.payables', 'Payables - Screen', 'purchase', 'ap'],
  ['Reports', 'report.trend', 'Collection Trend', 'sales', 'as'],
  ['Reports', 'report.payments', 'Payments Trend', 'purchase', 'ap'],
  ['Reports', 'report.sales-manager', 'Sales Manager Report', 'sales', ''],
  ['Reports', 'report.debtor-summary', 'Debtor Summary', 'sales', 'as'],
  ['Reports', 'report.top-customers', 'Top Customers', 'sales', 'as'],
  ['Reports', 'report.inactive-customer', 'Inactive Customer', 'sales', 'as'],
  ['Reports', 'report.top-item', 'Top Item', 'inventory', 'apw'],
  ['Reports', 'report.inactive-item', 'Inactive Item', 'inventory', 'apw'],
  ['Reports', 'report.profit-loss', 'PnL Statement', null, ''],
  ['Reports', 'report.balance-sheet', 'Balance Sheet', null, ''],
  ['Settings', 'settings.autoshare', 'Autosharing (automatic reminders)', null, ''],
  ['Settings', 'settings.organization', 'Organization (invoice details)', null, ''],
  ['Stock Items', 'stock.items', 'Items Screen', 'inventory', 'apw'],
  ['Stock Items', 'stock.cost', 'Items Avg Cost Price', 'inventory', 'ap'],
  ['Syncing', 'sync.manual', 'Manual Syncing', null, ''],
];

export const FEATURES = ROWS.map(([category, key, label, area, who]) => ({ category, key, label, area, who }));
export const FEATURE_KEYS = new Set(FEATURES.map((f) => f.key));

/** What an access type starts with: { switches, can: { key: true|false } }. */
export function defaultRole(type) {
  const letter = type[0];
  return {
    switches: { ...DEFAULT_SWITCHES[type] },
    can: Object.fromEntries(FEATURES.map((f) => [f.key, f.who.includes(letter)])),
  };
}

/** Entry kind (Create Entries) -> the permission needed to make one. */
export const createKey = (kind) => (kind === 'purchase-bills' ? 'bills.add' : `create.${kind}`);

/** Screens that also list what was entered of a kind, so someone who may see the screen may read that list. */
export const ENTRY_VIEW_KEYS = {
  invoice: ['view.invoices'],
  receipts: ['view.receipts'],
  'stock-item': ['stock.items'],
  'purchase-bills': ['view.bills'],
  'debit-note': ['view.debit-notes'],
};

/** Menu route -> what opens it (any one of them). A route that is not listed is open to every user. */
export const ROUTE_KEYS = {
  collection: ['crm.collection'],
  reports: FEATURES.filter((f) => f.category === 'Reports').map((f) => f.key),
  'sales/invoices': ['view.invoices'],
  'sales/receipts': ['view.receipts'],
  'sales/ledgers': ['view.customers'],
  'cash-bank': ['cash.bank'],
  'entries/invoice': ['create.invoice'],
  'entries/sales-order': ['create.sales-order'],
  'entries/ledger': ['create.ledger'],
  'entries/purchase-bills': ['bills.add'],
  'entries/purchase-order': ['create.purchase-order'],
  'entries/debit-note': ['create.debit-note'],
  'entries/credit-note': ['create.credit-note'],
  'entries/delivery-note': ['create.delivery-note'],
  'entries/receipt-note': ['create.receipt-note'],
  'entries/stock-item': ['create.stock-item'],
  'entries/contra': ['create.contra'],
  'entries/stock-journal': ['create.stock-journal'],
  'entries/receipts': ['create.receipts'],
  'entries/journals': ['create.journals'],
  banking: ['create.bank-statements'],
  'purchases/payables': ['view.payables'],
  'purchases/bills': ['view.bills'],
  'purchases/payments': ['view.payments'],
  'purchases/debit-notes': ['view.debit-notes'],
  stock: ['stock.items'],
};

export function routeKeys(path) {
  if (path.startsWith('reports/')) return [`report.${path.slice('reports/'.length)}`];
  return ROUTE_KEYS[path] ?? null;
}
