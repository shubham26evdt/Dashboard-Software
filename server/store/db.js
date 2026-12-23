// Store for data that lives outside Tally: follow-up tasks (with promise-to-pay
// details), the communication log (reminders, invoices, receipts and ledgers
// sent), customer CRM details and contacts, settings and daily totals
// snapshots (for month-over-month).
//
// The data is kept in Postgres (see pg.js for the tables). It is read into
// memory once at start-up and every read is served from that copy, so the
// dashboard maths stays synchronous. Every write goes to Postgres first and
// only then updates the copy, so the two cannot drift apart. This process is
// the only writer.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../config.js';
import { closePool, connect, ensureSchema, query, transaction } from './pg.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
/** The old JSON store; imported into Postgres the first time the database is empty. */
const LEGACY_JSON_PATH = path.join(ROOT, 'data', 'app-db.json');
const DAY_MS = 86_400_000;
const VERSION = 3;

const PARTIES = [
  'Sharma Electricals', 'Gupta Traders', 'Patel Enterprises', 'Reddy Agro Industries', 'Mehta Textiles',
  'Iyer & Sons', 'Kapoor Distributors', 'Singh Hardware Mart', 'Nair Spices Co', 'Banerjee Pharma Distributors',
  'Joshi Steel Works', 'Agarwal Paper Mills', 'Chopra Auto Parts', 'Deshmukh Builders', 'Malhotra Garments',
  'Kulkarni Engineering', 'Bose Electronics', 'Pillai Cashew Exports', 'Verma Plastics', 'Rao Granites',
];
const FOLLOW_UP_NOTES = [
  'Call accounts team about overdue invoices',
  'Confirm payment date for pending bills',
  'Share ledger statement and request confirmation',
  'Escalate to owner — no response to reminders',
  'Collect cheque for part payment',
  'Check status of promised NEFT transfer',
];
const PTP_MODES = ['cheque', 'UPI', 'NEFT', 'cash'];

/** A request the caller can fix (reported as HTTP 400, unlike a database failure). */
export class InvalidInput extends Error {
  status = 400;
}

export const CHANNELS = ['WhatsApp', 'Email', 'SMS', 'Call'];
export const MESSAGE_KINDS = ['reminder', 'invoice', 'receipt', 'ledger'];
export const ACCOUNT_MANAGERS = config.accountManagers;
export const CRM_STAGES = ['New', 'Reminder Sent', 'In Discussion', 'Promise to Pay', 'Escalated', 'Legal Notice'];

const pad = (n) => String(n).padStart(2, '0');
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const monthKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
const startOfDay = (d = new Date()) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Stable small hash, so every customer gets the same default manager/stage. */
function hash(text) {
  let h = 2166136261;
  for (const ch of text) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  return h;
}

/** Demo data: 146 pending follow-ups due 2–29 days out, 237 reminders this month. */
function seed(now = new Date()) {
  const rand = seededRandom(146237);
  const today = startOfDay(now);

  const followUps = Array.from({ length: 146 }, (_, i) => {
    const due = new Date(today);
    due.setDate(due.getDate() + 2 + (i % 28)); // 2..29 days from now, never today
    const promised = rand() < 0.55;
    return {
      id: `fu-${i + 1}`,
      party: PARTIES[Math.floor(rand() * PARTIES.length)],
      note: FOLLOW_UP_NOTES[Math.floor(rand() * FOLLOW_UP_NOTES.length)],
      dueDate: dayKey(due),
      ptpAmount: promised ? Math.round((1 + rand() * 49) * 1e5 / 1000) * 1000 : null,
      ptpMode: promised ? PTP_MODES[Math.floor(rand() * PTP_MODES.length)] : null,
      status: 'pending',
      createdAt: now.toISOString(),
      completedAt: null,
    };
  });

  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const span = Math.max(now - monthStart, 60_000);
  const reminders = Array.from({ length: 237 }, (_, i) => {
    const sentAt = new Date(monthStart.getTime() + (span * (i + rand() * 0.9)) / 237);
    const n = 100 + Math.floor(rand() * 400);
    return {
      id: `rm-${i + 1}`,
      kind: 'reminder',
      party: PARTIES[Math.floor(rand() * PARTIES.length)],
      billRef: `INV/26-27/${String(n).padStart(4, '0')}`,
      amount: Math.round((50_000 + rand() * 2_500_000) / 10) * 10,
      channel: CHANNELS[Math.floor(rand() * 3)],
      status: rand() < 0.94 ? 'Delivered' : 'Read',
      sentAt: sentAt.toISOString(),
      source: 'seed',
    };
  });

  // Older history (calls and messages), so each customer has a real log to browse.
  // It is drawn after the reminders above, so those stay exactly as before; calls
  // and anything older than this month are not counted as "reminders this month".
  const history = [];
  const pushHistory = (id, at, callsOnly) => {
    const party = PARTIES[Math.floor(rand() * PARTIES.length)];
    const channel = callsOnly || rand() < 0.4 ? 'Call' : CHANNELS[Math.floor(rand() * 3)];
    const phone = defaultContacts(party)[0].phone;
    history.push({
      id,
      kind: 'reminder',
      party,
      billRef: '',
      amount: 0,
      to: channel === 'Email' ? [] : [phone],
      message: '',
      channel,
      ai: channel === 'Call' && rand() < 0.45,
      status: 'Sent',
      sentAt: at.toISOString(),
      source: 'seed',
    });
  };
  for (let i = 0; i < 60; i++) pushHistory(`hs-m${i + 1}`, new Date(monthStart.getTime() + span * rand()), true);
  for (let i = 0; i < 360; i++) pushHistory(`hs-o${i + 1}`, new Date(monthStart.getTime() - DAY_MS * (1 + rand() * 120)), false);

  return {
    version: VERSION,
    seededFor: monthKey(now),
    followUps,
    reminders: [...reminders, ...history],
    customers: {},
    settings: { autoReminders: false },
    snapshots: [],
  };
}

