// The link to the Tally Connector (TALLY_VIA=connector).
//
// The Tally Connector is a small program on the PC where TallyPrime runs. It cannot be reached from
// outside (a PC behind a router), so it calls the dashboard instead:
//
//   1. the dashboard needs something from Tally -> request() queues the XML as a "job"
//   2. the connector is always waiting on GET /api/agent/poll (a long poll) -> it is handed the jobs
//   3. it posts each XML to the local TallyPrime and sends the answer to POST /api/agent/jobs/:id/result
//   4. request() resolves with TallyPrime's own bytes
//
// Because only the transport changes, everything that reads or writes Tally (sync, vouchers, masters,
// bank statements) works exactly as it does when the dashboard calls Tally directly.
//
// Every route needs the connection key (Authorization: Bearer <key>).

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { config } from '../config.js';

export class BridgeError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'BridgeError';
    this.code = code;
  }
}

export const OFFLINE =
  'The Tally Connector is not connected. Open "Tally Connector" on the PC where TallyPrime runs and check that it says Connected ' +
  '(its dashboard address and key must match this dashboard).';
/** The connector waits at most this long for work before asking again. */
const MAX_WAIT_S = 25;
/** It re-asks within milliseconds, so one quiet gap this long means it is gone. */
const ONLINE_MARGIN_MS = 15_000;
/** A job gets its caller's timeout plus this, for the trip to the Tally PC and back. */
const RELAY_EXTRA_MS = 15_000;

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L: easy to read out and type
const normalise = (key) => String(key ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const pretty = (key) => key.replace(/(.{4})(?=.)/g, '$1-');

/** The key, as people type it (XXXX-XXXX-XXXX-XXXX). Made once and saved, unless CONNECTOR_KEY sets it. */
function loadKey() {
  const fromEnv = normalise(config.connector.key);
  if (fromEnv) return fromEnv;
  const file = path.join(config.dataDir, 'connector-key.txt');
  try {
    const saved = normalise(fs.readFileSync(file, 'utf8'));
    if (saved.length >= 12) return saved;
  } catch {
    /* none yet */
  }
  const fresh = Array.from({ length: 16 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${pretty(fresh)}\n`);
  } catch (err) {
    console.warn(`[connector] Could not save the connection key to ${file}: ${err.message}`);
  }
  return fresh;
}

const enabled = config.connector.enabled;
const KEY = enabled ? loadKey() : '';

const pending = []; // jobs the connector has not taken yet
const inflight = new Map(); // jobs it has taken and not answered
const waiters = new Set(); // open polls
let seen = { at: 0, info: null };

const isOnline = () => waiters.size > 0 || Date.now() - seen.at < ONLINE_MARGIN_MS;

/** What the connector tells us about itself with every poll (the X-Connector-Info header). */
function readInfo(req) {
  try {
    const raw = req.get('x-connector-info');
    if (!raw || raw.length > 4096) return seen.info;
    const info = JSON.parse(decodeURIComponent(raw));
    return info && typeof info === 'object' ? info : seen.info;
  } catch {
    return seen.info;
  }
}

function touch(req) {
  seen = { at: Date.now(), info: readInfo(req) };
}

// -------------------------------------------------------------- the queue

/** Asks the connector to send this XML to TallyPrime. Resolves with TallyPrime's answer (a Buffer). */
function request(xml, timeoutMs) {
  if (!isOnline()) return Promise.reject(new BridgeError(OFFLINE, 'CONNECTOR_OFFLINE'));
  return new Promise((resolve, reject) => {
    const total = timeoutMs + RELAY_EXTRA_MS;
    const job = { id: crypto.randomUUID(), xml, deadline: Date.now() + total, resolve, reject, timer: null };
    job.timer = setTimeout(() => {
      forget(job);
      reject(new BridgeError(`TallyPrime did not respond within ${Math.round(timeoutMs / 1000)}s (through the Tally Connector).`, 'TIMEOUT'));
    }, total);
    pending.push(job);
    flush();
  });
}

function forget(job) {
  clearTimeout(job.timer);
  inflight.delete(job.id);
  const at = pending.indexOf(job);
  if (at >= 0) pending.splice(at, 1);
}

let serverStatus = () => ({});

/** Hands every waiting job to the open poll, if there is one. */
function flush() {
  if (!pending.length || !waiters.size) return;
  const waiter = waiters.values().next().value;
  deliver(waiter.res, waiter);
}

function deliver(res, waiter) {
  if (waiter) {
    clearTimeout(waiter.timer);
    waiters.delete(waiter);
  }
  const jobs = pending.splice(0).map((job) => {
    inflight.set(job.id, job);
    return { id: job.id, xml: job.xml, deadline: job.deadline };
  });
  seen.at = Date.now();
  res.json({ jobs, server: serverStatus() });
}

// ------------------------------------------------------------------ routes

const failures = new Map(); // ip -> { count, since }

function authorised(req, res, next) {
  if (!enabled) {
    return res.status(404).json({ error: 'This dashboard is not set up for the Tally Connector. Set TALLY_VIA=connector in its settings (.env) and restart it.' });
  }
  const ip = req.ip;
  const tries = failures.get(ip);
  if (tries && Date.now() - tries.since < 60_000 && tries.count >= 10) {
    return res.status(429).json({ error: 'Too many wrong keys. Wait a minute and try again.' });
  }
  const given = Buffer.from(normalise((req.get('authorization') || '').replace(/^Bearer\s+/i, '')));
  const real = Buffer.from(KEY);
  if (given.length === real.length && crypto.timingSafeEqual(given, real)) {
    failures.delete(ip);
    return next();
  }
  const now = Date.now();
  failures.set(ip, !tries || now - tries.since >= 60_000 ? { count: 1, since: now } : { count: tries.count + 1, since: tries.since });
  setTimeout(() => res.status(401).json({ error: 'The connection key is wrong. Copy it again from the dashboard.' }), 400);
}

/** The routes the connector uses. `syncNow` runs a dashboard sync; `status` is what the connector shows. */
export function mountConnectorRoutes(app, { syncNow, status }) {
  serverStatus = status;

  // Checks the address and the key (the connector's "Connect" button).
  app.get('/api/agent/hello', authorised, (_req, res) => {
    res.json({ ok: true, ...status() });
  });

  // The long poll: answers at once when there is work, otherwise after up to `wait` seconds with no jobs.
  app.get('/api/agent/poll', authorised, (req, res) => {
    touch(req);
    if (pending.length) return deliver(res);
    const wait = Math.min(Math.max(Number(req.query.wait) || 20, 1), MAX_WAIT_S) * 1000;
    const waiter = {
      res,
      timer: setTimeout(() => {
        waiters.delete(waiter);
        seen.at = Date.now();
        res.json({ jobs: [], server: serverStatus() });
      }, wait),
    };
    waiters.add(waiter);
    req.on('close', () => {
      clearTimeout(waiter.timer);
      waiters.delete(waiter);
      seen.at = Date.now();
    });
  });

  // TallyPrime's answer to one job, as the raw bytes. Headers say how it went.
  app.post('/api/agent/jobs/:id/result', authorised, express.raw({ type: () => true, limit: '200mb' }), (req, res) => {
    const job = inflight.get(req.params.id);
    if (!job) return res.status(410).json({ error: 'That request is no longer waiting (it timed out).' });
    forget(job);
    if (req.get('x-job-status') === 'error') {
      let message = 'The Tally Connector could not reach TallyPrime.';
      try {
        message = decodeURIComponent(req.get('x-job-error') || '') || message;
      } catch {
        /* keep the default */
      }
      job.reject(new BridgeError(message, req.get('x-job-code') || 'CONNECTOR'));
    } else {
      job.resolve(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0));
    }
    res.json({ ok: true });
  });

  // "Sync now" from the connector's window.
  app.post('/api/agent/sync', authorised, async (_req, res) => {
    const result = await syncNow();
    res.status(result.ok ? 200 : 502).json({ ...result, ...status() });
  });

  if (enabled) {
    console.log(`[connector] Tally Connector mode is on. Connection key: ${pretty(KEY)}`);
    console.log('[connector] Install "Tally Connector" on the Tally PC and give it this dashboard\'s address and that key.');
  }
}

// --------------------------------------------------------- what others read

/** How the sync loop should run: the connector's window sets "Auto sync" and "Sync every N minutes". */
export function connectorPolicy() {
  const info = seen.info ?? {};
  const minutes = Number(info.intervalMinutes);
  const intervalMs = Number.isFinite(minutes) && minutes > 0 ? Math.min(Math.max(minutes * 60_000, 15_000), 24 * 3_600_000) : config.syncIntervalMs;
  return { auto: info.autoSync !== false, intervalMs };
}

/** For /api/status: is a connector there, when it last called, and what it says about itself. */
export function connectorInfo() {
  if (!enabled) return { enabled: false };
  const info = seen.info ?? {};
  return {
    enabled: true,
    online: isOnline(),
    lastSeenAt: seen.at ? new Date(seen.at).toISOString() : null,
    version: info.version ?? null,
    host: info.host ?? null,
    tallyReachable: info.tallyReachable ?? null,
    reverseSync: info.reverseSync ?? null,
  };
}

/** This dashboard's own connection key, as people type it (XXXX-XXXX-XXXX-XXXX); '' when it is not in connector mode. */
export const ownKey = () => (enabled ? pretty(KEY) : '');

export const bridge = { enabled, request };
