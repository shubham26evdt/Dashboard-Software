// One dashboard for each client. A client's books must never be mixed with another's, so each client gets a
// copy of the dashboard of their own: its own process, database folder (<data>/clients/<id>) and Tally
// Connector key. It listens only on this PC and answers only what the main dashboard passes on to it after
// checking who is asking.

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../config.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'run-all.js');
/** Proves to a client's dashboard that a request comes from this one. New on every start. */
const HUB_SECRET = crypto.randomBytes(24).toString('hex');
const LOG_LIMIT = 5 * 1024 * 1024;

const running = new Map(); // client id -> { child, port, timer, delay, stopping }

export const clientDir = (id) => path.join(config.dataDir, 'clients', id);
const portOf = (client) => config.clients.portBase + client.slot * 3;

function openLog(dir) {
  const file = path.join(dir, 'dashboard.log');
  try {
    if (fs.statSync(file).size > LOG_LIMIT) fs.renameSync(file, `${file}.old`);
  } catch {
    /* no log yet */
  }
  return fs.openSync(file, 'a');
}

function launch(client, instance) {
  const dir = clientDir(client.id);
  fs.mkdirSync(dir, { recursive: true });
  const env = {
    ...process.env,
    PORT: String(instance.port),
    DEV_DB_PORT: String(instance.port + 1),
    APP_LOCK_PORT: String(instance.port + 2),
    LISTEN_HOST: '127.0.0.1',
    HUB_SECRET,
    DATA_DIR: dir,
    // Empty rather than removed, so .env cannot fill them in again with the main dashboard's values.
    DATABASE_URL: '',
    STOP_FILE: '',
    TALLY_COMPANY: '',
    ADMIN_PASSWORD: '',
    // Nothing listens here: a client's dashboard can reach only the client's own TallyPrime, through the connector.
    TALLY_URL: 'http://127.0.0.1:1',
    TALLY_VIA: 'connector',
    CONNECTOR_KEY: client.connectorKey,
    // Must stay off: a client starts empty. With demo data on, an empty database also imports the main
    // dashboard's old data/app-db.json.
    DEMO_DATA: 'off',
    // A client's messages are not sent from the main dashboard's WhatsApp number.
    WHATSAPP_MODE: 'web',
  };
  delete env.WATCH_REPORT_DEPENDENCIES; // set by `node --watch`; it would report on the IPC channel

  const log = openLog(dir);
  // Detached, so that if this process is killed the client's dashboard can still close its database properly.
  const child = spawn(process.execPath, [SCRIPT], { cwd: process.cwd(), env, detached: true, windowsHide: true, stdio: ['ignore', log, log, 'ipc'] });
  fs.closeSync(log);
  instance.child = child;
  const startedAt = Date.now();

  const again = (why) => {
    if (instance.stopping || instance.child !== child) return;
    instance.child = null;
    instance.delay = Date.now() - startedAt > 60_000 ? 2000 : Math.min(instance.delay * 2, 30_000);
    console.warn(`[clients] The dashboard of ${client.name} ${why}. Starting it again in ${instance.delay / 1000}s (see ${path.join(dir, 'dashboard.log')}).`);
    instance.timer = setTimeout(() => launch(client, instance), instance.delay);
  };
  child.on('error', (err) => again(`could not be started: ${err.message}`));
  child.on('exit', (code) => again(`stopped (code ${code})`));
}

export function startClient(client) {
  if (running.has(client.id)) return;
  const instance = { child: null, port: portOf(client), timer: null, delay: 1000, stopping: false };
  running.set(client.id, instance);
  launch(client, instance);
}

/** Asks a client's dashboard to stop and waits for it. Never kills it: that could damage its database. */
export function stopClient(id) {
  const instance = running.get(id);
  if (!instance) return Promise.resolve();
  instance.stopping = true;
  clearTimeout(instance.timer);
  running.delete(id);
  const { child } = instance;
  if (!child || child.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const giveUp = setTimeout(resolve, 6000);
    child.once('exit', () => {
      clearTimeout(giveUp);
      resolve();
    });
    if (child.connected) child.send('stop', () => {});
  });
}

export async function restartClient(client) {
  await stopClient(client.id);
  startClient(client);
}

export const stopAllClients = () => Promise.all([...running.keys()].map(stopClient));

/** What the Clients screen shows about one client's dashboard. */
export async function clientStatus(id) {
  const instance = running.get(id);
  if (!instance) return { ready: false };
  try {
    const res = await fetch(`http://127.0.0.1:${instance.port}/api/status`, { headers: { 'x-hub-secret': HUB_SECRET }, signal: AbortSignal.timeout(2500) });
    if (!res.ok) return { ready: false };
    const s = await res.json();
    return {
      ready: true,
      company: s.company || null,
      tallyConnected: Boolean(s.connected),
      lastSyncAt: s.lastSyncAt ?? null,
      connectorOnline: Boolean(s.connector?.online),
      pcName: s.connector?.host ?? null,
    };
  } catch {
    return { ready: false };
  }
}

/** Passes a request on to a client's dashboard and its answer back, streaming both ways. */
export function forward(clientId, req, res) {
  const instance = running.get(clientId);
  const unavailable = () => {
    if (res.headersSent) return res.destroy();
    // The browser's live-update stream only retries after a successful answer.
    if (req.path.endsWith('/events')) return res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end('retry: 3000\n\n');
    return res.status(503).json({ error: 'This client’s dashboard is still starting. Try again in a moment.' });
  };
  if (!instance) return unavailable();

  const headers = { ...req.headers, host: `127.0.0.1:${instance.port}`, 'x-hub-secret': HUB_SECRET };
  delete headers.cookie;
  // Who the user is comes from the sign-in here, never from the browser.
  delete headers['x-team-user'];
  delete headers['x-team-type'];
  if (req.team) Object.assign(headers, { 'x-team-user': req.team.userId, 'x-team-type': req.team.type });
  const upstream = http.request({ host: '127.0.0.1', port: instance.port, method: req.method, path: req.originalUrl, headers }, (answer) => {
    // 403 only means a previous copy, started before this process, has not finished closing.
    if (answer.statusCode === 403 && answer.headers['x-hub-refused']) {
      answer.resume();
      return unavailable();
    }
    res.writeHead(answer.statusCode, answer.headers);
    answer.pipe(res);
    answer.on('error', () => res.destroy());
  });
  upstream.on('error', unavailable);
  res.on('close', () => upstream.destroy());
  req.pipe(upstream);
}
