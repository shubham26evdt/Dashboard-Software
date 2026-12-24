// Accounts (the super admin, the administrator, one per client, and the users they add) and signed-in sessions.
// Kept in memory and written through to Postgres, like the rest of the app's data: this process is the only writer.
// Import this only after store/db.js has loaded, which creates the tables.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { InvalidInput } from '../store/db.js';
import { query } from '../store/pg.js';
import { ACCESS_TYPES } from '../shared/permissions.js';
import { hashPassword, randomCode, verifyPassword } from './passwords.js';

/** A sign-in ends when the browser is closed (see setCookie) and, if the browser stays open, after this long. */
export const SESSION_MS = 12 * 3_600_000;
/** "Keep me signed in on this device": it lasts this long without being used, and each visit renews it. 0 = off. */
export const REMEMBER_MS = Math.round(config.auth.rememberDays * 24 * 3_600_000);
const MIN_PASSWORD = 8;
/** Users an admin may add, until the super admin says otherwise (no limit when there is no super admin). */
const DEFAULT_SLOTS = 5;
/** A signed-in browser counts as a device in use when it was heard from this recently, or is still listening. */
const ACTIVE_MS = 5 * 60_000;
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
  access: r.access,
  ownerId: r.owner_id,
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
      `INSERT INTO accounts (id, username, name, role, password_hash, active, must_change, slot, connector_key, access, owner_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
      [account.id, account.username, account.name, account.role, account.passwordHash, account.active, account.mustChange, account.slot ?? null, account.connectorKey ?? null, account.access ?? '', account.ownerId ?? ''],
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
    `UPDATE accounts SET username = $2, name = $3, password_hash = $4, active = $5, must_change = $6, connector_key = $7, last_login_at = $8, access = $9
     WHERE id = $1`,
    [account.id, account.username, account.name, account.passwordHash, account.active, account.mustChange, account.connectorKey ?? null, account.lastLoginAt ?? null, account.access ?? ''],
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
  if (changes.password !== undefined) await noteReset(id);
  if (changes.password !== undefined || !next.active) await endSessionsOf(id);
  return next;
}

export async function newConnectorKey(id) {
  const client = getClient(id);
  return client ? save({ ...client, connectorKey: randomCode(16) }) : null;
}

export async function removeClient(id) {
  if (!getClient(id)) return false;
  for (const user of listUsers(id)) await removeUser(user.id, id);
  await endSessionsOf(id);
  await query('DELETE FROM accounts WHERE id = $1', [id]);
  accounts.delete(id);
  return true;
}

// ------------------------------------------------------------------- users
// People an admin adds. `ownerId` says whose dashboard they use: '' for this one, or a client account's id.

export const listUsers = (ownerId = '') =>
  [...accounts.values()].filter((a) => a.role === 'user' && a.ownerId === ownerId).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
export const getUser = (id, ownerId = '') => {
  const account = getAccount(id);
  return account?.role === 'user' && account.ownerId === ownerId ? account : null;
};
export const adminAccount = () => [...accounts.values()].find((a) => a.role === 'admin') ?? null;
export const superAccount = () => [...accounts.values()].find((a) => a.role === 'superadmin') ?? null;

/** The Clients screen belongs to the super admin; with none set up, to the administrator as before. */
export const canManageClients = (account) => account.role === 'superadmin' || (account.role === 'admin' && !superAccount());
export const canManageUsers = (account) => ['superadmin', 'admin', 'client'].includes(account.role) || (account.role === 'user' && account.access === 'admin');

function cleanUserName(value) {
  const name = String(value ?? '').trim().replace(/\s+/g, ' ');
  if (name.length > 80) throw new InvalidInput('A name is up to 80 characters.');
  return name;
}

function cleanAccess(value) {
  if (!ACCESS_TYPES.some((t) => t.id === value)) throw new InvalidInput('Choose what this user may do.');
  return value;
}

export function createUser(ownerId, { email, name, access, password }) {
  const run = async () => {
    const fields = { username: cleanUsername(email), name: cleanUserName(name), access: cleanAccess(access), password: cleanPassword(password) };
    if (usernameTaken(fields.username)) throw new InvalidInput('That email is already used. Choose another.');
    const limit = await slotLimit(ownerId);
    if (limit !== null && listUsers(ownerId).length >= limit) throw new InvalidInput(`All ${limit} user slots are in use. Ask your provider for more.`);
    return insert({
      id: `us-${crypto.randomBytes(6).toString('hex')}`,
      username: fields.username,
      name: fields.name,
      role: 'user',
      access: fields.access,
      ownerId,
      passwordHash: await hashPassword(fields.password),
      active: true,
      mustChange: true, // the user chooses their own at first sign-in
    });
  };
  const result = creating.then(run, run); // one at a time, so two cannot take the last slot
  creating = result.catch(() => {});
  return result;
}

/** `changes`: email, name, access, active, password (a new one, to be changed again by the user). */
export async function updateUser(id, ownerId, changes = {}) {
  const user = getUser(id, ownerId);
  if (!user) return null;
  const next = { ...user };
  if (changes.email !== undefined) {
    next.username = cleanUsername(changes.email);
    if (usernameTaken(next.username, id)) throw new InvalidInput('That email is already used. Choose another.');
  }
  if (changes.name !== undefined) next.name = cleanUserName(changes.name);
  if (changes.access !== undefined) next.access = cleanAccess(changes.access);
  if (changes.active !== undefined) next.active = changes.active === true;
  if (changes.password !== undefined && changes.password !== '') {
    next.passwordHash = await hashPassword(cleanPassword(changes.password));
    next.mustChange = true;
  }
  await save(next);
  // A new password, being switched off, or a different access type all start from a fresh sign-in.
  if (next.passwordHash !== user.passwordHash || !next.active || next.access !== user.access) await endSessionsOf(id);
  return next;
}

export async function removeUser(id, ownerId) {
  if (!getUser(id, ownerId)) return false;
  await endSessionsOf(id);
  await query('DELETE FROM accounts WHERE id = $1', [id]);
  accounts.delete(id);
  return true;
}

/** The super admin helping an administrator who cannot sign in: a new password, to be changed at the next sign-in. */
export async function resetAdminPassword(password) {
  const admin = adminAccount();
  await save({ ...admin, passwordHash: await hashPassword(cleanPassword(password)), mustChange: true });
  await setMeta('admin_reset', 'yes'); // so the starting password in .env does not come back at the next start
  await noteReset('');
  await endSessionsOf(admin.id);
}

// ------------------------------------------------------------------- slots

const getMeta = async (key) => (await query('SELECT value FROM meta WHERE key = $1', [key])).rows[0]?.value ?? null;
const setMeta = (key, value) => query('INSERT INTO meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, String(value)]);

/** How many users may be added to a dashboard, or null for no limit. */
export async function slotLimit(ownerId = '') {
  if (!superAccount()) return null;
  const saved = await getMeta(`user_slots:${ownerId}`);
  return saved === null ? DEFAULT_SLOTS : Number(saved);
}

export async function setSlotLimit(ownerId, limit) {
  const n = Number(limit);
  if (!Number.isInteger(n) || n < 0 || n > 500) throw new InvalidInput('The number of user slots is a whole number from 0 to 500.');
  await setMeta(`user_slots:${ownerId}`, n);
}

// ---------------------------------------------------------- support access

// The super admin runs the product, not the business: they see a dashboard's books only while its owner has
// switched support access on, read-only, and it switches itself off again.
export const SUPPORT_HOURS = 24;

/** When support access to a dashboard ends (a time in ms), or 0 when it is off. */
export async function supportUntil(ownerId = '') {
  const until = Number(await getMeta(`support_until:${ownerId}`)) || 0;
  return until > Date.now() ? until : 0;
}

export async function setSupport(ownerId, on) {
  await setMeta(`support_until:${ownerId}`, on ? Date.now() + SUPPORT_HOURS * 3_600_000 : 0);
  // The super admin's open live stream carries the old access: close it, so it comes back with the new one.
  const boss = superAccount();
  if (boss) for (const fn of endListeners) fn(boss.id);
}

/** When the super admin last gave the owner a new password, until the owner has seen it. */
export const resetNotice = async (ownerId = '') => Number(await getMeta(`password_reset:${ownerId}`)) || 0;
export const clearResetNotice = (ownerId = '') => setMeta(`password_reset:${ownerId}`, 0);
const noteReset = async (ownerId) => superAccount() && setMeta(`password_reset:${ownerId}`, Date.now());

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

export async function createSession(accountId, remember = false) {
  const token = crypto.randomBytes(32).toString('base64url');
  remember = remember === true && REMEMBER_MS > 0;
  const session = { hash: sha256(token), accountId, remember, expiresAt: new Date(Date.now() + (remember ? REMEMBER_MS : SESSION_MS)).toISOString(), lastSeen: Date.now() };
  await query('INSERT INTO sessions (token_hash, account_id, expires_at, remember) VALUES ($1, $2, $3, $4)', [session.hash, accountId, session.expiresAt, remember]);
  sessions.set(session.hash, session);
  return token;
}

/** The signed-in account behind a cookie, or null. */
export function sessionFor(token) {
  if (!token) return null;
  const session = sessions.get(sha256(token));
  if (!session) return null;
  const account = accounts.get(session.accountId);
  if (!account || Date.parse(session.expiresAt) < Date.now() || !mayUse(account)) return null;
  session.lastSeen = Date.now();
  // A kept sign-in is renewed by use (at most once in a while, to spare the database).
  if (session.remember && REMEMBER_MS > 0 && Date.parse(session.expiresAt) - Date.now() < REMEMBER_MS - Math.min(3_600_000, REMEMBER_MS / 10)) {
    session.expiresAt = new Date(Date.now() + REMEMBER_MS).toISOString();
    query('UPDATE sessions SET expires_at = $2 WHERE token_hash = $1', [session.hash, session.expiresAt]).catch(() => {});
  }
  return { session, account };
}

/** How long the browser should keep the cookie of this sign-in, in seconds; null = until the browser is closed. */
export const cookieSeconds = (session) => (session.remember && REMEMBER_MS > 0 ? Math.round(REMEMBER_MS / 1000) : null);

/** Whether an account may be signed in: switched on, and (for a client's user) the client too. */
export function mayUse(account) {
  if (account.role === 'admin' || account.role === 'superadmin') return true;
  if (!account.active) return false;
  return account.role !== 'user' || !account.ownerId || Boolean(getClient(account.ownerId)?.active);
}

/** How many browsers are signed in to an account and in use now. `listening` holds the sessions with an open live stream. */
export function devicesOf(accountId, listening = new Set()) {
  const now = Date.now();
  return [...sessions.values()].filter((s) => s.accountId === accountId && Date.parse(s.expiresAt) > now && (listening.has(s.hash) || now - (s.lastSeen ?? 0) < ACTIVE_MS)).length;
}

export async function endSession(session) {
  await query('DELETE FROM sessions WHERE token_hash = $1', [session.hash]);
  sessions.delete(session.hash);
}

const endListeners = new Set();
/** `fn(accountId)` runs when an account's sessions are ended, so its open connections can be closed too. */
export const onSessionsEnded = (fn) => endListeners.add(fn);

export async function endSessionsOf(accountId, exceptHash = '') {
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
  if (admin && (await getMeta('admin_reset'))) return; // the super admin set this password: leave it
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

/**
 * Makes (or updates) the super admin when a password for one is configured. That password only gets them in once:
 * they choose their own at the first sign-in, and it stays until a different one is configured.
 */
async function ensureSuperAdmin() {
  const { superUsername, superPassword, superPasswordHash } = config.auth;
  const hashed = /^scrypt\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/.test(superPasswordHash) ? superPasswordHash : '';
  if (superPasswordHash && !hashed) console.warn('[auth] SUPER_ADMIN_PASSWORD_HASH is not a password hash; it is ignored.');
  if (superPassword && superPassword.length < MIN_PASSWORD) console.warn(`[auth] SUPER_ADMIN_PASSWORD must be at least ${MIN_PASSWORD} characters; it is ignored.`);
  const plain = superPassword.length >= MIN_PASSWORD ? superPassword : '';
  if (!plain && !hashed) return;

  const existing = superAccount();
  // What was configured the last time it was applied (a hash), to tell a new setting from the same one.
  const applied = await getMeta('super_hash');
  const same = plain ? await verifyPassword(plain, applied ?? existing?.passwordHash) : hashed === applied;
  if (!plain) await setMeta('super_hash', hashed);
  else if (!same || !applied) await setMeta('super_hash', await hashPassword(plain));

  if (!existing) {
    const username = usernameTaken(superUsername) ? `${superUsername}.support` : superUsername;
    await insert({ id: 'superadmin', username, name: 'Super admin', role: 'superadmin', passwordHash: plain ? await hashPassword(plain) : hashed, active: true, mustChange: true });
    console.log(`[auth] Super admin sign-in created (username ${username}).`);
  } else if (!same) {
    await save({ ...existing, passwordHash: plain ? await hashPassword(plain) : hashed, mustChange: true });
    await endSessionsOf(existing.id);
    console.log('[auth] The super admin password was set from the settings.');
  } else if (!existing.mustChange && (plain ? await verifyPassword(plain, existing.passwordHash) : existing.passwordHash === hashed)) {
    // Still on the configured password (set up before it had to be changed).
    await save({ ...existing, mustChange: true });
  }
}

export async function loadAccounts() {
  for (const row of (await query('SELECT * FROM accounts')).rows) accounts.set(row.id, fromRow(row));
  // Ends what has run out, and any ordinary sign-in made when those lasted longer than SESSION_MS.
  await query('DELETE FROM sessions WHERE expires_at < now() OR (NOT remember AND expires_at > $1)', [new Date(Date.now() + SESSION_MS + 60_000).toISOString()]);
  for (const r of (await query('SELECT * FROM sessions')).rows) {
    sessions.set(r.token_hash, { hash: r.token_hash, accountId: r.account_id, remember: r.remember === true && REMEMBER_MS > 0, expiresAt: r.expires_at });
  }
  await ensureAdmin();
  await ensureSuperAdmin();
}
