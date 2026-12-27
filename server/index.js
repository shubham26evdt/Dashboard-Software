import dns from 'node:dns';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { config } from './config.js';
import { connectorInfo, mountConnectorRoutes } from './agent/bridge.js';
import { mountClientGuard, mountNoSignIn, mountSignIn } from './auth/http.js';
import { accessFor, accessGuard, scopeEntries, scopeSnapshot } from './auth/access.js';
import { mountAccessRoutes } from './auth/access-routes.js';
import { collectionsFor, dashboardFor, purchasesFor, reportsFor, stockFor } from './services/restrict.js';
import { stopAllClients } from './clients/instances.js';
import { fetchInvoiceDetail, getSnapshot, getStatus, startSyncLoop, stopSyncLoop, syncEvents, syncNow } from './services/sync.js';
import { buildCashBank } from './services/cashbank.js';
import { buildCollections, buildDebitNotes, buildInvoices, buildLedgers, buildPayments, buildPurchases, buildReceipts, buildReports, buildStock } from './services/views.js';
import {
  addEntry,
  completeFollowUp,
  getEntry,
  listEntries,
  updateEntry,
  customerProfile,
  latestTrackedWhatsApp,
  listFollowUps,
  listReminders,
  logReminder,
  logReminders,
  addFollowUp,
  closeStore,
  partyHistory,
  pendingFollowUps,
  remindersThisMonth,
  saveCustomerProfile,
  updateCustomer,
  getSettings, updateSettings,
} from './store/db.js';
import { KINDS, cleanEntry, entryOptions, invoiceOptions, newEntry } from './services/entries.js';
import { outboxEvents, outboxStatus, previewNumber, removeEntryEverywhere, sendCustomerNow, sendEntryNow, sendPending } from './services/outbox.js';
import { listGodowns, listGroups, listLedgers, listSalesVoucherTypes } from './tally/post.js';
import { importStatement, postStatement, saveChoices, statementView } from './services/bankStatements.js';
import { lineCounts } from './store/bank.js';
import { previewSchedule, runAutoReminders, startAutoReminders, stopAutoReminders } from './services/autoReminders.js';
import { applyEarlyStatuses, handleStatuses, parseStatuses, sendText, verifySignature, verifyToken, whatsappInfo } from './services/whatsapp.js';

// TallyPrime listens on IPv4 only; make "localhost" resolve to 127.0.0.1 first.
dns.setDefaultResultOrder('ipv4first');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'client', 'dist');

const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

/** The sync status plus how many entries wait to be sent to (or were refused by) TallyPrime. */
const fullStatus = () => ({ ...getStatus(), outbox: outboxStatus(), connector: connectorInfo(), version: VERSION });

/** Lets a route be async: a rejected promise goes to the error handler instead of crashing. */
const route = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', config.trustProxy);
// Sign-in comes before everything under /api (see auth/http.js): a client's request is passed to that client's
// own dashboard unread. A client's own dashboard answers only the main one.
let clients = null;
if (config.hubSecret) mountClientGuard(app);
else if (!config.auth.enabled) mountNoSignIn(app);
else clients = await mountSignIn(app);
// The webhook's signature is computed over the exact bytes WhatsApp sent, so keep them.
app.use(
  express.json({
    limit: '100kb',
    verify: (req, _res, buf) => {
      if (req.originalUrl.startsWith('/api/whatsapp/webhook')) req.rawBody = buf;
    },
  }),
);

// What a user added by the admin may not see or do is refused here, before any route (see auth/access.js).
app.use('/api', accessGuard({ getSnapshot, getEntry: (id) => getEntry(id) }));
mountAccessRoutes(app, { getSnapshot });

/** The latest books as this request may see them. */
const booksFor = (req) => scopeSnapshot(getSnapshot(), req.access);
const waiting = (res) => res.status(503).json({ error: 'Waiting for the first sync with TallyPrime', status: fullStatus() });

// ---------------------------------------------------------------- SSE hub

const sseClients = new Set();

function sendEvent(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function broadcast(event, data) {
  for (const res of sseClients) sendEvent(res, event, data);
}

syncEvents.on('synced', ({ changed }) => broadcast(changed ? 'dashboard' : 'status', fullStatus()));
outboxEvents.on('changed', () => broadcast('dashboard', fullStatus()));
syncEvents.on('sync-failed', () => broadcast('status', fullStatus()));

// ----------------------------------------------------------------- routes

// The Tally Connector on the Tally PC (TALLY_VIA=connector) calls these; see agent/bridge.js.
mountConnectorRoutes(app, {
  syncNow,
  status: () => {
    const s = getStatus();
    return { company: s.company, connected: s.connected, lastSyncAt: s.lastSyncAt, lastError: s.lastError, syncing: s.syncing };
  },
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, uptimeSec: Math.round(process.uptime()), tallyConnected: fullStatus().connected });
});

