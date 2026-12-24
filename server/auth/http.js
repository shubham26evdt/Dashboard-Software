// Sign-in in front of the API. Everything under /api needs a signed-in browser, except what has its own
// proof of who is calling (the Tally Connector's key, WhatsApp's signature) and the sign-in itself.
//
// A client's requests (and those of the client's users) are not answered here: they go to that client's own
// dashboard. Whoever manages the clients (see canManageClients) can look at a client's dashboard too: each
// browser tab names the client it is showing (X-Workspace), so one tab never changes what another writes to.

import crypto from 'node:crypto';
import express from 'express';
import { config } from '../config.js';
import { clientStatus, forward, restartClient, startClient, stopClient } from '../clients/instances.js';
import { ownKey } from '../agent/bridge.js';
import { teamRouter } from './team.js';

const COOKIE = `td_session_${config.port}`; // cookies are shared between ports, so each dashboard names its own
const WEBHOOK = '/whatsapp/webhook';
const OPEN = new Set(['/health', '/auth/me', '/auth/login', '/auth/logout']);
const NOT_SIGNED_IN = { error: 'Sign in to continue.', signedOut: true };
const REPLACED = { error: 'Another account signed in on this browser.', replaced: true };

const route = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/** A client's own dashboard (no sign-in of its own): only the main dashboard may ask it anything. */
export function mountClientGuard(app) {
  const expected = Buffer.from(config.hubSecret);
  app.use('/api', (req, res, next) => {
    const given = Buffer.from(req.get('x-hub-secret') || '');
    if (given.length === expected.length && crypto.timingSafeEqual(given, expected)) {
      // Set by the main dashboard for a user an admin added; absent for the client account itself.
      req.team = req.get('x-team-user') ? { userId: req.get('x-team-user'), type: req.get('x-team-type') || '' } : null;
      return next();
    }
    res.set('x-hub-refused', '1').status(403).json({ error: 'Not allowed' });
  });
}

/** With the sign-in switched off (AUTH=off) the screens still ask who is signed in. */
export function mountNoSignIn(app) {
  app.get('/api/auth/me', (_req, res) => res.json({ authEnabled: false, user: null, workspace: null }));
}

// ------------------------------------------------------------------ cookies

function readCookie(req) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const at = part.indexOf('=');
    if (part.slice(0, at).trim() === COOKIE) return part.slice(at + 1).trim();
  }
  return '';
}

/** `maxAgeSeconds` null = a browser-session cookie: the browser forgets it when it is closed, so the next visit asks for the sign-in. */
function setCookie(req, res, value, maxAgeSeconds) {
  const secure = req.secure || req.get('x-forwarded-proto') === 'https';
  const age = maxAgeSeconds === null ? '' : `; Max-Age=${maxAgeSeconds}`;
  res.setHeader('Set-Cookie', `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax${age}${secure ? '; Secure' : ''}`);
}

/** A change asked for by a page on another site is refused, even though the browser would send the cookie. */
function fromAnotherSite(req) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return false;
  const site = req.get('sec-fetch-site');
  if (site) return site !== 'same-origin' && site !== 'none';
  const origin = req.get('origin'); // browsers leave Sec-Fetch-Site out on plain http across a network
  if (!origin) return false;
  try {
    return new URL(origin).host !== (req.get('x-forwarded-host') || req.get('host'));
  } catch {
    return true;
  }
}

// ------------------------------------------------------- too many attempts

const WINDOW_MS = 5 * 60_000;
const attempts = new Map(); // key -> { count, since }

function blocked(key, limit) {
  const entry = attempts.get(key);
  return Boolean(entry && Date.now() - entry.since < WINDOW_MS && entry.count >= limit);
}

function failed(key) {
  if (attempts.size > 10_000) attempts.clear();
  const entry = attempts.get(key);
  if (!entry || Date.now() - entry.since >= WINDOW_MS) attempts.set(key, { count: 1, since: Date.now() });
  else entry.count += 1;
}

// ------------------------------------------------------------------ mounting

/**
 * Puts the sign-in in front of every /api route added after this call. Must come before the JSON body
 * parser: a client's request is passed on unread.
 */
