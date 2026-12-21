// Sign-in in front of the API. Everything under /api needs a signed-in browser, except what has its own
// proof of who is calling (the Tally Connector's key, WhatsApp's signature) and the sign-in itself.

import crypto from 'node:crypto';
import express from 'express';
import { config } from '../config.js';
import { teamRouter } from './team.js';

const COOKIE = `td_session_${config.port}`; // cookies are shared between ports, so each dashboard names its own
const WEBHOOK = '/whatsapp/webhook';
const OPEN = new Set(['/health', '/auth/me', '/auth/login', '/auth/logout']);
const NOT_SIGNED_IN = { error: 'Sign in to continue.', signedOut: true };

const route = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/** With the sign-in switched off (AUTH=off) the screens still ask who is signed in. */
export function mountNoSignIn(app) {
  app.get('/api/auth/me', (_req, res) => res.json({ authEnabled: false, user: null }));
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
 * Puts the sign-in in front of every /api route added after this call.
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
   * The super admin's access to the books: none, or read-only while the admin allows it.
   * A live stream opened during support access is closed when that access runs out.
   */
  async function superTeam(path, res) {
    const until = await accounts.supportUntil();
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
  });
  const me = ({ account }) => ({ authEnabled: true, user: userView(account) });

  app.use('/api', route(async (req, res, next) => {
    const path = req.path.replace(/\/+$/, '').toLowerCase() || '/'; // routes ignore case, so this does too
    if (path === WEBHOOK || path.startsWith('/agent/')) return next();
    if (fromAnotherSite(req)) return res.status(403).json({ error: 'Not allowed from another website.' });

    req.signedIn = accounts.sessionFor(readCookie(req));
    if (OPEN.has(path)) return next();
    if (!req.signedIn) return res.status(401).json(NOT_SIGNED_IN);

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
    if (path.startsWith('/auth/') || path === '/team' || path.startsWith('/team/')) return next();
    // What a user added by the admin may do is checked where the books are (auth/access.js).
    req.team = account.role === 'user' ? { userId: account.id, type: account.access } : null;
    if (account.role === 'superadmin') req.team = await superTeam(path, res);
    return next();
  }));

  const json = express.json({ limit: '20kb' });

  app.get('/api/auth/me', (req, res) => {
    res.json(req.signedIn ? me(req.signedIn) : { authEnabled: true, user: null });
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
    const token = await accounts.createSession(account.id);
    await accounts.noteLogin(account);
    setCookie(req, res, token, null);
    res.json(me(accounts.sessionFor(token)));
  }));

  app.post('/api/auth/logout', route(async (req, res) => {
    if (req.signedIn) await accounts.endSession(req.signedIn.session);
    setCookie(req, res, '', 0);
    res.json({ ok: true });
  }));

  app.post('/api/auth/password', json, route(async (req, res) => {
    const { account, session } = req.signedIn;
    await accounts.changePassword(account, String(req.body?.current ?? ''), String(req.body?.next ?? ''), session.hash);
    res.json(me(accounts.sessionFor(readCookie(req))));
  }));

  // --------------------------------------------------------- users of a dashboard

  const listening = () => new Set([...streams.values()].flatMap((open) => [...open].map((res) => res.sessionHash)));
  app.use('/api/team', teamRouter(accounts, { listening }));

}