// ------------------------------------------------------------ Postgres

const toFollowUpRow = (f) => ({
  id: f.id,
  party: f.party,
  note: f.note,
  due_date: f.dueDate,
  ptp_amount: f.ptpAmount ?? null,
  ptp_mode: f.ptpMode ?? null,
  status: f.status ?? 'pending',
  created_at: f.createdAt ?? new Date().toISOString(),
  completed_at: f.completedAt ?? null,
});

const toReminderRow = (r) => ({
  id: r.id,
  kind: r.kind ?? 'reminder',
  party: r.party,
  bill_ref: r.billRef ?? '',
  amount: r.amount ?? 0,
  recipients: r.to ?? [],
  message: r.message ?? '',
  channel: r.channel,
  ai: Boolean(r.ai),
  status: r.status ?? 'Sent',
  sent_at: r.sentAt,
  source: r.source ?? 'user',
  wa_message_id: r.waId ?? null,
  delivery_status: r.deliveryStatus ?? null,
  delivered_at: r.deliveredAt ?? null,
  read_at: r.readAt ?? null,
  delivery_error: r.deliveryError ?? null,
});

/** Bulk inserts: one statement per table, rows passed as a single JSON array. */
const insertFollowUps = (client, list) =>
  list.length &&
  client.query(
    `INSERT INTO follow_ups (id, party, note, due_date, ptp_amount, ptp_mode, status, created_at, completed_at)
     SELECT id, party, note, due_date::date, ptp_amount, ptp_mode, status, created_at::timestamptz, completed_at::timestamptz
     FROM jsonb_to_recordset($1::jsonb) AS x(id text, party text, note text, due_date text, ptp_amount numeric,
                                            ptp_mode text, status text, created_at text, completed_at text)`,
    [JSON.stringify(list.map(toFollowUpRow))],
  );

const insertReminders = (client, list) =>
  list.length &&
  client.query(
    `INSERT INTO reminders (id, kind, party, bill_ref, amount, recipients, message, channel, ai, status, sent_at, source,
                            wa_message_id, delivery_status, delivered_at, read_at, delivery_error)
     SELECT id, kind, party, bill_ref, amount, recipients, message, channel, ai, status, sent_at::timestamptz, source,
            wa_message_id, delivery_status, delivered_at::timestamptz, read_at::timestamptz, delivery_error
     FROM jsonb_to_recordset($1::jsonb) AS x(id text, kind text, party text, bill_ref text, amount numeric, recipients jsonb,
                                            message text, channel text, ai boolean, status text, sent_at text, source text,
                                            wa_message_id text, delivery_status text, delivered_at text, read_at text,
                                            delivery_error text)`,
    [JSON.stringify(list.map(toReminderRow))],
  );

const upsertCustomer = (client, party, c) =>
  client.query(
    `INSERT INTO customers (party, stage, manager, contacts, auto_reminder, reminder_every, payment_term_days,
                            reminder_type, reminder_days, auto_reminder_since, tally_state, tally_error, tally_hash)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9::jsonb, $10::date, $11, $12, $13)
     ON CONFLICT (party) DO UPDATE SET stage = EXCLUDED.stage, manager = EXCLUDED.manager, contacts = EXCLUDED.contacts,
       auto_reminder = EXCLUDED.auto_reminder, reminder_every = EXCLUDED.reminder_every,
       payment_term_days = EXCLUDED.payment_term_days, reminder_type = EXCLUDED.reminder_type,
       reminder_days = EXCLUDED.reminder_days, auto_reminder_since = EXCLUDED.auto_reminder_since,
       tally_state = EXCLUDED.tally_state, tally_error = EXCLUDED.tally_error, tally_hash = EXCLUDED.tally_hash`,
    [
      party,
      c.stage ?? null,
      c.manager ?? null,
      c.contacts ? JSON.stringify(c.contacts) : null,
      c.autoReminder ?? null,
      c.reminderEvery ?? null,
      c.paymentTermDays ?? null,
      c.reminderType ?? null,
      c.reminderDays ? JSON.stringify(c.reminderDays) : null,
      c.autoReminderSince ?? null,
      c.tallyState ?? null,
      c.tallyError ?? null,
      c.tallyHash ?? null,
    ],
  );

const upsertSnapshot = (client, e) =>
  client.query(
    `INSERT INTO snapshots (date, receivables, payables, cash_and_bank, net) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (date) DO UPDATE SET receivables = EXCLUDED.receivables, payables = EXCLUDED.payables,
       cash_and_bank = EXCLUDED.cash_and_bank, net = EXCLUDED.net`,
    [e.date, e.receivables ?? 0, e.payables ?? 0, e.cashAndBank ?? 0, e.net ?? 0],
  );

const DEMO_GROUPS = ['Debtors - Wholesale', 'Debtors - Retail', 'Debtors - Distributors'];
// Stock items of the demo company (the mock TallyPrime), for the sample orders.
const DEMO_ITEMS = ['Copper Wire 2.5 sq mm (90 m)', 'LED Panel Light 18W', 'MCB 32A Double Pole', 'Industrial Exhaust Fan 900 mm', 'Distribution Board 8-Way'];

const DEMO_SUPPLIERS = [
  'Bharat Packaging Co', 'Shree Ganesh Metals', 'Laxmi Polymers', 'Om Sai Transport',
  'Krishna Chemicals', 'Vinayak Paper Products', 'Hindustan Wire Industries', 'Jai Ambe Fabrics',
];