export async function mountSignIn(app) {
  const accounts = await import('./accounts.js');
  const { hashPassword, verifyPassword } = await import('./passwords.js');
  await accounts.loadAccounts();
  const decoy = await hashPassword(crypto.randomUUID()); // so an unknown username takes as long as a wrong password

  // Open live-update streams per account, closed when its sessions are ended.
  const streams = new Map();
  accounts.onSessionsEnded((id) => {
    for (const res of streams.get(id) ?? []) res.destroy();
  });

  /**
   * The super admin's access to the books of this dashboard: none, or read-only while its admin allows it.
   * A live stream opened during support access is closed when that access runs out.
   */
  async function superTeam(ownerId, path, res) {
    const until = await accounts.supportUntil(ownerId);
    if (until && path === '/events') {
      const timer = setTimeout(() => res.destroy(), until - Date.now());
      res.on('close', () => clearTimeout(timer));
    }
    return { userId: 'superadmin', type: until ? 'support' : 'provider' };
  }

  const userView = (a) => ({
    username: a.username,
    name: a.name || a.username,
    role: a.role,
    access: a.role === 'user' ? a.access : 'admin',
    mustChangePassword: a.mustChange,
    canManageUsers: accounts.canManageUsers(a),
    canManageClients: accounts.canManageClients(a),
  });
  function me({ account }, req) {
    const viewing = accounts.canManageClients(account) ? accounts.getClient(req.get('x-workspace')) : null;
    return { authEnabled: true, user: userView(account), workspace: viewing ? { id: viewing.id, name: viewing.name } : null };
  }

  // The Tally Connector signs in with the same username and password as the dashboard, and is handed the connection
  // key of the Tally it belongs to. So every PC is set up the same way: the one address, and its own sign-in.
  app.post('/api/agent/login', express.json({ limit: '20kb' }), route(async (req, res) => {
    const username = String(req.body?.username ?? '').trim().toLowerCase();
    const password = String(req.body?.password ?? '');
    const who = `connector|${req.ip}|${username}`;
    if (blocked(who, 5) || blocked(`connector|${req.ip}`, 30)) return res.status(429).json({ error: 'Too many wrong attempts. Wait a few minutes and try again.' });

    const account = accounts.findByUsername(username);
    const right = await verifyPassword(password, account?.passwordHash ?? decoy);
    if (!account || !right) {
      failed(who);
      failed(`connector|${req.ip}`);
      return res.status(401).json({ error: 'Wrong username or password.' });
    }
    if (!accounts.mayUse(account)) return res.status(403).json({ error: 'This sign-in has not been switched on. Ask your administrator.' });
    if (account.mustChange) {
      return res.status(403).json({ error: 'Sign in to the dashboard in your browser once and choose your own password. Then connect again here.' });
    }
    attempts.delete(who);

    // Whose Tally is it? A client's own, for the client and for the people they gave Admin Rights; for this
    // dashboard's own Tally, its administrator (when it uses a connector and has no clients of its own).
    const owner = account.role === 'client' ? account : account.role === 'user' && account.access === 'admin' ? accounts.getClient(account.ownerId) : null;
    let key = owner ? accounts.prettyKey(owner.connectorKey) : '';
    if (!key && ['admin', 'superadmin'].includes(account.role) && !accounts.listClients().length) key = ownKey();
    if (!key) return res.status(403).json({ error: 'This sign-in has no TallyPrime to connect. Ask your administrator.' });
    res.json({ ok: true, key, name: account.name || account.username, username: account.username, business: owner?.name ?? null });
  }));

  // A client's Tally Connector: its key says whose dashboard it belongs to. Any other key is left for this
  // dashboard's own connector routes.
  app.use('/api/agent', (req, res, next) => {
    const key = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const client = accounts.clientByKey(key);
    if (client) return forward(client.id, req, res);
    if (!config.connector.enabled && accounts.listClients().length) {
      return setTimeout(() => res.status(401).json({ error: 'The connection key is wrong. Copy it again from the dashboard.' }), 400);
    }
    next();
  });

  app.use('/api', route(async (req, res, next) => {
    const path = req.path.replace(/\/+$/, '').toLowerCase() || '/'; // routes ignore case, so this does too
    if (path === WEBHOOK || path.startsWith('/agent/')) return next();
    if (fromAnotherSite(req)) return res.status(403).json({ error: 'Not allowed from another website.' });

    req.signedIn = accounts.sessionFor(readCookie(req));
    if (OPEN.has(path)) return next();
    if (!req.signedIn) return res.status(401).json(NOT_SIGNED_IN);
    // A browser holds one sign-in. A tab still showing an earlier account must not carry on as the newer one.
    const shown = req.get('x-signed-in-as');
    if (shown && shown !== req.signedIn.account.username) return res.status(401).json(REPLACED);

    const { account } = req.signedIn;
    if (account.mustChange && path !== '/auth/password') {
      return res.status(403).json({ error: 'Choose a new password first.', mustChangePassword: true });
    }
    if (path === '/events') {
      const open = streams.get(account.id) ?? new Set();
      res.sessionHash = req.signedIn.session.hash;
      streams.set(account.id, open.add(res));
      res.on('close', () => open.delete(res));
    }
    if (path.startsWith('/auth/') || path === '/admin' || path.startsWith('/admin/') || path === '/team' || path.startsWith('/team/')) return next();
    // What a user added by an admin may do is checked where the books are (auth/access.js).
    req.team = account.role === 'user' ? { userId: account.id, type: account.access } : null;
    if (account.role === 'client') return forward(account.id, req, res); // never anyone else's, whatever is asked
    if (account.role === 'user' && account.ownerId) return forward(account.ownerId, req, res);
    if (!accounts.canManageClients(account)) {
      // With a super admin, the administrator does not manage clients; the super admin never gets here.
      return next();
    }
    // The live-update stream cannot send headers, so it names the client in the address.
    const workspace = req.get('x-workspace') || (path === '/events' ? String(req.query.workspace ?? '') : '');
    if (workspace && !accounts.getClient(workspace)) return res.status(404).json({ error: 'That client no longer exists.', noSuchClient: true });
    // The super admin sees every client's books. This dashboard's own stay closed until its admin allows support.
    if (account.role === 'superadmin') req.team = workspace ? null : await superTeam('', path, res);
    if (!workspace) return next();
    return forward(workspace, req, res);
  }));

  const json = express.json({ limit: '20kb' });

  app.get('/api/auth/me', (req, res) => {
    // Each visit renews the cookie of a kept sign-in, so it lasts as long as the server keeps it.
    const kept = req.signedIn && accounts.cookieSeconds(req.signedIn.session);
    if (kept) setCookie(req, res, readCookie(req), kept);
    res.json(req.signedIn ? me(req.signedIn, req) : { authEnabled: true, user: null, workspace: null });
  });

  app.post('/api/auth/login', json, route(async (req, res) => {
    const username = String(req.body?.username ?? '').trim().toLowerCase();
    const password = String(req.body?.password ?? '');
    const who = `${req.ip}|${username}`;
    if (blocked(who, 5) || blocked(req.ip, 30)) return res.status(429).json({ error: 'Too many wrong attempts. Wait a few minutes and try again.' });

    const account = accounts.findByUsername(username);
    const right = await verifyPassword(password, account?.passwordHash ?? decoy);
    if (!account || !right) {
      failed(who);
      failed(req.ip);
      return res.status(401).json({ error: 'Wrong username or password.' });
    }
    if (!accounts.mayUse(account)) return res.status(403).json({ error: 'This sign-in has not been switched on. Ask your administrator.' });

    attempts.delete(who);
    const token = await accounts.createSession(account.id, req.body?.remember === true);
    await accounts.noteLogin(account);
    const made = accounts.sessionFor(token);
    setCookie(req, res, token, accounts.cookieSeconds(made.session));
    res.json(me(made, req));
  }));

  app.post('/api/auth/logout', route(async (req, res) => {
    if (req.signedIn) await accounts.endSession(req.signedIn.session);
    setCookie(req, res, '', 0);
    res.json({ ok: true });
  }));

  app.post('/api/auth/password', json, route(async (req, res) => {
    const { account, session } = req.signedIn;
    await accounts.changePassword(account, String(req.body?.current ?? ''), String(req.body?.next ?? ''), session.hash);
    res.json(me(accounts.sessionFor(readCookie(req)), req));
  }));

  // --------------------------------------------------------- users of a dashboard

  const listening = () => new Set([...streams.values()].flatMap((open) => [...open].map((res) => res.sessionHash)));
  app.use('/api/team', teamRouter(accounts, { listening }));

  // ------------------------------------------------- whoever manages the clients

  const admin = express.Router();
  admin.use((req, res, next) => (req.signedIn && accounts.canManageClients(req.signedIn.account) ? next() : res.status(403).json({ error: 'You do not manage the clients of this dashboard.' })));
  admin.use(json);

  const clientView = async (c) => ({
    id: c.id,
    name: c.name,
    username: c.username,
    active: c.active,
    passwordPending: c.mustChange,
    connectorKey: accounts.prettyKey(c.connectorKey),
    createdAt: c.createdAt,
    lastLoginAt: c.lastLoginAt,
    status: await clientStatus(c.id),
  });
  const notFound = (res) => res.status(404).json({ error: 'Client not found' });

  admin.get('/clients', route(async (_req, res) => {
    res.json({ clients: await Promise.all(accounts.listClients().map(clientView)) });
  }));

  admin.post('/clients', route(async (req, res) => {
    const client = await accounts.createClient(req.body ?? {});
    startClient(client);
    res.status(201).json(await clientView(client));
  }));

  admin.patch('/clients/:id', route(async (req, res) => {
    const client = await accounts.updateClient(req.params.id, req.body ?? {});
    if (!client) return notFound(res);
    res.json(await clientView(client));
  }));

  admin.post('/clients/:id/new-key', route(async (req, res) => {
    const client = await accounts.newConnectorKey(req.params.id);
    if (!client) return notFound(res);
    await restartClient(client);
    res.json(await clientView(client));
  }));

  admin.delete('/clients/:id', route(async (req, res) => {
    if (!accounts.getClient(req.params.id)) return notFound(res);
    await accounts.removeClient(req.params.id);
    await stopClient(req.params.id);
    res.json({ ok: true }); // its data folder is kept
  }));

  app.use('/api/admin', admin);

  return {
    startClients: () => accounts.listClients().forEach(startClient),
  };
}