app.get('/api/status', (_req, res) => res.json(fullStatus()));

app.post('/api/sync', async (_req, res) => {
  const result = await syncNow();
  res.status(result.ok ? 200 : 502).json({ ...result, status: fullStatus() });
});

app.get('/api/dashboard', (req, res) => {
  const snapshot = booksFor(req);
  if (!snapshot) return waiting(res);
  res.json({ ...dashboardFor(snapshot, req.access), status: fullStatus() });
});

app.get('/api/receivables', (req, res) => {
  const snapshot = booksFor(req);
  if (!snapshot) return waiting(res);
  const bills = [...snapshot.receivables].sort((a, b) => b.overdueDays - a.overdueDays || b.amount - a.amount);
  const total = bills.reduce((s, b) => s + b.amount, 0);
  const overdue = bills.filter((b) => b.overdueDays > 0).reduce((s, b) => s + b.amount, 0);
  res.json({ company: snapshot.company, fetchedAt: snapshot.fetchedAt, total, overdue, count: bills.length, bills });
});

/** Runs `build(snapshot)`, then `trim(answer, access)`, or answers 503 until the first sync. */
function fromSnapshot(build, trim = (data) => data) {
  return (req, res) => {
    const snapshot = booksFor(req);
    if (!snapshot) return waiting(res);
    res.json(trim(build(snapshot), req.access));
  };
}

app.get('/api/collections', fromSnapshot(buildCollections, collectionsFor));
app.get('/api/invoices', fromSnapshot(buildInvoices));
app.get('/api/ledgers', fromSnapshot(buildLedgers));
app.get('/api/cash-bank', fromSnapshot(buildCashBank)); // each cash and bank account (needs "Cash & Bank Balance")
app.get('/api/receipts', fromSnapshot(buildReceipts));
app.get('/api/reports', fromSnapshot(buildReports, reportsFor));
/** Stock items; `?from=YYYY-MM-DD&to=YYYY-MM-DD` limits the sales figures to that period. */
app.get('/api/stock', (req, res) => {
  const snapshot = booksFor(req);
  if (!snapshot) return waiting(res);
  const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v ?? '')) ? String(v) : undefined);
  res.json(stockFor(buildStock(snapshot, { from: day(req.query.from), to: day(req.query.to) }), req.access));
});
app.get('/api/purchases', fromSnapshot(buildPurchases, purchasesFor));
app.get('/api/payments', fromSnapshot(buildPayments));
app.get('/api/debit-notes', fromSnapshot(buildDebitNotes));