/** Sample entries for the Create Entries screens (demo data only). Dates are relative to `now`. */
function demoEntries(now = new Date()) {
  const today = startOfDay(now);
  const ago = (n) => {
    const d = new Date(today);
    d.setDate(d.getDate() - n);
    return dayKey(d);
  };
  const list = [];
  const add = (kind, i, daysAgo, fields) => {
    const date = ago(daysAgo);
    list.push({
      id: `en-demo-${kind}-${i + 1}`,
      kind,
      date,
      number: '',
      narration: '',
      amount: 0,
      status: 'not_synced',
      channel: 'manual',
      details: {},
      createdBy: 'DASHBOARD',
      createdAt: new Date(`${date}T10:${String(10 + i).padStart(2, '0')}:00`).toISOString(),
      ...fields,
    });
  };

  [118000, 53750, 245600, 36400, 89250, 172500, 28000].forEach((amount, i) => {
    const party = PARTIES[i];
    add('invoice', i, [1, 2, 3, 5, 8, 9, 12][i], { party, amount, details: { group: DEMO_GROUPS[i % 3], dueDate: ago([1, 2, 3, 5, 8, 9, 12][i] - 30) } });
  });

  [820000, 236000, 24100, 2950000, 1640000, 5400, 15000].forEach((amount, i) => {
    // Orders are stock vouchers in TallyPrime, so each names an item and a quantity.
    add('sales-order', i, [3, 5, 6, 9, 14, 17, 21][i], {
      party: PARTIES[(i * 3 + 2) % PARTIES.length],
      amount,
      details: { deliveryDate: ago([3, 5, 6, 9, 14, 17, 21][i] - 15), item: DEMO_ITEMS[i % DEMO_ITEMS.length], qty: (i + 1) * 10 },
    });
  });

  [
    ['Aarav Steel Traders', 'Sundry Debtors'], ['Bhatt Electricals', 'Sundry Debtors'], ['Chauhan Packaging', 'Sundry Creditors'],
    ['Dubey Agro Foods', 'Sundry Debtors'], ['Eshwar Paints', 'Sundry Creditors'], ['Fernandes Cargo', 'Sundry Creditors'],
    // The two expense ledgers the sample journals below use, so those can be sent to TallyPrime too.
    ['Staff Welfare', 'Indirect Expenses'], ['Discount Allowed', 'Indirect Expenses'],
  ].forEach(([party, group], i) => add('ledger', i, [2, 4, 7, 11, 15, 22, 26, 30][i], { party, details: { group, gstin: '', phone: '', openingBalance: 0, openingType: /debtors|expenses/i.test(group) ? 'Dr' : 'Cr' } }));

  [
    [35400, 'review', 'upload'], [79744, 'review', 'whatsapp'], [963200, 'review', 'upload'], [52500, 'review', 'manual'],
    [127500, 'review', 'whatsapp'], [18900, 'review', 'upload'], [64200, 'approved', 'manual'], [210000, 'approved', 'upload'],
  ].forEach(([amount, status, channel], i) => {
    add('purchase-bills', i, [1, 1, 2, 2, 4, 6, 8, 10][i], {
      party: DEMO_SUPPLIERS[i],
      amount,
      status,
      channel,
      details: { gstin: `07AAC${String.fromCharCode(65 + i)}${1000 + i * 137}K1Z${i + 1}`, dueDate: ago([1, 1, 2, 2, 4, 6, 8, 10][i] - 30) },
    });
  });

  add('stock-item', 0, 4, { party: 'Cotton Shirt - Blue', details: { group: 'Garments', unit: 'Pcs', gst: 5, openingQty: 0, openingRate: 0 } });
  add('stock-item', 1, 9, { party: 'Packing Tape 48mm', amount: 4200, details: { group: 'Packing Material', unit: 'Nos', gst: 18, openingQty: 120, openingRate: 35 } });

  [5000, 2000, 3564, 62640, 50000, 118400].forEach((amount, i) => {
    add('receipts', i, [2, 5, 7, 10, 13, 18][i], { party: PARTIES[(i * 4 + 1) % PARTIES.length], amount, details: { mode: ['NEFT / RTGS', 'Cheque / DD', 'UPI', 'NEFT / RTGS', 'Cash', 'NEFT / RTGS'][i], invoices: i === 3 || i === 5 ? [`INV/26-27/0${140 + i}`] : [] } });
  });

  add('journals', 0, 6, { party: 'Staff Welfare', amount: 6200, narration: 'Festival sweets for the office', details: { dr: 'Staff Welfare', cr: 'Fernandes Cargo' } });
  add('journals', 1, 20, { party: 'Discount Allowed', amount: 15000, narration: 'Rate difference on last supply', details: { dr: 'Discount Allowed', cr: PARTIES[1] } });

  return list;
}

/** Sample bank statements for Banking To Tally (demo data only): file names as they arrive from a bank, captured a few days to a few months ago. */
function demoBankStatements(now = new Date()) {
  const files = [
    ['Acct_Statement_XXXXXXXX5951_08122026.xls', 4],
    ['New Microsoft Excel Worksheet.xlsx', 22],
    ['Acct Statement_8145_05112026_13.44.13.xlsx', 34],
    ['23.10.26.xlsx', 58],
    ['1792732801723-112.xls', 61],
    ['Acct_Statement_11072026_11102026.xls', 66],
  ];
  return files.map(([name, daysAgo], i) => {
    const day = startOfDay(now);
    day.setDate(day.getDate() - daysAgo);
    const date = dayKey(day);
    return {
      id: `en-demo-bank-statements-${i + 1}`,
      kind: 'bank-statements',
      date,
      party: name,
      amount: 0,
      number: '',
      narration: '',
      status: 'review',
      channel: 'upload',
      details: {},
      createdBy: 'DASHBOARD',
      createdAt: new Date(`${date}T1${i}:20:00`).toISOString(),
    };
  });
}

