// Postgres connection and schema for the app's own data (follow-ups, the
// communication log, customer contacts and CRM details, settings, daily
// totals). Accounting data stays in TallyPrime and is never copied here.

import pg from 'pg';
import { config } from '../config.js';

const { Pool, types } = pg;

// Hand values to the rest of the app in the shapes it already uses:
// timestamps as ISO strings, dates as "YYYY-MM-DD", numbers as numbers.
const parseTimestamp = types.getTypeParser(1184);
types.setTypeParser(1184, (v) => parseTimestamp(v).toISOString());
types.setTypeParser(1082, (v) => v);
types.setTypeParser(1700, (v) => parseFloat(v));
types.setTypeParser(20, (v) => Number(v));

const hiddenPassword = (url) => url.replace(/(\/\/[^:/@]+:)[^@]*@/, '$1•••@');

export const pool = new Pool({
  connectionString: config.databaseUrl,
  max: config.databasePoolSize,
  connectionTimeoutMillis: 5000,
});

// A dropped idle connection must not crash the process; the next query reconnects.
pool.on('error', (err) => console.warn(`[db] Postgres connection error: ${err.message}`));

export const query = (text, params) => pool.query(text, params);

/** Runs `fn(client)` inside a transaction. */
export async function transaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits for Postgres to accept connections (it may still be starting). */
export async function connect({ attempts = 30, delayMs = 1000 } = {}) {
  const target = hiddenPassword(config.databaseUrl);
  let last;
  for (let i = 0; i < attempts; i++) {
    try {
      await pool.query('SELECT 1');
      return;
    } catch (err) {
      last = err;
      // Wrong password or missing database will not fix themselves: fail at once.
      if (/^(28|3D)/.test(err.code ?? '')) break;
      if (i === 0) console.warn(`[db] Waiting for Postgres at ${target} …`);
      await sleep(delayMs);
    }
  }
  const hint =
    last?.code === '3D000'
      ? 'The database does not exist. Create it first, for example: CREATE DATABASE tally_dashboard;'
      : last?.code?.startsWith('28')
        ? 'Check the user name and password in DATABASE_URL.'
        : 'Start Postgres, or leave DATABASE_URL unset to use the built-in development database (npm run dev).';
  throw new Error(`Cannot connect to Postgres at ${target}: ${last?.message || last?.code || 'no response'}. ${hint}`);
}

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key   text PRIMARY KEY,
  value text NOT NULL
);