/** One invoice as a printable tax invoice: stock lines and taxes come from Tally on demand. */
app.get('/api/invoices/detail', async (req, res) => {
  const snapshot = booksFor(req);
  if (!snapshot) return waiting(res);
  const number = String(req.query.number ?? '');
  const invoice = buildInvoices(snapshot).invoices.find((i) => i.number === number);
  if (!invoice) return res.status(404).json({ error: `Invoice ${number} was not found` });
  try {
    const detail = await fetchInvoiceDetail(invoice.voucherNumber || invoice.number, invoice.date);
    res.json({
      invoice,
      asOf: snapshot.fetchedAt, // when the balance and payments were read from TallyPrime
      company: snapshot.companyInfo ?? { name: snapshot.company, address: [], state: '', pincode: '', gstin: '' },
      detail,
    });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

/** Communication history of one customer: messages sent and calls logged. */
app.get('/api/customers/history', (req, res) => {
  const party = String(req.query.party ?? '');
  if (!party) return res.status(400).json({ error: 'party is required' });
  res.json({ party, manager: customerProfile(party).manager, entries: partyHistory(party) });
});

/** Customers with no saved email or no phone/WhatsApp number (the top bar's "Missing contact details"). */
app.get('/api/customers/missing-contacts', (req, res) => {
  const snapshot = booksFor(req);
  if (!snapshot) return waiting(res);
  const customers = [];
  for (const party of [...new Set(snapshot.receivables.map((b) => b.party))].sort((a, b) => a.localeCompare(b))) {
    const { contacts } = customerProfile(party);
    const missing = [];
    if (!contacts.some((c) => c.email)) missing.push('email');
    if (!contacts.some((c) => c.phone || c.whatsapp)) missing.push('phone');
    if (missing.length) customers.push({ party, missing });
  }
  res.json({ count: customers.length, customers });
});

app.get('/api/customers/profile', (req, res) => {
  const party = String(req.query.party ?? '');
  if (!party) return res.status(400).json({ error: 'party is required' });
  res.json(customerProfile(party));
});

app.put('/api/customers/profile', route(async (req, res) => {
  const { party, ...changes } = req.body ?? {};
  if (!party || typeof party !== 'string') return res.status(400).json({ error: 'party is required' });
  const profile = await saveCustomerProfile(party, changes);
  // Contacts and the payment term go onto the customer's ledger in TallyPrime; `tally` says how that went.
  const sends = changes.contacts !== undefined || changes.paymentTermDays !== undefined;
  const tally = sends ? await sendCustomerNow(party) : { state: 'none', error: '' };
  broadcast('dashboard', fullStatus());
  res.json({ ...profile, tally });
}));

app.post('/api/customers/update', route(async (req, res) => {
  const { party, stage, manager } = req.body ?? {};
  if (!party || typeof party !== 'string') return res.status(400).json({ error: 'party is required' });
  const meta = await updateCustomer(party, { stage, manager });
  broadcast('dashboard', fullStatus());
  res.json({ party, ...meta });
}));

app.post('/api/settings', route(async (req, res) => {
  const { autoReminders } = req.body ?? {};
  if (typeof autoReminders !== 'boolean') return res.status(400).json({ error: 'autoReminders must be true or false' });
  const settings = await updateSettings({ autoReminders });
  broadcast('dashboard', fullStatus());
  res.json(settings);
}));

/** The seller's details printed on an invoice. */
app.get('/api/company-profile', (_req, res) => res.json(getSettings().companyProfile ?? {}));

app.put('/api/company-profile', route(async (req, res) => {
  const profile = {};
  for (const key of ['name', 'gstin', 'address', 'phone', 'email', 'website', 'bank', 'declaration', 'notes', 'terms']) profile[key] = String(req.body?.[key] ?? '').trim().slice(0, 500);
  // The logo arrives already shrunk, as a data URL; anything else is not kept.
  const logo = String(req.body?.logo ?? '');
  profile.logo = logo.length <= 90_000 && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(logo) ? logo : '';
  await updateSettings({ companyProfile: profile });
  res.json(profile);
}));

app.get('/api/reminders', (req, res) => {
  const reminders = listReminders().filter((r) => req.access.allows(r.party));
  res.json({ thisMonth: remindersThisMonth().filter((r) => req.access.allows(r.party)).length, total: reminders.length, reminders });
});

/**
 * Logs a message that was sent. With `via: 'api'` a WhatsApp message is first sent through the
 * WhatsApp API; its id is saved so the delivery receipts WhatsApp reports can be matched to it.
 */
app.post('/api/reminders', route(async (req, res) => {
  const { party, billRef, amount, channel, kind, to, message, via } = req.body ?? {};
  if (!party || typeof party !== 'string') return res.status(400).json({ error: 'party is required' });

  let recipients = to;
  let waId = null;
  if (channel === 'WhatsApp' && via === 'api') {
    if (!whatsappInfo().tracked) return res.status(400).json({ error: 'Sending through the WhatsApp API is not set up' });
    const recipient = Array.isArray(to) ? to[0] : to;
    const text = String(message ?? '').trim();
    if (!recipient) return res.status(400).json({ error: 'Choose a WhatsApp number to send to' });
    if (!text) return res.status(400).json({ error: 'The message is empty' });
    waId = await sendText({ to: recipient, body: text.slice(0, 2000) });
    recipients = [recipient];
  }

  const reminder = await logReminder({ party, billRef, amount, channel, kind, to: recipients, message, waId });
  broadcast('dashboard', fullStatus());
  if (waId) for (const entry of await applyEarlyStatuses(waId)) announceDelivery(entry);
  res.status(201).json(reminder);
}));

/** Bulk send: { channel, kind, items: [{ party, billRef, amount }] } */
app.post('/api/reminders/bulk', route(async (req, res) => {
  const { items, channel, kind } = req.body ?? {};
  if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: 'items must be a non-empty array' });
  if (items.length > 1000) return res.status(400).json({ error: 'At most 1000 messages per request' });
  const valid = items.filter((i) => i && typeof i.party === 'string' && i.party);
  const sent = await logReminders(valid.map((i) => ({ ...i, channel, kind })));
  broadcast('dashboard', fullStatus());
  res.status(201).json({ sent: sent.length });
}));

// ---------------------------------------------------------------- WhatsApp

/** How "Send WhatsApp" works here: 'web' (WhatsApp Web, no receipts), 'cloud' or 'demo' (tracked). */
app.get('/api/whatsapp', (_req, res) => res.json(whatsappInfo()));

/** Ticks for the rows: newest message sent through the API per document (kind + party + bill ref). */
app.get('/api/whatsapp/latest', (req, res) => res.json({ messages: latestTrackedWhatsApp().filter((m) => req.access.allows(m.party)) }));

/** Tells open dashboards that a message moved on: the log refreshes and a notification appears. */
function announceDelivery(entry) {
  const data = { id: entry.id, party: entry.party, kind: entry.kind, status: entry.deliveryStatus, error: entry.deliveryError };
  // A user who sees only some customers is not told about the others.
  for (const res of sseClients) if (accessFor(res.team, getSnapshot()).allows(entry.party)) sendEvent(res, 'whatsapp', data);
}

/** WhatsApp calls this once with a challenge when the webhook is registered in Meta's dashboard. */
app.get('/api/whatsapp/webhook', (req, res) => {
  if (req.query['hub.mode'] === 'subscribe' && verifyToken(String(req.query['hub.verify_token'] ?? ''))) {
    return res.status(200).type('text/plain').send(String(req.query['hub.challenge'] ?? ''));
  }
  res.sendStatus(403);
});

/** Delivery receipts: sent, delivered, read or failed for messages sent through the API. */
app.post('/api/whatsapp/webhook', route(async (req, res) => {
  if (!verifySignature(req.rawBody, req.get('x-hub-signature-256'))) return res.sendStatus(401);
  for (const entry of await handleStatuses(parseStatuses(req.body))) announceDelivery(entry);
  res.sendStatus(200);
}));

// ----------------------------------------------------- automatic reminders

/** The dates reminders go out for a customer, for the settings being edited (the Advanced settings screen). */
app.get('/api/auto-reminders/schedule', (req, res) => {
  const party = String(req.query.party ?? '');
  if (!party) return res.status(400).json({ error: 'party is required' });
  const type = req.query.type === 'frequency' ? 'frequency' : 'datewise';
  const days = String(req.query.days ?? '').split(',').filter(Boolean).map(Number);
  if (days.length > 12 || days.some((d) => !Number.isInteger(d) || d < 1 || d > 365)) return res.status(400).json({ error: 'days must be whole numbers from 1 to 365' });
  const every = Number(req.query.every) || 3;
  const today = typeof req.query.today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.today) ? req.query.today : undefined;
  res.json(previewSchedule(party, { type, days, every }, today));
});