const setMeta = (client, key, value) =>
  client.query('INSERT INTO meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, String(value)]);

/** Replaces the app data with `data` (snapshots only when it carries them). */
function replaceAll(data) {
  return transaction(async (client) => {
    await client.query('TRUNCATE follow_ups, reminders, customers, settings');
    await insertFollowUps(client, data.followUps ?? []);
    await insertReminders(client, data.reminders ?? []);
    for (const [party, c] of Object.entries(data.customers ?? {})) await upsertCustomer(client, party, c);
    for (const [key, value] of Object.entries(data.settings ?? { autoReminders: false })) {
      await client.query('INSERT INTO settings (key, value) VALUES ($1, $2::jsonb)', [key, JSON.stringify(value)]);
    }
    if (data.snapshots) {
      await client.query('TRUNCATE snapshots');
      for (const snap of data.snapshots) await upsertSnapshot(client, snap);
    }
    await setMeta(client, 'data_version', VERSION);
    await setMeta(client, 'seeded_for', data.seededFor ?? monthKey(new Date()));
  });
}

function readLegacyJson() {
  try {
    return JSON.parse(fs.readFileSync(LEGACY_JSON_PATH, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') console.warn(`[db] ${LEGACY_JSON_PATH} is unreadable (${err.message}); ignoring it`);
    return null;
  }
}

async function readAll() {
  const [followUps, reminders, customers, settings, snapshots, entries] = await Promise.all([
    query('SELECT * FROM follow_ups'),
    query('SELECT * FROM reminders'),
    query('SELECT * FROM customers'),
    query('SELECT * FROM settings'),
    query('SELECT * FROM snapshots ORDER BY date'),
    query('SELECT * FROM entries'),
  ]);
  const optional = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== null && v !== undefined));
  return {
    followUps: followUps.rows.map((r) => ({
      id: r.id,
      party: r.party,
      note: r.note,
      dueDate: r.due_date,
      ptpAmount: r.ptp_amount,
      ptpMode: r.ptp_mode,
      status: r.status,
      createdAt: r.created_at,
      completedAt: r.completed_at,
    })),
    reminders: reminders.rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      party: r.party,
      billRef: r.bill_ref,
      amount: r.amount,
      to: r.recipients,
      message: r.message,
      channel: r.channel,
      ai: r.ai,
      status: r.status,
      sentAt: r.sent_at,
      source: r.source,
      waId: r.wa_message_id,
      deliveryStatus: r.delivery_status,
      deliveredAt: r.delivered_at,
      readAt: r.read_at,
      deliveryError: r.delivery_error,
    })),
    customers: Object.fromEntries(
      customers.rows.map((r) => [
        r.party,
        optional({
          stage: r.stage,
          manager: r.manager,
          contacts: r.contacts,
          autoReminder: r.auto_reminder,
          reminderEvery: r.reminder_every,
          paymentTermDays: r.payment_term_days,
          reminderType: r.reminder_type,
          reminderDays: r.reminder_days,
          autoReminderSince: r.auto_reminder_since,
          tallyState: r.tally_state,
          tallyError: r.tally_error,
          tallyHash: r.tally_hash,
        }),
      ]),
    ),
    settings: Object.fromEntries(settings.rows.map((r) => [r.key, r.value])),
    entries: entries.rows.map(entryFromRow),
    snapshots: snapshots.rows.map((r) => ({
      date: r.date,
      receivables: r.receivables,
      payables: r.payables,
      cashAndBank: r.cash_and_bank,
      net: r.net,
    })),
  };
}

async function load() {
  await connect();
  await ensureSchema();

  const meta = Object.fromEntries((await query('SELECT key, value FROM meta')).rows.map((r) => [r.key, r.value]));
  const current = monthKey(new Date());

  if (!config.demoData) {
    // A real company: start empty. Nothing is seeded, imported or refreshed, so nothing is ever replaced.
    if (!meta.data_version) {
      await replaceAll({ settings: { autoReminders: false }, snapshots: [] });
      console.log('[db] Started an empty database (DEMO_DATA=off)');
    }
    return readAll();
  }

  if (!meta.data_version) {
    // Empty database: bring the old JSON file across if there is one, else start with demo data.
    const legacy = readLegacyJson();
    if (legacy) {
      // Same rule as before: demo data belongs to the month and schema it was made for.
      const stale = legacy.version !== VERSION || legacy.seededFor !== current;
      await replaceAll(stale ? { ...seed(), snapshots: legacy.snapshots ?? [] } : legacy);
      console.log(`[db] Imported ${path.relative(ROOT, LEGACY_JSON_PATH)} into Postgres${stale ? ' (demo data refreshed for this month)' : ''}`);
    } else {
      await replaceAll(seed());
      console.log('[db] Seeded demo data into Postgres');
    }
  } else if (Number(meta.data_version) !== VERSION || meta.seeded_for !== current) {
    // Demo data is anchored to the month it was seeded in (and to this schema);
    // refresh it when a new month starts. Daily snapshots are kept.
    const { snapshots: _keep, ...fresh } = seed(); // daily snapshots stay as they are
    await replaceAll(fresh);
    console.log('[db] Demo data refreshed for this month');
  }

  await backfillDemoDelivery();
  await seedDemoEntries(meta);
  await seedDemoBankStatements(meta);
  return readAll();
}

/**
 * The demo history has no WhatsApp delivery details, so give those messages some: most read, some
 * delivered, a few failed. Chosen from the message id, so it is the same on every start. Only
 * `source = 'seed'` rows without a status are touched; real messages are never changed.
 */
async function backfillDemoDelivery() {
  const { rows } = await query(
    "SELECT id, sent_at FROM reminders WHERE source = 'seed' AND channel = 'WhatsApp' AND delivery_status IS NULL",
  );
  if (!rows.length) return;
  const now = Date.now();
  const updates = rows.map(({ id, sent_at }) => {
    const roll = hash(id) % 100;
    const status = roll < 68 ? 'read' : roll < 96 ? 'delivered' : 'failed';
    // Never later than now, so a message sent a minute ago is not "read" in the future.
    const delivered = new Date(Math.min(now, new Date(sent_at).getTime() + (5 + (hash(`${id}d`) % 55)) * 1000));
    const read = new Date(Math.min(now, delivered.getTime() + (1 + (hash(`${id}r`) % 240)) * 60_000));
    return {
      id,
      delivery_status: status,
      delivered_at: status === 'failed' ? null : delivered.toISOString(),
      read_at: status === 'read' ? read.toISOString() : null,
      delivery_error: status === 'failed' ? 'Message undeliverable: the number is not on WhatsApp' : null,
    };
  });
  await transaction((client) =>
    client.query(
      `UPDATE reminders r SET delivery_status = x.delivery_status, delivered_at = x.delivered_at::timestamptz,
                              read_at = x.read_at::timestamptz, delivery_error = x.delivery_error
       FROM jsonb_to_recordset($1::jsonb) AS x(id text, delivery_status text, delivered_at text, read_at text, delivery_error text)
       WHERE r.id = x.id`,
      [JSON.stringify(updates)],
    ),
  );
  console.log(`[db] Added demo WhatsApp delivery status to ${updates.length} demo messages`);
}

