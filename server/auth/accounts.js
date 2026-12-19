// Accounts (the administrator and one per client) and signed-in sessions. Kept in memory and written through
// to Postgres, like the rest of the app's data: this process is the only writer.
// Import this only after store/db.js has loaded, which creates the tables.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { InvalidInput } from '../store/db.js';
import { query } from '../store/pg.js';
import { hashPassword, randomCode, verifyPassword } from './passwords.js';

/** A sign-in ends when the browser is closed (see setCookie) and, if the browser stays open, after this long. */
export const SESSION_MS = 12 * 3_600_000;
const MIN_PASSWORD = 8;
/** Where the administrator's first password is left, until it is changed. */
export const PASSWORD_FILE = path.join(config.dataDir, 'admin-login.txt');

const accounts = new Map(); // id -> account
const sessions = new Map(); // hash of the cookie -> session

const fromRow = (r) => ({
  id: r.id,
  username: r.username,
  name: r.name,
  role: r.role,
  passwordHash: r.password_hash,
  active: r.active,
  mustChange: r.must_change,
  slot: r.slot,
  connectorKey: r.connector_key,
  createdAt: r.created_at,
  lastLoginAt: r.last_login_at,
});

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
export const normaliseKey = (key) => String(key ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export const prettyKey = (key) => String(key ?? '').replace(/(.{4})(?=.)/g, '$1-');

// ------------------------------------------------------------- validation

function cleanUsername(value) {
  const username = String(value ?? '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._@-]{2,59}$/.test(username)) {
    throw new InvalidInput('A username is 3 to 60 characters: letters, numbers, dot, dash, underscore or @ (an email address works).');
  }
  return username;
}

function cleanName(value) {
  const name = String(value ?? '').trim().replace(/\s+/g, ' ');
  if (!name || name.length > 80) throw new InvalidInput('Type the business name (up to 80 characters).');
  return name;
}

function cleanPassword(value) {
  const password = String(value ?? '');
  if (password.length < MIN_PASSWORD || password.length > 200) throw new InvalidInput(`A password is at least ${MIN_PASSWORD} characters.`);
  return password;
}

const usernameTaken = (username, exceptId) => [...accounts.values()].some((a) => a.username === username && a.id !== exceptId);

// ---------------------------------------------------------------- accounts

export const getAccount = (id) => accounts.get(id) ?? null;
export const findByUsername = (username) => {
  const wanted = String(username ?? '').trim().toLowerCase();
  return [...accounts.values()].find((a) => a.username === wanted) ?? null;
};
export const listClients = () => [...accounts.values()].filter((a) => a.role === 'client').sort((a, b) => a.name.localeCompare(b.name));
export const getClient = (id) => {
  const account = getAccount(id);
  return account?.role === 'client' ? account : null;
};

/** The client whose Tally Connector presents this key. */
export function clientByKey(given) {
  const key = Buffer.from(normaliseKey(given));
  return listClients().find((c) => c.connectorKey.length === key.length && crypto.timingSafeEqual(Buffer.from(c.connectorKey), key)) ?? null;
}

async function insert(account) {
  try {
    const { rows } = await query(
      `INSERT INTO accounts (id, username, name, role, password_hash, active, must_change, slot, connector_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
      [account.id, account.username, account.name, account.role, account.passwordHash, account.active, account.mustChange, account.slot ?? null, account.connectorKey ?? null],
    );
    const saved = fromRow(rows[0]);
    accounts.set(saved.id, saved);
    return saved;
  } catch (err) {
    if (err.code === '23505') throw new InvalidInput('That username is already used. Choose another.');
    throw err;
  }
}

async function save(account) {
  await query(
    `UPDATE accounts SET username = $2, name = $3, password_hash = $4, active = $5, must_change = $6, connector_key = $7, last_login_at = $8
     WHERE id = $1`,
    [account.id, account.username, account.name, account.passwordHash, account.active, account.mustChange, account.connectorKey ?? null, account.lastLoginAt ?? null],
  );
  accounts.set(account.id, account);
  return account;
}

// One client is created at a time, so two cannot be given the same ports.
let creating = Promise.resolve();

export function createClient({ name, username, password, active }) {
  const run = async () => {
    const fields = { name: cleanName(name), username: cleanUsername(username), password: cleanPassword(password) };
    if (usernameTaken(fields.username)) throw new InvalidInput('That username is already used. Choose another.');
    const used = new Set(listClients().map((c) => c.slot));
    let slot = 0;
    while (used.has(slot)) slot += 1;
    return insert({
      id: `cl-${crypto.randomBytes(6).toString('hex')}`,
      username: fields.username,
      name: fields.name,
      role: 'client',
      passwordHash: await hashPassword(fields.password),
      active: active === true,
      mustChange: true, // the client chooses their own at first sign-in
      slot,
      connectorKey: randomCode(16),
    });
  };
  const result = creating.then(run, run);
  creating = result.catch(() => {});
  return result;
}

/** `changes`: name, username, active, password (a new one, to be changed again by the client). */
export async function updateClient(id, changes = {}) {
  const client = getClient(id);
  if (!client) return null;
  const next = { ...client };
  if (changes.name !== undefined) next.name = cleanName(changes.name);
  if (changes.username !== undefined) {
    next.username = cleanUsername(changes.username);
    if (usernameTaken(next.username, id)) throw new InvalidInput('That username is already used. Choose another.');
  }
  if (changes.active !== undefined) next.active = changes.active === true;
  if (changes.password !== undefined) {
    next.passwordHash = await hashPassword(cleanPassword(changes.password));
    next.mustChange = true;
  }
  await save(next);
  if (changes.password !== undefined || !next.active) await endSessionsOf(id);
  return next;
}

export async function newConnectorKey(id) {
  const client = getClient(id);
  return client ? save({ ...client, connectorKey: randomCode(16) }) : null;
}

export async function removeClient(id) {
  if (!getClient(id)) return false;
  await endSessionsOf(id);
  await query('DELETE FROM accounts WHERE id = $1', [id]);
  accounts.delete(id);
  return true;
}

/** Sets a new password for the signed-in account; other browsers signed in to it are signed out. */
export async function changePassword(account, current, next, keepSessionHash) {
  if (!(await verifyPassword(current, account.passwordHash))) throw new InvalidInput('The current password is not right.');
  const password = cleanPassword(next);
  if (password === current) throw new InvalidInput('Choose a password that is different from the current one.');
  await save({ ...getAccount(account.id), passwordHash: await hashPassword(password), mustChange: false });
  await endSessionsOf(account.id, keepSessionHash);
  if (account.role === 'admin') fs.rmSync(PASSWORD_FILE, { force: true });
}

export const noteLogin = (account) => save({ ...getAccount(account.id), lastLoginAt: new Date().toISOString() });

// ---------------------------------------------------------------- sessions

export async function createSession(accountId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const session = { hash: sha256(token), accountId, expiresAt: new Date(Date.now() + SESSION_MS).toISOString() };
  await query('INSERT INTO sessions (token_hash, account_id, expires_at) VALUES ($1, $2, $3)', [session.hash, accountId, session.expiresAt]);
  sessions.set(session.hash, session);
  return token;
}

/** The signed-in account behind a cookie, or null. */
export function sessionFor(token) {
  if (!token) return null;
  const session = sessions.get(sha256(token));
  if (!session) return null;
  const account = accounts.get(session.accountId);
  if (!account || Date.parse(session.expiresAt) < Date.now() || (account.role === 'client' && !account.active)) return null;
  return { session, account };
}

export async function endSession(session) {
  await query('DELETE FROM sessions WHERE token_hash = $1', [session.hash]);
  sessions.delete(session.hash);
}

const endListeners = new Set();
/** `fn(accountId)` runs when an account's sessions are ended, so its open connections can be closed too. */
export const onSessionsEnded = (fn) => endListeners.add(fn);

async function endSessionsOf(accountId, exceptHash = '') {
  await query('DELETE FROM sessions WHERE account_id = $1 AND token_hash <> $2', [accountId, exceptHash]);
  for (const [hash, session] of sessions) if (session.accountId === accountId && hash !== exceptHash) sessions.delete(hash);
  if (!exceptHash) for (const fn of endListeners) fn(accountId);
}

// ----------------------------------------------------------------- start-up

/** Makes the administrator's account on the first start, and applies ADMIN_PASSWORD when it is set. */
async function ensureAdmin() {
  const { adminUsername, adminPassword, adminStartPassword } = config.auth;
  let admin = [...accounts.values()].find((a) => a.role === 'admin');
  if (adminPassword && adminPassword.length < MIN_PASSWORD) console.warn(`[auth] ADMIN_PASSWORD is shorter than ${MIN_PASSWORD} characters. Choose a longer one.`);
  // A starting password the administrator could not change later (too short) is ignored, and a random one is made instead.
  const startPassword = !adminPassword && adminStartPassword.length >= MIN_PASSWORD && adminStartPassword.length <= 200 ? adminStartPassword : '';
  if (adminStartPassword && !startPassword && !adminPassword) console.warn(`[auth] ADMIN_START_PASSWORD must be ${MIN_PASSWORD} to 200 characters. A random password is used instead.`);

  if (admin && adminPassword) {
    if (!(await verifyPassword(adminPassword, admin.passwordHash))) {
      admin = await save({ ...admin, passwordHash: await hashPassword(adminPassword), mustChange: false });
      await endSessionsOf(admin.id);
      console.log('[auth] The administrator password was set from ADMIN_PASSWORD.');
    }
    fs.rmSync(PASSWORD_FILE, { force: true });
    return;
  }
  // The starting password is still waiting for its first sign-in: keep it, and follow a correction made in .env.
  if (admin && startPassword && admin.mustChange) {
    if (!(await verifyPassword(startPassword, admin.passwordHash))) {
      admin = await save({ ...admin, passwordHash: await hashPassword(startPassword) });
      await endSessionsOf(admin.id);
      console.log('[auth] The administrator starting password was updated from ADMIN_START_PASSWORD.');
    }
    fs.rmSync(PASSWORD_FILE, { force: true });
    return;
  }
  // Already set up, and either a password was chosen or the first one is still there to be read.
  if (admin && (!admin.mustChange || fs.existsSync(PASSWORD_FILE))) return;

  const password = adminPassword || startPassword || prettyKey(randomCode(12));
  const passwordHash = await hashPassword(password);
  if (admin) await save({ ...admin, passwordHash });
  else {
    admin = await insert({
      id: 'admin',
      username: usernameTaken(adminUsername) ? 'administrator' : adminUsername,
      name: 'Administrator',
      role: 'admin',
      passwordHash,
      active: true,
      mustChange: !adminPassword,
    });
  }
  if (adminPassword || startPassword) {
    if (startPassword) console.log(`[auth] Administrator sign-in created with the starting password from ADMIN_START_PASSWORD (username ${admin.username}).`);
    return;
  }
  fs.mkdirSync(path.dirname(PASSWORD_FILE), { recursive: true });
  fs.writeFileSync(
    PASSWORD_FILE,
    `Administrator sign-in for the dashboard\r\n\r\n  Username: ${admin.username}\r\n  Password: ${password}\r\n\r\nYou are asked to choose your own password at the first sign-in; this file is then deleted.\r\n`,
  );
  console.log(`[auth] Administrator sign-in created. Username and password are in ${PASSWORD_FILE}`);
}

export async function loadAccounts() {
  for (const row of (await query('SELECT * FROM accounts')).rows) accounts.set(row.id, fromRow(row));
  // Also ends sign-ins made when they lasted longer than SESSION_MS (a week), so a shorter limit applies to everyone at once.
  await query('DELETE FROM sessions WHERE expires_at < now() OR expires_at > $1', [new Date(Date.now() + SESSION_MS + 60_000).toISOString()]);
  for (const r of (await query('SELECT * FROM sessions')).rows) {
    sessions.set(r.token_hash, { hash: r.token_hash, accountId: r.account_id, expiresAt: r.expires_at });
  }
  await ensureAdmin();
}
