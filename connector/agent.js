// Tally Connector: runs on the PC where TallyPrime is open and links it to the dashboard.
//
//   node connector/agent.js        (the installed copy starts it by itself, hidden, when Windows starts)
//
// Two jobs in one process:
//   * lib/link.js  keeps the link to the dashboard and carries its requests to TallyPrime
//   * this file    serves the connector's window (ui/) on http://127.0.0.1:47600, for this PC only
//
// For IT staff and tests: TC_DASHBOARD_URL and TC_KEY fill in an empty setup; TC_TALLY_HOST, TC_TALLY_PORT,
// TC_UI_PORT and TC_HOME change the Tally address, the window's port and where settings are saved.

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOME, VERSION, cleanDashboardUrl, createStore, normaliseKey } from './lib/config.js';
import { createLink } from './lib/link.js';
import * as backup from './lib/backup.js';

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), 'ui');
const env = process.env;

const store = createStore();
const first = {};
if (!store.get().dashboardUrl && env.TC_DASHBOARD_URL) first.dashboardUrl = env.TC_DASHBOARD_URL;
if (!store.get().key && env.TC_KEY) first.key = env.TC_KEY;
if (env.TC_TALLY_HOST) first.tallyHost = env.TC_TALLY_HOST;
if (env.TC_TALLY_PORT) first.tallyPort = env.TC_TALLY_PORT;
if (env.TC_UI_PORT) first.uiPort = env.TC_UI_PORT;
if (Object.keys(first).length) store.set(first);

const link = createLink(store);
const port = store.get().uiPort;
const TOKEN = crypto.randomBytes(18).toString('hex'); // the window proves it is ours; a web page in a browser cannot

const TYPES = { '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.html': 'text/html; charset=utf-8' };
const sendJson = (res, status, data) => {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
};

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 20_000) {
        reject(new Error('Too much data'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        reject(new Error('That was not valid JSON'));
      }
    });
    req.on('error', reject);
  });
}

/** What the window shows. The key itself never leaves this program: the window only learns that one is saved. */
function view() {
  const cfg = store.get();
  const { key, ...settings } = cfg;
  return {
    version: VERSION,
    hasKey: Boolean(key),
    configured: Boolean(cfg.dashboardUrl && key),
    settings,
    tallyUrl: store.tallyUrl(),
    dashboard: link.state.dashboard,
    tally: link.state.tally,
    server: link.state.server,
    jobs: link.state.jobs,
    activity: link.state.activity,
    pcName: os.hostname(),
    drives: backup.listDrives(),
    backupRoot: backup.backupRoot(cfg.backupDrive),
    backingUp: [...backingUp],
    backups: Object.fromEntries(cfg.companies.map((c) => [c.name, backup.listBackups(backup.companyFolder(cfg.backupDrive, c.name)).slice(0, 5)])),
  };
}

// ------------------------------------------------------------- companies

const sameName = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const namesOf = (body) => (Array.isArray(body.names) ? body.names : [body.name]).map((n) => String(n ?? '').trim()).filter(Boolean);
const companyChanged = (before) => {
  const now = store.get().companies[0]?.name ?? '';
  if (now !== (before ?? '')) link.note(now ? `The dashboard now reads ${now}.` : 'No company added: the dashboard reads the company that is active in TallyPrime.');
};

/** Updates one added company (its path, its last backup). */
const patchCompany = (name, changes) => store.set({ companies: store.get().companies.map((c) => (sameName(c.name, name) ? { ...c, ...changes } : c)) });

// ---------------------------------------------------------------- backups

const backingUp = new Set();
async function runBackup(company) {
  if (backingUp.has(company.name)) return { ok: false, error: `The backup of ${company.name} is already running.` };
  backingUp.add(company.name);
  try {
    const { file, bytes } = await backup.backUp(company, store.get().backupDrive);
    patchCompany(company.name, { lastBackupAt: new Date().toISOString(), lastBackupError: '' });
    link.note(`Backed up ${company.name} (${(bytes / 1048576).toFixed(1)} MB) to ${file}.`);
    return { ok: true, file };
  } catch (err) {
    patchCompany(company.name, { lastBackupError: err.message });
    link.note(err.message, 'warn');
    return { ok: false, error: err.message };
  } finally {
    backingUp.delete(company.name);
  }
}