/**
 * Sends the reminders due today now (the scheduler does this by itself after the send hour).
 * `?dryRun=1` only lists them, and then `&today=YYYY-MM-DD` shows what another day would send.
 */
app.post('/api/auto-reminders/run', route(async (req, res) => {
  const dryRun = req.query.dryRun === '1' || req.query.dryRun === 'true';
  const today = dryRun && typeof req.query.today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.today) ? req.query.today : undefined;
  const result = await runAutoReminders({ dryRun, today });
  if (result.sent || result.failed) broadcast('dashboard', fullStatus());
  for (const entry of result.changed ?? []) announceDelivery(entry);
  res.json(result);
}));

// ----------------------------------------------------------- create entries

/** What the entry forms suggest: customers, suppliers, open invoices per customer, stock items, every ledger. */
const tallyNumbers = (snapshot) => (snapshot?.vouchers ?? []).some((v) => v.type === 'Sales' && /^\d+$/.test(v.number));

app.get('/api/entries/options', route(async (req, res) => {
  const ledgers = await listLedgers().catch(() => null); // all of Tally's ledgers, if it can be reached
  // The rest is only asked for when that worked, so an unreachable TallyPrime is waited for once, not four times.
  const [groups, godowns, voucherTypes] = ledgers
    ? await Promise.all([listGroups, listGodowns, listSalesVoucherTypes].map((list) => list().catch(() => [])))
    : [[], [], []];
  const w = config.tallyWrite;
  const taxLedgers = { cgst: w.cgstLedger, sgst: w.sgstLedger, igst: w.igstLedger };
  const books = booksFor(req);
  const mine = ledgers?.filter((l) => req.access.allows(l.name)) ?? [];
  res.json({
    ...entryOptions(books, { ledgers: ledgers ? mine.map((l) => l.name) : undefined }),
    ...invoiceOptions({
      ledgers: mine,
      groups,
      godowns,
      voucherTypes,
      invoices: scopeEntries(listEntries('invoice'), req.access),
      defaults: { salesLedger: w.salesLedger, godown: w.godown, taxLedgers },
    }),
    // Where TallyPrime numbers sales itself (1, 2, 3...) the number is only known once it has the voucher.
    nextInvoiceNumber: tallyNumbers(getSnapshot()) ? 'Auto' : await previewNumber('invoice'),
    tallyWrite: w.enabled,
  });
}));