/** One row of the entries table as the app uses it. */
function entryFromRow(r) {
  return {
    id: r.id,
    kind: r.kind,
    date: r.entry_date,
    party: r.party,
    amount: r.amount,
    number: r.number,
    narration: r.narration,
    status: r.status,
    channel: r.channel,
    details: r.details ?? {},
    createdBy: r.created_by,
    createdAt: r.created_at,
    tallyId: r.tally_id ?? null,
    tallyError: r.tally_error ?? '',
    tallyAt: r.tally_at ?? null,
    tallyTries: Number(r.tally_tries) || 0,
  };
}

const insertEntry = (client, e) =>
  client.query(
    `INSERT INTO entries (id, kind, entry_date, party, amount, number, narration, status, channel, details, created_by, created_at, tally_id, tally_error, tally_at, tally_tries)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13, $14, $15, $16)`,
    [
      e.id, e.kind, e.date, e.party, e.amount, e.number, e.narration, e.status, e.channel, JSON.stringify(e.details ?? {}), e.createdBy, e.createdAt,
      e.tallyId ?? null, e.tallyError ?? '', e.tallyAt ?? null, e.tallyTries ?? 0,
    ],
  );

/**
 * Demo mode only, once per database: a few sample entries so the Create Entries screens are not empty.
 * They are saved like any other entry, so they can be edited or deleted and stay deleted.
 */
async function seedDemoEntries(meta) {
  if (!config.demoData || meta.entries_seeded) return;
  const { rows } = await query('SELECT count(*)::int AS n FROM entries');
  if (!rows[0].n) {
    const samples = demoEntries(new Date());
    await transaction(async (client) => {
      for (const e of samples) await insertEntry(client, e);
    });
    console.log(`[db] Added ${samples.length} sample entries (demo data)`);
  }
  await query("INSERT INTO meta (key, value) VALUES ('entries_seeded', '1') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value");
}

/** Demo mode only, once per database: the bank statements waiting in Banking To Tally. */
async function seedDemoBankStatements(meta) {
  if (!config.demoData || meta.bank_statements_seeded) return;
  const { rows } = await query("SELECT count(*)::int AS n FROM entries WHERE kind = 'bank-statements'");
  if (!rows[0].n) {
    const samples = demoBankStatements(new Date());
    await transaction(async (client) => {
      for (const e of samples) await insertEntry(client, e);
    });
    console.log(`[db] Added ${samples.length} sample bank statements (demo data)`);
  }
  await query("INSERT INTO meta (key, value) VALUES ('bank_statements_seeded', '1') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value");
}

let db = await load();

/** Closes the database connections (on shutdown). */
export const closeStore = closePool;

// ------------------------------------------------------------- follow-ups

export function listFollowUps() {
  return [...db.followUps].sort((a, b) => a.dueDate.localeCompare(b.dueDate));
}

export function pendingFollowUps() {
  return db.followUps.filter((f) => f.status === 'pending');
}

/** A task from "Add task": a dated follow-up with an optional promise to pay. */
export async function addFollowUp({ party, dueDate, note, ptpAmount }) {
  if (!party || typeof party !== 'string') throw new InvalidInput('party is required');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dueDate ?? '')) || Number.isNaN(Date.parse(dueDate))) throw new InvalidInput('Select a valid date');
  if (dueDate < dayKey(new Date())) throw new InvalidInput('The date cannot be in the past');
  const text = String(note ?? '').trim();
  if (!text) throw new InvalidInput('Task details are required');
  const amount = ptpAmount === null || ptpAmount === undefined || ptpAmount === '' ? null : Number(ptpAmount);
  if (amount !== null && (!Number.isFinite(amount) || amount <= 0)) throw new InvalidInput('Promise to pay must be a positive amount');
  const item = {
    id: `fu-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    party,
    note: text.slice(0, 500),
    dueDate,
    ptpAmount: amount,
    ptpMode: null,
    status: 'pending',
    createdAt: new Date().toISOString(),
    completedAt: null,
  };
  await transaction((client) => insertFollowUps(client, [item]));
  db.followUps.push(item);
  return item;
}

export async function completeFollowUp(id) {
  const item = db.followUps.find((f) => f.id === id);
  if (!item) return null;
  if (item.status !== 'done') {
    const completedAt = new Date().toISOString();
    await query("UPDATE follow_ups SET status = 'done', completed_at = $2 WHERE id = $1", [id, completedAt]);
    item.status = 'done';
    item.completedAt = completedAt;
  }
  return item;
}

// ---------------------------------------------------------------- entries

export function listEntries(kind) {
  return db.entries
    .filter((e) => !kind || e.kind === kind)
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
}

export const getEntry = (id) => db.entries.find((e) => e.id === id) ?? null;

/**
 * The next number of a series (such as DB-INV): one more than anything used so far, and never handed out
 * twice, not even after an entry is deleted (TallyPrime keeps the numbers of cancelled vouchers).
 */
export async function reserveNumber(prefix, floor = 0) {
  const { rows } = await query(
    `INSERT INTO meta (key, value) VALUES ($1, $2)
     ON CONFLICT (key) DO UPDATE SET value = (GREATEST(meta.value::bigint, $3::bigint) + 1)::text
     RETURNING value`,
    [`number_${prefix}`, String(floor + 1), floor],
  );
  return Number(rows[0].value);
}

/** The last number handed out in a series, or 0. Looking does not use one up. */
export async function lastNumber(prefix) {
  const { rows } = await query('SELECT value FROM meta WHERE key = $1', [`number_${prefix}`]);
  return Number(rows[0]?.value) || 0;
}

export async function addEntry(fields) {
  const entry = {
    id: `en-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    createdBy: 'DASHBOARD',
    createdAt: new Date().toISOString(),
    tallyId: null,
    tallyError: '',
    tallyAt: null,
    tallyTries: 0,
    ...fields,
  };
  await transaction((client) => insertEntry(client, entry));
  db.entries.push(entry);
  return entry;
}