CREATE TABLE IF NOT EXISTS follow_ups (
  id           text PRIMARY KEY,
  party        text NOT NULL,
  note         text NOT NULL,
  due_date     date NOT NULL,
  ptp_amount   numeric,
  ptp_mode     text,
  status       text NOT NULL DEFAULT 'pending',
  created_at   timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE INDEX IF NOT EXISTS follow_ups_status_due ON follow_ups (status, due_date);
CREATE INDEX IF NOT EXISTS follow_ups_party ON follow_ups (party);

CREATE TABLE IF NOT EXISTS reminders (
  id         text PRIMARY KEY,
  kind       text NOT NULL DEFAULT 'reminder',
  party      text NOT NULL,
  bill_ref   text NOT NULL DEFAULT '',
  amount     numeric NOT NULL DEFAULT 0,
  recipients jsonb NOT NULL DEFAULT '[]',
  message    text NOT NULL DEFAULT '',
  channel    text NOT NULL,
  ai         boolean NOT NULL DEFAULT false,
  status     text NOT NULL DEFAULT 'Sent',
  sent_at    timestamptz NOT NULL,
  source     text NOT NULL DEFAULT 'user'
);
-- WhatsApp delivery tracking (Cloud API): the message id WhatsApp gave us and how far it got.
ALTER TABLE reminders ADD COLUMN IF NOT EXISTS wa_message_id   text;
ALTER TABLE reminders ADD COLUMN IF NOT EXISTS delivery_status text;
ALTER TABLE reminders ADD COLUMN IF NOT EXISTS delivered_at    timestamptz;
ALTER TABLE reminders ADD COLUMN IF NOT EXISTS read_at         timestamptz;
ALTER TABLE reminders ADD COLUMN IF NOT EXISTS delivery_error  text;
CREATE INDEX IF NOT EXISTS reminders_wa_message ON reminders (wa_message_id) WHERE wa_message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS reminders_party_sent ON reminders (party, sent_at DESC);
CREATE INDEX IF NOT EXISTS reminders_sent ON reminders (sent_at DESC);

CREATE TABLE IF NOT EXISTS customers (
  party             text PRIMARY KEY,
  stage             text,
  manager           text,
  contacts          jsonb,
  auto_reminder     boolean,
  reminder_every    integer,
  payment_term_days integer
);

-- Advanced reminder settings: how reminders are scheduled.
ALTER TABLE customers ADD COLUMN IF NOT EXISTS reminder_type  text;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS reminder_days  jsonb;
-- The day auto-reminders were switched on for the customer in Advanced settings. Reminders are only
-- sent for customers that have one (an "on" saved by an older version is not a decision to send).
ALTER TABLE customers ADD COLUMN IF NOT EXISTS auto_reminder_since date;
-- Contacts and payment terms are also written to the customer's ledger in TallyPrime. These say how that went:
-- state ('pending' = waiting to be sent, 'error' = TallyPrime refused, 'sent'), the reason, and a fingerprint of
-- what was last sent so the same details are not sent again.
ALTER TABLE customers ADD COLUMN IF NOT EXISTS tally_state text;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS tally_error text;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS tally_hash  text;

CREATE TABLE IF NOT EXISTS settings (
  key   text PRIMARY KEY,
  value jsonb NOT NULL
);

-- Entries made on the Create Entries screens (invoice, sales order, ledger, journal ...). Each is sent to
-- TallyPrime when it is saved; the status column says how far it got.
CREATE TABLE IF NOT EXISTS entries (
  id         text PRIMARY KEY,
  kind       text NOT NULL,
  entry_date date NOT NULL,
  party      text NOT NULL,
  amount     numeric NOT NULL DEFAULT 0,
  number     text NOT NULL DEFAULT '',
  narration  text NOT NULL DEFAULT '',
  status     text NOT NULL,
  channel    text NOT NULL DEFAULT 'manual',
  details    jsonb NOT NULL DEFAULT '{}',
  created_by text NOT NULL DEFAULT 'DASHBOARD',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS entries_kind_date ON entries (kind, entry_date DESC);

-- What happened when the entry was sent to TallyPrime: how Tally identifies it there, the last reason it
-- was refused or could not be reached, when it was accepted, and how many times it was tried.
ALTER TABLE entries ADD COLUMN IF NOT EXISTS tally_id    text;
ALTER TABLE entries ADD COLUMN IF NOT EXISTS tally_error text NOT NULL DEFAULT '';
ALTER TABLE entries ADD COLUMN IF NOT EXISTS tally_at    timestamptz;
ALTER TABLE entries ADD COLUMN IF NOT EXISTS tally_tries integer NOT NULL DEFAULT 0;

-- The transactions read out of an uploaded bank statement (one row per line of the statement). A person picks
-- the ledger each belongs to; posting turns it into a Payment, Receipt or Contra voucher in TallyPrime.
CREATE TABLE IF NOT EXISTS bank_lines (
  id           text PRIMARY KEY,
  statement_id text NOT NULL REFERENCES entries (id) ON DELETE CASCADE,
  line_no      integer NOT NULL,
  txn_date     date NOT NULL,
  narration    text NOT NULL DEFAULT '',
  ref          text NOT NULL DEFAULT '',
  debit        numeric NOT NULL DEFAULT 0,
  credit       numeric NOT NULL DEFAULT 0,
  balance      numeric,
  fingerprint  text NOT NULL DEFAULT '',
  ledger       text NOT NULL DEFAULT '',
  invoices     jsonb NOT NULL DEFAULT '[]',
  status       text NOT NULL DEFAULT 'new',
  skip_reason  text NOT NULL DEFAULT '',
  number       text NOT NULL DEFAULT '',
  tally_id     text,
  tally_error  text NOT NULL DEFAULT '',
  tally_at     timestamptz,
  tally_tries  integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS bank_lines_statement ON bank_lines (statement_id, line_no);

-- What was learned from lines that were posted: the words of a payee -> the ledger it belongs to.
CREATE TABLE IF NOT EXISTS bank_rules (
  key        text PRIMARY KEY,
  ledger     text NOT NULL,
  uses       integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS snapshots (
  date          date PRIMARY KEY,
  receivables   numeric NOT NULL,
  payables      numeric NOT NULL,
  cash_and_bank numeric NOT NULL,
  net           numeric NOT NULL
);

-- Who can sign in: the administrator, and one account per client. A client's books are not in this database:
-- each client has a dashboard and database of its own (see server/clients/instances.js).
CREATE TABLE IF NOT EXISTS accounts (
  id            text PRIMARY KEY,
  username      text NOT NULL UNIQUE,
  name          text NOT NULL,
  role          text NOT NULL,                  -- 'admin' or 'client'
  password_hash text NOT NULL,
  active        boolean NOT NULL DEFAULT false, -- may this account sign in?
  must_change   boolean NOT NULL DEFAULT false, -- ask for a new password at the next sign-in
  slot          integer UNIQUE,                 -- client only: decides the ports of its dashboard
  connector_key text UNIQUE,                    -- client only: what its Tally Connector presents
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz
);

-- Users the admin adds (role 'user'): their access type, and whose dashboard they belong to ('' = this one,
-- otherwise a client account's id). The super admin has role 'superadmin'.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS access   text NOT NULL DEFAULT '';
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS owner_id text NOT NULL DEFAULT '';
-- A database from while there were no client accounts has lost these two.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS slot          integer UNIQUE;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS connector_key text UNIQUE;

-- Signed-in browsers. Only a hash of the cookie is kept.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  account_id text NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
-- "Keep me signed in": such a sign-in lasts days, renewed each time it is used.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS remember boolean NOT NULL DEFAULT false;

-- What each access type may do, which users are assigned to which Tally groups, and the admin's own groups of
-- customers. Kept apart from the settings table, which the demo data replaces every month.
CREATE TABLE IF NOT EXISTS access_config (
  key   text PRIMARY KEY,
  value jsonb NOT NULL
);
`;

export const ensureSchema = () => pool.query(SCHEMA);

export const closePool = () => pool.end().catch(() => {});
