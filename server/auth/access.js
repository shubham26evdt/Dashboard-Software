// What the person behind a request may do and see. The admin (and the super admin, and a client account) may do
// everything. A user added by the admin is refused unless a permission of their access type allows the request, so
// a route that is not listed here is closed to them. A user without "All Debtor Access" also only sees the
// customers of the Tally groups they are assigned to.

import { createKey, ENTRY_VIEW_KEYS, FEATURES } from '../shared/permissions.js';
import { assignments, customGroups, roleConfig } from './access-store.js';

const low = (v) => String(v ?? '').trim().toLowerCase();
const isDebtor = (l) => /debtor/i.test(l.primary) || /debtor/i.test(l.parent);

export const FULL = Object.freeze({ full: true, allDebtors: true, can: () => true, any: () => true, allows: () => true });

// The super admin. 'provider' runs the product and sees none of the books; 'support' is the same person while the
// owner allows it: everything can be looked at, nothing can be changed.
const PROVIDER = Object.freeze({ full: false, type: 'provider', allDebtors: true, can: () => false, any: () => false, allows: () => false });
const CHANGES = /^(create\.|settings\.)|^(bills\.add|crm\.task|crm\.manage|outbox\.send|sync\.manual)$/;
const VIEW_KEYS = new Set(FEATURES.filter((f) => !CHANGES.test(f.key)).map((f) => f.key));
const SUPPORT = Object.freeze({
  full: false,
  type: 'support',
  allDebtors: true,
  can: (key) => VIEW_KEYS.has(key),
  any: (keys) => keys.some((k) => VIEW_KEYS.has(k)),
  allows: () => true,
});
const PROVIDER_ROUTES = new Set(['GET /health', 'GET /status', 'GET /events', 'GET /whatsapp', 'GET /whatsapp/latest', 'GET /access/me']);

/** The access of a signed-in user (`team` = { userId, type }), given the latest books. */
export function accessFor(team, snapshot) {
  if (team?.type === 'provider') return PROVIDER;
  if (team?.type === 'support') return SUPPORT;
  if (!team || team.type === 'admin') return FULL;
  const role = roleConfig(team.type);
  const can = (key) => role.can[key] === true;
  const any = (keys) => keys.some(can);
  const allDebtors = role.switches.allDebtors === true;
  let allows = () => true;

  if (!allDebtors) {
    const ledgers = snapshot?.ledgers ?? [];
    const debtors = new Set([...ledgers.filter(isDebtor).map((l) => low(l.name)), ...(snapshot?.receivables ?? []).map((b) => low(b.party))]);
    const mine = assignments().filter((a) => a.userIds.includes(team.userId));
    const tallyGroups = new Set(mine.filter((a) => a.kind === 'tally').map((a) => low(a.group)));
    const customIds = new Set(mine.filter((a) => a.kind === 'custom').map((a) => a.group));
    // Owning or belonging to a group of your own also shows its customers.
    for (const g of customGroups()) if (g.ownerId === team.userId || g.members?.includes(team.userId)) customIds.add(g.id);
    const allowed = new Set(customGroups().filter((g) => customIds.has(g.id)).flatMap((g) => g.parties.map(low)));
    for (const l of ledgers) if (isDebtor(l) && (tallyGroups.has(low(l.parent)) || tallyGroups.has(low(l.primary)))) allowed.add(low(l.name));
    // A debtor whose ledger Tally did not send sits in "Sundry Debtors", as the screens show it.
    if (tallyGroups.has('sundry debtors')) {
      const listed = new Set(ledgers.map((l) => low(l.name)));
      for (const b of snapshot?.receivables ?? []) if (!listed.has(low(b.party))) allowed.add(low(b.party));
    }
    // Names that are not customers (suppliers, expense ledgers, a brand-new party) are not restricted by this.
    allows = (party) => !debtors.has(low(party)) || allowed.has(low(party));
  }

  return { full: false, userId: team.userId, type: team.type, allDebtors, can, any, allows };
}

/** What the screens need to know: which features are allowed. */
export const describeAccess = (access) =>
  access.full
    ? { full: true, allDebtors: true, can: [] }
    : { full: false, type: access.type, allDebtors: access.allDebtors, can: FEATURES.filter((f) => access.can(f.key)).map((f) => f.key) };

/** The books with other people's customers taken out. */
export function scopeSnapshot(snapshot, access) {
  if (!snapshot || access.allDebtors) return snapshot;
  return {
    ...snapshot,
    receivables: snapshot.receivables.filter((b) => access.allows(b.party)),
    vouchers: snapshot.vouchers.filter((v) => access.allows(v.party)),
    ledgers: (snapshot.ledgers ?? []).filter((l) => access.allows(l.name)),
  };
}

/** Entries made in the dashboard, without those naming someone else's customer. */
export const scopeEntries = (entries, access) =>
  access.allDebtors ? entries : entries.filter((e) => access.allows(e.party) && access.allows(e.details?.dr) && access.allows(e.details?.cr));

// ----------------------------------------------------------------- rules

const CREATE_KEYS = FEATURES.filter((f) => f.category === 'Create Entry' || f.key === 'bills.add').map((f) => f.key);
const REPORT_KEYS = FEATURES.filter((f) => f.category === 'Reports').map((f) => f.key);
const CONTACT_KEYS = ['view.customers', 'crm.collection', 'view.invoices', 'view.receipts', 'metric.contacts', 'create.invoice', 'create.receipts'];
const REMINDER_KEYS = { reminder: ['crm.collection'], invoice: ['view.invoices', 'create.invoice'], receipt: ['view.receipts', 'create.receipts'], ledger: ['view.customers'] };