app.get('/api/entries', (req, res) => {
  const kind = req.query.kind === undefined ? undefined : String(req.query.kind);
  if (kind !== undefined && !KINDS[kind]) return res.status(400).json({ error: `Unknown entry type "${kind}"` });
  res.json({ entries: scopeEntries(listEntries(kind), req.access) });
});

/** Saves the entry and sends it to TallyPrime; the answer says whether it is posted, refused or waiting. */
app.post('/api/entries', route(async (req, res) => {
  const { kind, ...body } = req.body ?? {};
  const saved = await addEntry(newEntry(String(kind ?? ''), body));
  const entry = (await sendEntryNow(saved.id)) ?? saved;
  broadcast('dashboard', fullStatus());
  res.status(201).json(entry);
}));

/** Sends everything that is not in TallyPrime yet (optionally one kind), masters first. */
app.post('/api/entries/send-pending', route(async (req, res) => {
  const kind = req.body?.kind === undefined ? undefined : String(req.body.kind);
  if (kind !== undefined && !KINDS[kind]) return res.status(400).json({ error: `Unknown entry type "${kind}"` });
  if (!config.tallyWrite.enabled) return res.status(400).json({ error: 'Sending to TallyPrime is switched off (TALLY_WRITE=off)' });
  const result = await sendPending({ kind });
  broadcast('dashboard', fullStatus());
  res.json(result);
}));

/** Sends one entry again, for example after a refusal was fixed. */
app.post('/api/entries/:id/send', route(async (req, res) => {
  if (!getEntry(req.params.id)) return res.status(404).json({ error: 'Entry not found' });
  if (!config.tallyWrite.enabled) return res.status(400).json({ error: 'Sending to TallyPrime is switched off (TALLY_WRITE=off)' });
  const entry = await sendEntryNow(req.params.id);
  broadcast('dashboard', fullStatus());
  res.json(entry);
}));

app.put('/api/entries/:id', route(async (req, res) => {
  const existing = getEntry(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Entry not found' });
  const { kind: _kind, id: _id, ...body } = req.body ?? {};
  const saved = await updateEntry(existing.id, cleanEntry(existing.kind, body, { partial: true }));
  const entry = (await sendEntryNow(existing.id)) ?? saved; // a saved change goes to TallyPrime too
  broadcast('dashboard', fullStatus());
  res.json(entry);
}));

/** Deletes the entry, and from TallyPrime too when it is there. `?force=1` removes only the dashboard's copy. */
app.delete('/api/entries/:id', route(async (req, res) => {
  const result = await removeEntryEverywhere(req.params.id, { force: req.query.force === '1' });
  if (!result.found) return res.status(404).json({ error: 'Entry not found' });
  if (!result.removed) return res.status(502).json({ error: `TallyPrime did not remove it: ${result.error}`, canForce: true });
  broadcast('dashboard', fullStatus());
  res.json({ ok: true });
}));

// ------------------------------------------------------------ bank statements

/** The statement entry with this id, or an answer that it is not one. */
function statementOr404(req, res) {
  const entry = getEntry(req.params.id);
  if (!entry || entry.kind !== 'bank-statements') {
    res.status(404).json({ error: 'Statement not found' });
    return null;
  }
  return entry;
}

/** Upload a statement file (the raw bytes as the body, `?name=` its file name): it is read into transactions. */
app.post('/api/bank-statements', express.raw({ type: () => true, limit: '12mb' }), route(async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'The file is empty' });
  const name = String(req.query.name ?? '').replace(/[\\/]/g, '').trim().slice(0, 120) || 'statement';
  const entry = await importStatement(req.body, name);
  broadcast('dashboard', fullStatus());
  res.status(201).json(entry);
}));

