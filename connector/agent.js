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

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOME, VERSION, cleanDashboardUrl, createStore, normaliseKey } from './lib/config.js';
import { createLink } from './lib/link.js';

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

const TYPES = { '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.html': 'text/html; charset=utf-8' };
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
  };
}

const routes = {
  'GET /api/state': async () => [200, view()],

  // Connect: check the address and key against the dashboard, and save them only if they work.
  'POST /api/connect': async (body) => {
    const dashboardUrl = cleanDashboardUrl(body.dashboardUrl);
    const key = normaliseKey(body.key) || store.get().key;
    if (!dashboardUrl) return [400, { ok: false, error: 'Type the dashboard address, for example http://192.168.1.10:4000' }];
    if (!key) return [400, { ok: false, error: 'Paste the connection key shown by the dashboard.' }];
    const result = await link.testConnection(dashboardUrl, key);
    if (!result.ok) return [200, result];
    store.set({ dashboardUrl, key });
    link.note(`Connected to the dashboard at ${dashboardUrl}.`);
    return [200, { ok: true, company: result.company ?? null }];
  },

  'POST /api/settings': async (body) => {
    const changes = {};
    for (const name of ['tallyHost', 'tallyPort', 'autoSync', 'intervalMinutes', 'reverseSync']) if (name in body) changes[name] = body[name];
    if ('dashboardUrl' in body) changes.dashboardUrl = cleanDashboardUrl(body.dashboardUrl) || store.get().dashboardUrl;
    if (body.key) changes.key = body.key;
    store.set(changes);
    return [200, { ok: true, state: view() }];
  },

  'POST /api/sync': async () => [200, await link.syncNow()],

  'POST /api/refresh': async () => {
    await link.checkTally(true);
    return [200, { ok: true }];
  },

  // Logout: forget the key (the address stays), so the window asks to connect again.
  'POST /api/logout': async () => {
    store.set({ key: '' });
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
});

function shutdown() {
  link.stop();
  server.close();
  setTimeout(() => process.exit(0), 300).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