/** Changes an entry; null when it does not exist. */
export async function updateEntry(id, changes) {
  const entry = db.entries.find((e) => e.id === id);
  if (!entry) return null;
  const next = { ...entry, ...changes };
  await query(
    `UPDATE entries SET entry_date = $2, party = $3, amount = $4, number = $5, narration = $6, status = $7, channel = $8, details = $9::jsonb,
       tally_id = $10, tally_error = $11, tally_at = $12, tally_tries = $13 WHERE id = $1`,
    [
      id, next.date, next.party, next.amount, next.number, next.narration, next.status, next.channel, JSON.stringify(next.details ?? {}),
      next.tallyId ?? null, next.tallyError ?? '', next.tallyAt ?? null, next.tallyTries ?? 0,
    ],
  );
  Object.assign(entry, next);
  return entry;
}

export async function deleteEntry(id) {
  const index = db.entries.findIndex((e) => e.id === id);
  if (index < 0) return false;
  await query('DELETE FROM entries WHERE id = $1', [id]);
  db.entries.splice(index, 1);
  return true;
}

// ------------------------------------------------- communication log

/** Everything sent to or logged for one customer, newest first. */
export function partyHistory(party) {
  return db.reminders.filter((r) => r.party === party).sort((a, b) => b.sentAt.localeCompare(a.sentAt));
}

export function listReminders() {
  return [...db.reminders].sort((a, b) => b.sentAt.localeCompare(a.sentAt));
}

/** Payment reminders sent this month (not invoices/receipts sent, nor calls logged). */
export function remindersThisMonth(now = new Date()) {
  const key = monthKey(now);
  return db.reminders.filter(
    (r) => (r.kind ?? 'reminder') === 'reminder' && r.channel !== 'Call' && monthKey(new Date(r.sentAt)) === key,
  );
}