/** A statement with its lines, the ledger suggested for each, and the lists to choose from. */
app.get('/api/bank-statements/:id', route(async (req, res) => {
  const entry = statementOr404(req, res);
  if (entry) res.json(await statementView(entry));
}));

/** Save the choices made so far: `{ bank?, suspense?, lines: [{ id, ledger?, invoices?, skip? }] }`. */
app.put('/api/bank-statements/:id', route(async (req, res) => {
  const entry = statementOr404(req, res);
  if (!entry) return;
  await saveChoices(entry, req.body);
  broadcast('dashboard', fullStatus());
  res.json(await statementView(getEntry(entry.id)));
}));

/** Save the choices, approve the statement and send its lines to TallyPrime as Receipt, Payment and Contra vouchers. */
app.post('/api/bank-statements/:id/post', route(async (req, res) => {
  const entry = statementOr404(req, res);
  if (!entry) return;
  const statement = await postStatement(entry, req.body);
  broadcast('dashboard', fullStatus());
  res.json({ statement, view: await statementView(getEntry(entry.id)) });
}));

app.get('/api/followups', (req, res) => {
  const mine = (f) => req.access.allows(f.party);
  res.json({ pending: pendingFollowUps().filter(mine).length, followUps: listFollowUps().filter(mine) });
});

app.post('/api/followups', route(async (req, res) => {
  const item = await addFollowUp(req.body ?? {});
  broadcast('dashboard', fullStatus());
  res.status(201).json(item);
}));

app.post('/api/followups/:id/done', route(async (req, res) => {
  const item = await completeFollowUp(req.params.id);
  if (!item) return res.status(404).json({ error: 'Follow-up not found' });
  broadcast('dashboard', fullStatus());
  res.json(item);
}));

app.get('/api/events', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 5000\n\n');
  sendEvent(res, 'status', fullStatus());
  res.team = req.team;
  sseClients.add(res);

  const keepAlive = setInterval(() => res.write(': keep-alive\n\n'), 25_000);
  req.on('close', () => {
    clearInterval(keepAlive);
    sseClients.delete(res);
  });
});

app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

// --------------------------------------------- built client (npm start)

if (fs.existsSync(path.join(DIST, 'index.html'))) {
  app.use(express.static(DIST, { index: false, maxAge: '1h' }));
  app.get('*', (_req, res) => res.sendFile(path.join(DIST, 'index.html')));
}

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  const status = err.status ?? err.statusCode ?? 500;
  if (status >= 500) console.error('[api]', err);
  res.status(status).json({ error: status >= 500 ? 'Internal server error' : err.message });
});

// ------------------------------------------------------------------ start

const server = app.listen(config.port, config.listenHost, () => {
  console.log(`[api] Connector API on http://localhost:${config.port} (Tally: ${config.tallyUrl}, every ${config.syncIntervalMs / 1000}s)`);
  if (fs.existsSync(DIST)) console.log(`[api] Serving the dashboard from ${path.relative(ROOT, DIST)}`);
  const { mode, problem } = config.whatsapp;
  console.log(`[api] WhatsApp: ${mode === 'web' ? 'WhatsApp Web (no delivery ticks)' : mode === 'demo' ? 'demo simulator (ticks simulated)' : 'Cloud API (delivery ticks)'}`);
  if (problem) console.warn(`[api] ${problem}`);
  if (mode === 'cloud' && !(config.whatsapp.appSecret && config.whatsapp.verifyToken)) {
    console.warn('[api] WhatsApp: set WHATSAPP_APP_SECRET and WHATSAPP_VERIFY_TOKEN, or delivery ticks cannot be received.');
  }
  startSyncLoop();
  startAutoReminders({ onSent: () => broadcast('dashboard', fullStatus()) });
  clients?.startClients();
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[api] Port ${config.port} is already in use. Set PORT in .env to use another port.`);
    process.exit(1);
  }
  throw err;
});

/** Things to finish before the process exits. The installed app adds "close the database" here. */
export const beforeExit = [];
if (clients) beforeExit.push(stopAllClients); // each client's dashboard closes its own database

async function shutdown() {
  stopSyncLoop();
  stopAutoReminders();
  for (const res of sseClients) res.end();
  setTimeout(() => process.exit(0), 8000).unref(); // never hang on the way out
  await closeStore();
  for (const fn of beforeExit) await Promise.resolve(fn()).catch(() => {});
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