/** true = every signed-in user; a list = any one of these permissions. */
const FIXED = {
  'GET /health': true,
  'GET /status': true,
  'GET /events': true,
  'GET /whatsapp': true,
  'GET /whatsapp/latest': true,
  'GET /access/me': true,
  'GET /company-profile': true,
  'GET /dashboard': true,
  'POST /sync': ['sync.manual'],
  'GET /receivables': ['cash.receivables'],
  'GET /collections': ['crm.collection'],
  'GET /invoices': ['view.invoices'],
  'GET /invoices/detail': ['view.invoices'],
  'GET /ledgers': ['view.customers'],
  'GET /cash-bank': ['cash.bank'],
  'GET /receipts': ['view.receipts'],
  'GET /reports': REPORT_KEYS,
  'GET /stock': ['stock.items'],
  'GET /purchases': ['view.bills', 'view.payables'],
  'GET /payments': ['view.payments'],
  'GET /debit-notes': ['view.debit-notes'],
  'GET /customers/history': CONTACT_KEYS,
  'GET /customers/profile': CONTACT_KEYS,
  'GET /customers/missing-contacts': ['metric.contacts'],
  'POST /settings': ['settings.autoshare'],
  'PUT /company-profile': ['settings.organization'],
  'GET /reminders': ['crm.collection'],
  'POST /reminders/bulk': ['crm.collection'],
  'GET /auto-reminders/schedule': ['crm.manage', 'crm.collection'],
  'POST /auto-reminders/run': ['settings.autoshare'],
  'GET /entries/options': CREATE_KEYS,
  'POST /entries/send-pending': ['outbox.send'],
  'GET /followups': ['crm.task', 'crm.collection'],
  'POST /followups': ['crm.task'],
};

/** Every string in a request: a restricted user may not name someone else's customer anywhere in it. */
function* strings(value, depth = 0) {
  if (typeof value === 'string') yield value;
  else if (value && typeof value === 'object' && depth < 6) for (const v of Object.values(value)) yield* strings(v, depth + 1);
}

/** Why `req` is not allowed for this access, or '' when it is. */
function refusal(req, path, access, getEntry) {
  const method = req.method === 'HEAD' ? 'GET' : req.method;
  const key = `${method} ${path.toLowerCase()}`;
  const body = req.body ?? {};
  const NO = 'You do not have access to this. Ask your admin.';
  const need = (keys) => (access.any(keys) ? '' : NO);

  if (access.type === 'provider') return PROVIDER_ROUTES.has(key) ? '' : 'This belongs to the business. They can switch on support access to show it to you.';
  if (access.type === 'support') return method === 'GET' ? '' : 'Support access is read-only.';

  if (!access.allDebtors) {
    for (const s of [...strings(req.query), ...strings(body)]) if (!access.allows(s)) return 'This customer is not assigned to you.';
  }

  if (key in FIXED) return FIXED[key] === true ? '' : need(FIXED[key]);
  if (/^post \/followups\/[^/]+\/done$/i.test(key)) return need(['crm.task']);
  if (key === 'POST /reminders') return need(REMINDER_KEYS[body.kind ?? 'reminder'] ?? []);
  if (key === 'POST /customers/update') {
    if (body.manager !== undefined && !access.can('crm.manage')) return NO;
    return need(body.stage === undefined ? ['crm.manage'] : ['crm.collection']);
  }
  if (key === 'PUT /customers/profile') {
    const reminders = ['autoReminder', 'reminderType', 'reminderDays', 'reminderEvery'].some((k) => body[k] !== undefined);
    return reminders ? need(['crm.manage']) : need(['metric.contacts', 'crm.manage']);
  }
  if (key === 'GET /entries') {
    const kind = String(req.query.kind ?? '');
    return kind ? need([createKey(kind), ...(ENTRY_VIEW_KEYS[kind] ?? [])]) : NO;
  }
  if (key === 'POST /entries') return need([createKey(String(body.kind ?? ''))]);

  // Bank statements name customers and suppliers, so they are for those who may create them and see every customer.
  if (/^\/bank-statements(\/|$)/i.test(path)) return access.allDebtors ? need(['create.bank-statements']) : NO;

  const one = path.match(/^\/entries\/([^/]+)(\/send)?$/i);
  if (one && ((one[2] && method === 'POST') || (!one[2] && (method === 'PUT' || method === 'DELETE')))) {
    const entry = getEntry(decodeURIComponent(one[1]));
    if (!entry) return ''; // the route answers "not found"
    if (!scopeEntries([entry], access).length) return 'This customer is not assigned to you.';
    return need([createKey(entry.kind)]);
  }
  return NO;
}

/**
 * Sets `req.access` and turns away what it does not cover. `req.team` is set (by the sign-in, or by the main
 * dashboard when it passes a request on) only for users the admin added.
 */
export function accessGuard({ getSnapshot, getEntry }) {
  return (req, res, next) => {
    req.access = accessFor(req.team, getSnapshot());
    if (req.access.full) return next();
    const path = req.path.replace(/\/+$/, '') || '/';
    // Changing the access rules is for Admin Rights only (see auth/access-routes.js).
    const why = refusal(req, path, req.access, getEntry);
    if (why) return res.status(403).json({ error: why, noAccess: true });
    next();
  };
}