function makeMessage({ party, billRef = '', amount = 0, channel = 'WhatsApp', kind = 'reminder', to = [], message = '', waId = null, source = 'user', deliveryStatus = null, deliveryError = null }) {
  return {
    id: `rm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    kind: MESSAGE_KINDS.includes(kind) ? kind : 'reminder',
    party: String(party),
    billRef: String(billRef ?? ''),
    amount: Number(amount) || 0,
    to: (Array.isArray(to) ? to : []).slice(0, 20).map((t) => String(t).slice(0, 80)),
    message: String(message ?? '').slice(0, 2000),
    channel: CHANNELS.includes(channel) ? channel : 'WhatsApp',
    ai: false,
    status: 'Sent',
    sentAt: new Date().toISOString(),
    source: source === 'auto' ? 'auto' : 'user',
    // Set only for messages sent through the WhatsApp API; WhatsApp then reports their progress.
    waId: waId ? String(waId) : null,
    deliveryStatus: waId ? 'sent' : deliveryStatus === 'failed' ? 'failed' : null,
    deliveredAt: null,
    readAt: null,
    deliveryError: deliveryStatus === 'failed' && !waId ? String(deliveryError ?? '').slice(0, 300) || null : null,
  };
}

/**
 * The newest WhatsApp message sent from the dashboard through the WhatsApp API for each document
 * (kind + customer + bill ref), so each row can show the ticks of what was sent from it.
 */
export function latestTrackedWhatsApp() {
  const latest = new Map();
  for (const r of db.reminders) {
    if (r.channel !== 'WhatsApp' || !r.waId) continue;
    const key = `${r.kind}|${r.party}|${r.billRef}`;
    if (!latest.has(key) || latest.get(key).sentAt < r.sentAt) latest.set(key, r);
  }
  return [...latest.values()].map(({ id, kind, party, billRef, to, channel, sentAt, deliveryStatus, deliveredAt, readAt, deliveryError }) => ({
    id,
    kind,
    party,
    billRef,
    to,
    channel,
    sentAt,
    deliveryStatus,
    deliveredAt,
    readAt,
    deliveryError,
  }));
}

const DELIVERY_RANK = { sent: 1, delivered: 2, read: 3 };

/**
 * Applies a status WhatsApp reported for a message: { waId, status, at, error }.
 * Returns null when no message has that id, else { entry, changed }. Statuses can arrive out of
 * order and more than once, so a message only ever moves forward (sent -> delivered -> read), and
 * "failed" is ignored once it has been delivered.
 */
export async function applyDeliveryStatus({ waId, status, at, error }) {
  const entry = db.reminders.find((r) => r.waId && r.waId === waId);
  if (!entry) return null;

  const time = at || new Date().toISOString();
  const next = {
    deliveryStatus: entry.deliveryStatus,
    deliveredAt: entry.deliveredAt,
    readAt: entry.readAt,
    deliveryError: entry.deliveryError,
  };
  if (status === 'delivered' || status === 'read') next.deliveredAt ??= time;
  if (status === 'read') next.readAt ??= time;
  if (status === 'failed') {
    if ((DELIVERY_RANK[entry.deliveryStatus] ?? 0) < DELIVERY_RANK.delivered) {
      next.deliveryStatus = 'failed';
      next.deliveryError = String(error || 'WhatsApp could not deliver this message').slice(0, 300);
    }
  } else if ((DELIVERY_RANK[status] ?? 0) > (DELIVERY_RANK[entry.deliveryStatus] ?? 0)) {
    next.deliveryStatus = status;
    next.deliveryError = null;
  }

  const changed = Object.keys(next).some((k) => next[k] !== entry[k]);
  if (changed) {
    await query('UPDATE reminders SET delivery_status = $2, delivered_at = $3, read_at = $4, delivery_error = $5 WHERE id = $1', [
      entry.id,
      next.deliveryStatus,
      next.deliveredAt,
      next.readAt,
      next.deliveryError,
    ]);
    Object.assign(entry, next);
  }
  return { entry, changed };
}

export async function logReminder(message) {
  const [entry] = await logReminders([message]);
  return entry;
}

export async function logReminders(messages) {
  const entries = messages.map(makeMessage);
  await transaction((client) => insertReminders(client, entries));
  db.reminders.push(...entries);
  return entries;
}

// ------------------------------------------------------ customers (CRM)

/** Account manager and CRM stage for a customer (stable defaults until changed). */
export function customerMeta(party) {
  const h = hash(party);
  const stored = db.customers[party] ?? {};
  return {
    manager: stored.manager ?? (config.demoData ? ACCOUNT_MANAGERS[h % ACCOUNT_MANAGERS.length] : ACCOUNT_MANAGERS[0]),
    stage: stored.stage ?? (config.demoData ? CRM_STAGES[(h >>> 3) % CRM_STAGES.length] : CRM_STAGES[0]),
  };
}

export async function updateCustomer(party, changes) {
  const next = { ...(db.customers[party] ?? {}) };
  if (changes.stage != null) {
    if (!CRM_STAGES.includes(changes.stage)) throw new InvalidInput(`Unknown stage "${changes.stage}"`);
    next.stage = changes.stage;
  }
  if (changes.manager != null) {
    if (!ACCOUNT_MANAGERS.includes(changes.manager)) throw new InvalidInput(`Unknown account manager "${changes.manager}"`);
    next.manager = changes.manager;
  }
  await transaction((client) => upsertCustomer(client, party, next));
  db.customers[party] = next;
  return customerMeta(party);
}

// ------------------------------------------- contacts & reminder settings

export const REMINDER_INTERVALS = [1, 3, 7, 15, 30];
/** frequency: every N days. datewise: on given days after the invoice date (so before it is due). */
export const REMINDER_TYPES = ['frequency', 'datewise'];
const DEFAULT_REMINDER_DAYS = [1, 20, 25];

/** Reminder days: whole days 1-365, no repeats, smallest first. */
function cleanReminderDays(value) {
  if (!Array.isArray(value) || value.length > 12) throw new InvalidInput('Use up to 12 reminder days');
  const days = value.map(Number);
  if (days.some((d) => !Number.isInteger(d) || d < 1 || d > 365)) throw new InvalidInput('Reminder days must be whole numbers from 1 to 365');
  return [...new Set(days)].sort((a, b) => a - b);
}
export const PAYMENT_TERMS = [7, 15, 30, 45, 60, 90];

/** Demo contacts (fictional numbers, reserved .example domain) until edited. */
function defaultContacts(party) {
  const h = hash(party);
  const mobile = (seed) => `${[9, 8, 7][seed % 3]}${String(seed % 1e9).padStart(9, '0')}`;
  const slug = party.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const contacts = [
    { id: `ct-${h.toString(36)}`, email: h % 4 ? `accounts@${slug}.example` : null, phone: mobile(h), whatsapp: mobile(h), primary: true },
  ];
  if (h % 5 === 0) {
    const h2 = hash(`${party}#2`);
    contacts.push({ id: `ct-${h2.toString(36)}`, email: null, phone: mobile(h2), whatsapp: null, primary: false });
  }
  return contacts;
}

function cleanContacts(list) {
  if (!Array.isArray(list)) throw new InvalidInput('contacts must be a list');
  if (list.length > 20) throw new InvalidInput('At most 20 contacts per customer');
  const digits = (v) => String(v ?? '').replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');
  const contacts = list.map((c, i) => {
    const email = String(c?.email ?? '').trim();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new InvalidInput(`"${email}" is not a valid email address`);
    const phone = digits(c?.phone);
    const whatsapp = digits(c?.whatsapp);
    for (const n of [phone, whatsapp]) {
      if (n && n.length !== 10) throw new InvalidInput(`Mobile numbers need 10 digits ("${n}" has ${n.length})`);
    }
    if (!email && !phone && !whatsapp) throw new InvalidInput('Each contact needs an email, phone or WhatsApp number');
    return {
      id: typeof c.id === 'string' && c.id ? c.id.slice(0, 40) : `ct-${Date.now().toString(36)}${i}`,
      email: email || null,
      phone: phone || null,
      whatsapp: whatsapp || null,
      primary: Boolean(c.primary),
    };
  });
  // Exactly one primary contact.
  const primary = Math.max(0, contacts.findIndex((c) => c.primary));
  contacts.forEach((c, i) => (c.primary = i === primary));
  return contacts;
}

/**
 * Whether automatic reminders are really on for a customer: turned on in Advanced settings (that is
 * what sets `autoReminderSince`), or on for everybody and not switched off for this customer.
 */
function autoReminderOn(stored) {
  if (stored.autoReminder === true) return Boolean(stored.autoReminderSince);
  if (stored.autoReminder === false) return false;
  return getSettings().autoReminders === true;
}

/** Contacts, reminder settings and account manager of a customer. */
export function customerProfile(party) {
  const stored = db.customers[party] ?? {};
  return {
    party,
    // Demo mode invents a contact for every customer; a real company has none until one is added.
    contacts: stored.contacts ?? (config.demoData ? defaultContacts(party) : []),
    autoReminder: autoReminderOn(stored),
    reminderEvery: stored.reminderEvery ?? 3,
    reminderType: stored.reminderType ?? 'frequency',
    reminderDays: stored.reminderDays ?? DEFAULT_REMINDER_DAYS,
    paymentTermDays: stored.paymentTermDays ?? null,
    manager: customerMeta(party).manager,
    managers: ACCOUNT_MANAGERS,
    reminderIntervals: REMINDER_INTERVALS,
    paymentTerms: PAYMENT_TERMS,
  };
}