/** With Tally Backup on, each company with a path is backed up once a day. */
async function dailyBackups() {
  const cfg = store.get();
  if (!cfg.backup) return;
  for (const c of cfg.companies) {
    const age = c.lastBackupAt ? Date.now() - Date.parse(c.lastBackupAt) : Infinity;
    if (c.path && age >= 24 * 3_600_000) await runBackup(c);
  }
}

/** Shows the dashboard in the PC's own browser (TC_NO_BROWSER=1 keeps this quiet, for tests). */
function openDashboard(url) {
  if (!url || process.env.TC_NO_BROWSER) return false;
  const [command, args] = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try {
    spawn(command, args, { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
    return true;
  } catch {
    return false;
  }
}

const routes = {
  'GET /api/state': async () => [200, view()],

  // Connect: check the address and key against the dashboard, and save them only if they work.
  'POST /api/connect': async (body) => {
    const dashboardUrl = cleanDashboardUrl(body.dashboardUrl) || store.get().dashboardUrl;
    if (!dashboardUrl) return [400, { ok: false, error: 'Type the dashboard address, for example https://dashboard.example.com' }];

    // Normally the same username and password as the dashboard: the dashboard hands back this PC's key.
    let key = normaliseKey(body.key);
    let who = { accountName: '', accountUser: '' };
    if (!key && (body.username || body.password)) {
      if (!String(body.username ?? '').trim() || !body.password) return [400, { ok: false, error: 'Type your username and password.' }];
      const signedIn = await link.signIn(dashboardUrl, body.username, body.password);
      if (!signedIn.ok) return [200, signedIn];
      key = normaliseKey(signedIn.key);
      who = { accountName: signedIn.name ?? '', accountUser: signedIn.username ?? '' };
    }
    key = key || store.get().key;
    if (!key) return [400, { ok: false, error: 'Type your username and password (or paste a connection key).' }];
    const result = await link.testConnection(dashboardUrl, key);
    if (!result.ok) return [200, result];
    store.set({ dashboardUrl, key, ...who });
    link.note(`Connected to the dashboard at ${dashboardUrl}${who.accountUser ? ` as ${who.accountUser}` : ''}.`);
    // Once the details are in, the dashboard opens in the browser.
    const opened = openDashboard(dashboardUrl);
    return [200, { ok: true, company: result.company ?? null, opened }];
  },

  'POST /api/settings': async (body) => {
    const changes = {};
    for (const name of ['tallyHost', 'tallyPort', 'autoSync', 'intervalMinutes', 'reverseSync', 'zipSync', 'delayMs', 'backup', 'backupDrive']) if (name in body) changes[name] = body[name];
    if ('dashboardUrl' in body) changes.dashboardUrl = cleanDashboardUrl(body.dashboardUrl) || store.get().dashboardUrl;
    if (body.key) Object.assign(changes, { key: body.key, accountName: '', accountUser: '' });
    store.set(changes);
    return [200, { ok: true, state: view() }];
  },

  'POST /api/sync': async () => [200, await link.syncNow()],

  'POST /api/open-dashboard': async () => {
    const url = store.get().dashboardUrl;
    return url ? [200, { ok: openDashboard(url) }] : [400, { ok: false, error: 'Connect to the dashboard first.' }];
  },

  // Add Companies: from the companies open in TallyPrime. The first one in the list is the one the dashboard reads.
  'POST /api/companies/add': async (body) => {
    const before = store.get().companies[0]?.name;
    const open = link.state.tally.companies;
    const added = [...store.get().companies];
    for (const name of namesOf(body)) {
      const c = open.find((o) => sameName(o.name, name));
      if (!c) return [400, { ok: false, error: `${name} is not open in TallyPrime. Open it there first.` }];
      if (!added.some((a) => sameName(a.name, c.name))) added.push({ name: c.name, gstin: c.gstin });
    }
    store.set({ companies: added });
    companyChanged(before);
    return [200, { ok: true, state: view() }];
  },

  'POST /api/companies/remove': async (body) => {
    const before = store.get().companies[0]?.name;
    const names = namesOf(body);
    store.set({ companies: store.get().companies.filter((c) => !names.some((n) => sameName(n, c.name))) });
    companyChanged(before);
    return [200, { ok: true, state: view() }];
  },

  // "Sync this one": moves a company to the top, so the dashboard reads it from the next sync.
  'POST /api/companies/primary': async (body) => {
    const before = store.get().companies[0]?.name;
    const list = store.get().companies;
    const chosen = list.find((c) => sameName(c.name, body.name));
    if (!chosen) return [404, { ok: false, error: 'That company is not in the list.' }];
    store.set({ companies: [chosen, ...list.filter((c) => c !== chosen)] });
    companyChanged(before);
    return [200, { ok: true, state: view() }];
  },

  // Choose Path: Windows' folder dialog, for the company's TallyPrime data folder (used by Tally Backup).
  'POST /api/companies/path': async (body) => {
    const company = store.get().companies.find((c) => sameName(c.name, body.name));
    if (!company) return [404, { ok: false, error: 'Add the company first.' }];
    const folder = await backup.chooseFolder(company.name, company.path);
    if (!folder) return [200, { ok: false, cancelled: true }];
    patchCompany(company.name, { path: folder, lastBackupError: '' });
    const warning = backup.looksLikeCompany(folder) ? '' : 'This folder has no TallyPrime company file (Company.900 or Company.1800). Check that it is the right one.';
    return [200, { ok: true, path: folder, warning, state: view() }];
  },

  // Back up now: one company, or every company with a path.
  'POST /api/backup': async (body) => {
    const list = store.get().companies.filter((c) => (body.name ? sameName(c.name, body.name) : c.path));
    if (!list.length) return [200, { ok: false, error: body.name ? 'That company is not in the list.' : 'Choose the path of a company first (My Companies > Choose Path).' }];
    const results = [];
    for (const c of list) results.push({ name: c.name, ...(await runBackup(c)) });
    const failed = results.filter((r) => !r.ok);
    return [200, { ok: !failed.length, error: failed.map((f) => f.error).join(' '), results, state: view() }];
  },

  'POST /api/backup/open': async (body) => {
    const cfg = store.get();
    backup.openFolder(body.name ? backup.companyFolder(cfg.backupDrive, body.name) : backup.backupRoot(cfg.backupDrive));
    return [200, { ok: true }];
  },

  'POST /api/refresh': async () => {
    await link.checkTally(true);
    return [200, { ok: true }];
  },

  // Logout: forget the key (the address stays), so the window asks to connect again.
  'POST /api/logout': async () => {
    store.set({ key: '', accountName: '', accountUser: '' });
    link.note('Disconnected from the dashboard.');
    return [200, { ok: true }];
  },
};

const hostOk = (req) => new Set([`127.0.0.1:${port}`, `localhost:${port}`]).has(String(req.headers.host ?? '').toLowerCase());

const server = http.createServer(async (req, res) => {
  try {
    // Only this PC's own address works as the host: this stops a web page from reaching the window through a DNS trick.
    if (!hostOk(req)) return sendJson(res, 403, { error: 'Not allowed' });
    const { pathname } = new URL(req.url, 'http://localhost');

    if (req.method === 'GET' && pathname === '/') {
      const html = fs.readFileSync(path.join(UI, 'index.html'), 'utf8').replace('__TOKEN__', TOKEN);
      res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-store' });
      return res.end(html);
    }

    if (req.method === 'GET' && pathname.startsWith('/ui/')) {
      const file = path.join(UI, path.basename(pathname));
      if (path.basename(pathname) === 'index.html' || !fs.existsSync(file)) return sendJson(res, 404, { error: 'Not found' });
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
      return res.end(fs.readFileSync(file));
    }

    const handler = routes[`${req.method} ${pathname}`];
    if (!handler) return sendJson(res, 404, { error: 'Not found' });
    if (req.headers['x-ui-token'] !== TOKEN) return sendJson(res, 403, { error: 'Not allowed' });
    const [status, data] = await handler(req.method === 'POST' ? await readJson(req) : {});
    return sendJson(res, status, data);
  } catch (err) {
    return sendJson(res, 500, { error: err.message });
  }
});

server.once('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    // The port doubles as the "only one copy" lock.
    console.log(`The Tally Connector is already running (port ${port} is taken). Nothing to do.`);
    process.exit(0);
  }
  console.error(err);
  process.exit(1);
});

server.listen(port, '127.0.0.1', () => {
  console.log(`${new Date().toISOString()} [app] Tally Connector ${VERSION} started. Window: http://127.0.0.1:${port}  Settings: ${HOME}`);
  link.start();
  // The daily Tally Backup: looked at every 10 minutes, and a minute after starting.
  setTimeout(dailyBackups, 60_000).unref();
  setInterval(dailyBackups, 10 * 60_000).unref();
});

function shutdown() {
  link.stop();
  server.close();
  setTimeout(() => process.exit(0), 300).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
