// The link between this PC's TallyPrime and the dashboard.
//
//   dashboard --(long poll, always open)--> this program --(HTTP/XML)--> TallyPrime
//
// The dashboard cannot reach into this PC, so this program calls the dashboard, waits there for work
// and carries each request to TallyPrime and its answer back. It also keeps an eye on TallyPrime
// (is it answering? which companies are open?) for the window.

import os from 'node:os';
import zlib from 'node:zlib';
import * as tally from './tally.js';
import { VERSION } from './config.js';

const IMPORT = /<TALLYREQUEST>\s*Import/i;

export function createLink(store) {
  const state = {
    dashboard: { status: 'unconfigured', error: '' },
    tally: { reachable: null, error: '', companies: [], checkedAt: null },
    server: { company: null, connected: false, lastSyncAt: null, lastError: null, syncing: false },
    jobs: { done: 0, failed: 0, lastAt: null },
    activity: [],
  };

  const note = (text, level = 'info') => {
    // The dashboard asks for several things at once, so one problem would otherwise be listed several times.
    const latest = state.activity[0];
    if (latest && latest.text === text && Date.now() - new Date(latest.at).getTime() < 30_000) return;
    state.activity.unshift({ at: new Date().toISOString(), text, level });
    state.activity.length = Math.min(state.activity.length, 40);
    console.log(`${new Date().toISOString()} [${level}] ${text}`);
  };

  // ------------------------------------------------------------ dashboard calls

  let wakeUp = () => {};
  let pollAbort = null;
  /** Ends the wait now: after the settings changed, or to retry at once. */
  const wake = () => {
    pollAbort?.abort();
    wakeUp();
  };
  store.onChange(wake);

  const pause = (ms) =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      wakeUp = () => {
        clearTimeout(timer);
        resolve();
      };
    });

  function describe(err, base) {
    const code = err.cause?.code ?? err.code;
    if (err.name === 'TimeoutError') return `The dashboard at ${base} did not answer in time.`;
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return `Cannot find the dashboard address ${base}. Check it for typing mistakes.`;
    if (code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'EHOSTUNREACH' || code === 'ETIMEDOUT' || err instanceof TypeError) {
      return `Cannot reach the dashboard at ${base}. Check the address, and that the dashboard is running and this PC can reach it.`;
    }
    return err.message;
  }

  /** What the dashboard said when it refused, in words for the window. */
  async function refusal(res) {
    let said = '';
    try {
      said = (await res.json()).error ?? '';
    } catch {
      /* not JSON: it is probably not the dashboard */
    }
    if (res.status === 401) return said || 'The dashboard refused the connection key. Copy it again from the dashboard.';
    if (res.status === 404) return said || 'That address answered, but it is not the dashboard (or it is an older version without Tally Connector support).';
    if (res.status === 429) return said || 'Too many wrong keys. Wait a minute and try again.';
    return said || `The dashboard answered with an error (HTTP ${res.status}).`;
  }

  const authHeaders = (cfg, extra = {}) => ({ Authorization: `Bearer ${cfg.key}`, ...extra });

  /** Checks an address and key without saving them (the Connect button). */
  async function testConnection(dashboardUrl, key) {
    try {
      const res = await fetch(`${dashboardUrl}/api/agent/hello`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10000) });
      if (!res.ok) return { ok: false, error: await refusal(res) };
      return { ok: true, ...(await res.json()) };
    } catch (err) {
      return { ok: false, error: describe(err, dashboardUrl) };
    }
  }

  /** Signs in with the dashboard's username and password; the dashboard hands back this PC's connection key. */
  async function signIn(dashboardUrl, username, password) {
    try {
      const res = await fetch(`${dashboardUrl}/api/agent/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) return { ok: false, error: await refusal(res) };
      return { ok: true, ...(await res.json()) };
    } catch (err) {
      return { ok: false, error: describe(err, dashboardUrl) };
    }
  }

  /** Asks the dashboard to read TallyPrime now. */
  async function syncNow() {
    const cfg = store.get();
    if (!cfg.dashboardUrl || !cfg.key) return { ok: false, error: 'Connect to the dashboard first.' };
    try {
      const res = await fetch(`${cfg.dashboardUrl}/api/agent/sync`, { method: 'POST', headers: authHeaders(cfg), signal: AbortSignal.timeout(120000) });
      const body = await res.json().catch(() => ({}));
      if (body.company !== undefined) state.server = { company: body.company, connected: body.connected, lastSyncAt: body.lastSyncAt, lastError: body.lastError, syncing: body.syncing };
      if (res.ok) {
        note('Synced with the dashboard.');
        return { ok: true };
      }
      const error = body.error || (await refusal(res));
      note(`Sync failed: ${error}`, 'warn');
      return { ok: false, error };
    } catch (err) {
      return { ok: false, error: describe(err, cfg.dashboardUrl) };
    }
  }

  // -------------------------------------------------------------------- jobs

  // Delay Time: with a pause set, requests go to TallyPrime one at a time with that pause between them.
  let queue = Promise.resolve();
  function schedule(job) {
    if (!store.get().delayMs) return runJob(job, store.get());
    const turn = queue.then(async () => {
      await runJob(job, store.get());
      await new Promise((resolve) => setTimeout(resolve, store.get().delayMs));
    });
    queue = turn.catch(() => {});
    return turn;
  }

  /** Runs one request from the dashboard against TallyPrime and sends back the answer. */
  async function runJob(job, cfg) {
    const url = store.tallyUrl();
    const reply = (headers, body) => {
      // ZIP Sync: the dashboard unpacks it by itself (standard gzip, as a web browser would send it).
      if (cfg.zipSync && body && body.length > 1024) {
        body = zlib.gzipSync(body);
        headers = { ...headers, 'Content-Encoding': 'gzip' };
      }
      return fetch(`${cfg.dashboardUrl}/api/agent/jobs/${job.id}/result`, {
        method: 'POST',
        headers: authHeaders(cfg, { 'Content-Type': 'application/octet-stream', ...headers }),
        body,
        signal: AbortSignal.timeout(120000),
      }).catch((err) => note(`Could not send an answer to the dashboard: ${describe(err, cfg.dashboardUrl)}`, 'warn'));
    };
    const fail = (code, message) => {
      state.jobs.failed++;
      return reply({ 'X-Job-Status': 'error', 'X-Job-Code': code, 'X-Job-Error': encodeURIComponent(message) });
    };

    const left = job.deadline - Date.now();
    if (left <= 0) return; // the dashboard has given up on it: never run a stale entry afterwards

    if (IMPORT.test(job.xml) && !cfg.reverseSync) {
      note('Refused a write from the dashboard because Reverse Sync is off.', 'warn');
      return fail('READ_ONLY', 'Reverse Sync is switched off in the Tally Connector, so nothing can be written into TallyPrime. Switch it on in the connector\'s Settings.');
    }

    try {
      const answer = await tally.post(url, tally.withCompany(job.xml, cfg.companies[0]?.name), left);
      state.tally.reachable = true;
      state.jobs.done++;
      state.jobs.lastAt = new Date().toISOString();
      await reply({ 'X-Job-Status': 'ok' }, answer);
    } catch (err) {
      state.tally.reachable = false;
      state.tally.error = err.message;
      note(err.message, 'warn');
      await fail(err.code ?? 'TALLY', err.message);
    }
  }

  // --------------------------------------------------------------- the loop

  let running = false;
  async function loop() {
    let delay = 2000;
    while (running) {
      const cfg = store.get();
      if (!cfg.dashboardUrl || !cfg.key) {
        state.dashboard = { status: 'unconfigured', error: '' };
        await pause(1500);
        continue;
      }
      try {
        pollAbort = new AbortController();
        const info = { version: VERSION, host: os.hostname(), tallyReachable: state.tally.reachable, autoSync: cfg.autoSync, intervalMinutes: cfg.intervalMinutes, reverseSync: cfg.reverseSync };
        const res = await fetch(`${cfg.dashboardUrl}/api/agent/poll?wait=20`, {
          headers: authHeaders(cfg, { 'X-Connector-Info': encodeURIComponent(JSON.stringify(info)) }),
          signal: AbortSignal.any([pollAbort.signal, AbortSignal.timeout(45000)]),
        });
        if (!res.ok) throw Object.assign(new Error(await refusal(res)), { refused: true });

        const body = await res.json();
        if (state.dashboard.status !== 'connected') note(`Connected to the dashboard at ${cfg.dashboardUrl}.`);
        state.dashboard = { status: 'connected', error: '' };
        state.server = { ...state.server, ...body.server };
        delay = 2000;
        for (const job of body.jobs ?? []) schedule(job); // together, as the dashboard would call TallyPrime itself, unless a Delay Time is set
      } catch (err) {
        if (err.name === 'AbortError' && !running) break;
        if (err.name === 'AbortError') continue; // woken by a settings change
        const message = err.refused ? err.message : describe(err, cfg.dashboardUrl);
        if (state.dashboard.error !== message) note(message, 'warn');
        state.dashboard = { status: 'error', error: message };
        await pause(delay);
        delay = Math.min(delay * 2, 15000);
      }
    }
  }

  // --------------------------------------------------------- watching Tally

  let checking = false;
  let companiesAt = 0;
  /** Is TallyPrime answering, and which companies are open. `force` refreshes the company list too. */
  async function checkTally(force = false) {
    if (checking) return;
    checking = true;
    try {
      const url = store.tallyUrl();
      const up = await tally.ping(url);
      const was = state.tally.reachable;
      state.tally.reachable = up.ok;
      state.tally.error = up.ok ? '' : up.error;
      state.tally.checkedAt = new Date().toISOString();
      if (was !== up.ok && was !== null) note(up.ok ? 'TallyPrime is answering again.' : up.error, up.ok ? 'info' : 'warn');
      if (up.ok && (force || !state.tally.companies.length || Date.now() - companiesAt > 60000)) {
        try {
          const list = await tally.listCompanies(url);
          state.tally.companies = await Promise.all(list.map(async (c) => ({ ...c, ledgers: await tally.ledgerCount(url, c.name) })));
          companiesAt = Date.now();
        } catch (err) {
          note(`Could not read the company list: ${err.message}`, 'warn');
        }
      }
    } finally {
      checking = false;
    }
  }

  let monitor = null;
  store.onChange(() => checkTally(true));

  return {
    state,
    syncNow,
    signIn,
    testConnection,
    checkTally,
    note,
    start() {
      running = true;
      loop();
      checkTally(true);
      monitor = setInterval(() => checkTally(), 10000);
    },
    stop() {
      running = false;
      clearInterval(monitor);
      wake();
    },
  };
}