/**
 * Auto-reminder settings of a customer, with `enabled`: true only when auto-reminders were turned
 * on for this customer in Advanced settings (or for everybody). Nobody is reminded by default.
 */
export function autoReminderSettings(party) {
  const profile = customerProfile(party);
  return { ...profile, enabled: profile.autoReminder };
}

export async function saveCustomerProfile(party, body = {}) {
  const next = { ...(db.customers[party] ?? {}) };
  if (body.contacts !== undefined) next.contacts = cleanContacts(body.contacts);
  // Contacts and the payment term are kept on the customer's ledger in TallyPrime too: mark them to be sent.
  const sendsToTally = body.contacts !== undefined || body.paymentTermDays !== undefined;
  if (body.autoReminder !== undefined) {
    next.autoReminder = Boolean(body.autoReminder);
    // Switched on now (or never dated before): the day it starts. Switched off: no start day.
    if (next.autoReminder && !next.autoReminderSince) next.autoReminderSince = dayKey(new Date());
    if (!next.autoReminder) next.autoReminderSince = null;
  }
  if (body.reminderEvery !== undefined) {
    if (!REMINDER_INTERVALS.includes(Number(body.reminderEvery))) throw new InvalidInput('Unsupported reminder interval');
    next.reminderEvery = Number(body.reminderEvery);
  }
  if (body.reminderType !== undefined) {
    if (!REMINDER_TYPES.includes(body.reminderType)) throw new InvalidInput('Unsupported reminder type');
    next.reminderType = body.reminderType;
  }
  if (body.reminderDays !== undefined) next.reminderDays = cleanReminderDays(body.reminderDays);
  if (body.paymentTermDays !== undefined) {
    const days = body.paymentTermDays === null || body.paymentTermDays === '' ? null : Number(body.paymentTermDays);
    if (days !== null && !PAYMENT_TERMS.includes(days)) throw new InvalidInput('Unsupported payment term');
    next.paymentTermDays = days;
  }
  if (body.manager !== undefined) {
    if (!ACCOUNT_MANAGERS.includes(body.manager)) throw new InvalidInput(`Unknown account manager "${body.manager}"`);
    next.manager = body.manager;
  }
  // The combination has to make sense, whichever fields were sent.
  const after = { ...customerProfile(party), ...next };
  if (after.autoReminder && after.reminderType === 'datewise' && !after.reminderDays.length) throw new InvalidInput('Add at least one reminder day');
  if (sendsToTally) next.tallyState = 'pending';
  await transaction((client) => upsertCustomer(client, party, next));
  db.customers[party] = next;
  return customerProfile(party);
}

/**
 * What the dashboard really holds for a customer and would write to TallyPrime: only contacts someone saved (never
 * the invented demo ones) and the payment term. Plus how the last send went.
 */
export function customerForTally(party) {
  const c = db.customers[party] ?? {};
  return { contacts: c.contacts ?? [], paymentTermDays: c.paymentTermDays ?? null, tallyState: c.tallyState ?? null, tallyError: c.tallyError ?? '', tallyHash: c.tallyHash ?? null };
}

/** Customers whose contacts or payment term are not in TallyPrime yet ('pending') or were refused ('error'). */
export function customersToSend() {
  return Object.entries(db.customers)
    .filter(([, c]) => c.tallyState === 'pending' || c.tallyState === 'error')
    .map(([party, c]) => ({ party, state: c.tallyState, error: c.tallyError ?? '' }));
}

/** Records how sending a customer's details to TallyPrime went. */
export async function setCustomerTally(party, { state, error = '', hash }) {
  const next = { ...(db.customers[party] ?? {}), tallyState: state, tallyError: error };
  if (hash !== undefined) next.tallyHash = hash;
  await transaction((client) => upsertCustomer(client, party, next));
  db.customers[party] = next;
}

// --------------------------------------------------------------- settings

export function getSettings() {
  return { autoReminders: false, ...db.settings };
}

export async function updateSettings(changes) {
  const next = { ...getSettings(), ...changes };
  await transaction(async (client) => {
    for (const [key, value] of Object.entries(next)) {
      await client.query(
        'INSERT INTO settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
        [key, JSON.stringify(value)],
      );
    }
  });
  db.settings = next;
  return getSettings();
}

// -------------------------------------------------------------- snapshots

/** Stores today's totals (one snapshot per day, the latest wins). */
export async function recordSnapshot(totals, now = new Date()) {
  const date = dayKey(now);
  const entry = { date, ...totals };
  const index = db.snapshots.findIndex((s) => s.date === date);
  const existing = index >= 0 ? db.snapshots[index] : null;
  if (existing && JSON.stringify(existing) === JSON.stringify(entry)) return existing;
  await transaction(async (client) => {
    await upsertSnapshot(client, entry);
    await client.query('DELETE FROM snapshots WHERE date NOT IN (SELECT date FROM snapshots ORDER BY date DESC LIMIT 400)');
  });
  if (index >= 0) db.snapshots[index] = entry;
  else db.snapshots.push(entry);
  db.snapshots = db.snapshots.slice(-400);
  return entry;
}

/** The latest snapshot taken on or before `days` days ago (within a 15-day window). */
export function snapshotDaysAgo(days, now = new Date()) {
  const target = startOfDay(new Date(now.getTime() - days * DAY_MS));
  const earliest = new Date(target.getTime() - 15 * DAY_MS);
  const candidates = db.snapshots.filter((s) => {
    const d = new Date(`${s.date}T00:00:00`);
    return d <= target && d >= earliest;
  });
  return candidates.sort((a, b) => b.date.localeCompare(a.date))[0] ?? null;
}
