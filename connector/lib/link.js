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

// The window must not flicker. TallyPrime and the dashboard can each stay quiet for a moment without being gone
// (a report is being built, a message box is waiting for a click, the internet blinked), so one missed answer is
// never shown as "Disconnected". These are the limits after which it really is.
// (The TC_* variables are for tests, which cannot wait minutes.)
const limit = (name, fallback) => Number(process.env[name]) || fallback;
const STEADY_MS = limit('TC_STEADY_MS', 30_000); // TallyPrime must have been answering this long before anything but "are you there?" is sent
const TALLY_QUIET_MS = limit('TC_TALLY_QUIET_MS', 5 * 60_000); // TallyPrime has said nothing at all for this long
const DASHBOARD_QUIET_MS = limit('TC_DASHBOARD_QUIET_MS', 60_000); // the dashboard has not answered for this long
const COMPANIES_EVERY_MS = limit('TC_COMPANIES_MS', 10 * 60_000); // how often the company list is read again (it is asked for, not polled)
const PING_EVERY_MS = limit('TC_PING_MS', 10_000);
const PING_WAIT_MS = limit('TC_PING_WAIT_MS', 15_000);
const NETWORK_CODES = new Set(['TIMEOUT', 'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'NETWORK', 'NOTTALLY']);

export function createLink(store) {
  const startedAt = Date.now();
  const state = {
    dashboard: { status: 'unconfigured', error: '' },
    // `busy`: TallyPrime is silent but has not been gone for long. `answeringSince`: since when it has answered without a break.
    tally: { reachable: null, busy: false, settling: false, error: '', companies: [], checkedAt: null, lastAnswerAt: null, answeringSince: null },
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

  let inFlight = 0; // requests from the dashboard that are with TallyPrime right now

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

    inFlight++;
    try {
      // TallyPrime can crash if it is asked for books while it is still opening. Wait until it has been answering a while.
      if (!(await waitUntilSteady(job.deadline))) {
        return await fail('STARTING', 'TallyPrime has only just started, so the connector is waiting a little before it asks for anything. The dashboard will try again by itself.');
      }
      const answer = await tally.post(url, tally.withCompany(job.xml, cfg.companies[0]?.name), job.deadline - Date.now());
      tallyAnswered();
      state.jobs.done++;
      state.jobs.lastAt = new Date().toISOString();
      await reply({ 'X-Job-Status': 'ok' }, answer);
    } catch (err) {
      // Only "TallyPrime did not answer" counts towards Disconnected, and only as tallyMissed() allows. A refused entry does not.
      if (NETWORK_CODES.has(err.code)) tallyMissed(err.code, err.message);
      note(err.message, 'warn');
      await fail(err.code ?? 'TALLY', err.message);
    } finally {
      inFlight--;
    }
  }

  // --------------------------------------------------------------- the loop

  let running = false;
  let dashboardAnsweredAt = null; // when the dashboard last answered; null until it has, once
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
        dashboardAnsweredAt = Date.now();
        state.server = { ...state.server, ...body.server };
        delay = 2000;
        for (const job of body.jobs ?? []) schedule(job); // together, as the dashboard would call TallyPrime itself, unless a Delay Time is set
      } catch (err) {
        if (err.name === 'AbortError' && !running) break;
        if (err.name === 'AbortError') continue; // woken by a settings change
        const message = err.refused ? err.message : describe(err, cfg.dashboardUrl);
        // A refusal (wrong key ...) or a first attempt that fails is shown at once. A link that was working and blinks
        // (the internet, a tunnel) is only shown when it stays away: the connector keeps retrying meanwhile.
        const stayedAway = dashboardAnsweredAt === null || Date.now() - dashboardAnsweredAt >= DASHBOARD_QUIET_MS;
        if (err.refused || stayedAway) {
          if (state.dashboard.error !== message) note(message, 'warn');
          state.dashboard = { status: 'error', error: message };
        }
        await pause(delay);
        delay = Math.min(delay * 2, 15000);
      }
    }
  }

  // --------------------------------------------------------- watching Tally

  //
  // TallyPrime does one thing at a time, so being silent is not the same as being gone. One missed answer is not
  // shown. A TallyPrime that was closed (refused twice in a row) or that says nothing for TALLY_QUIET_MS is.

  let misses = 0;
  const steady = () => Boolean(state.tally.answeringSince) && Date.now() - state.tally.answeringSince >= STEADY_MS;

  function tallyAnswered() {
    const t = state.tally;
    const wasDown = t.reachable === false;
    t.reachable = true;
    t.busy = false;
    t.error = '';
    t.lastAnswerAt = Date.now();
    t.answeringSince ??= Date.now();
    t.settling = !steady();
    t.checkedAt = new Date().toISOString();
    misses = 0;
    if (wasDown) note('TallyPrime is answering again.');
  }

  function tallyMissed(code, message) {
    const t = state.tally;
    misses++;
    t.checkedAt = new Date().toISOString();
    if (code === 'TIMEOUT') {
      // Silent, but the connection was accepted: TallyPrime is busy, or a message box is waiting for a click.
      const silentFor = Date.now() - (t.lastAnswerAt ?? startedAt);
      if (silentFor < TALLY_QUIET_MS) {
        t.busy = true;
        return;
      }
      message = `TallyPrime has not answered for ${Math.round(silentFor / 60000)} minutes. Look at the TallyPrime window: a message box may be waiting for a click.`;
    } else {
      // Nothing answered: TallyPrime is closed or restarting. Whatever it does next starts from nothing, so give it time to open.
      t.answeringSince = null;
      t.settling = false;
      if (misses < 2 && t.reachable !== null) return;
    }
    if (t.reachable !== false || t.error !== message) note(message, 'warn');
    t.reachable = false;
    t.busy = false;
    t.error = message;
    if (code === 'TIMEOUT') t.answeringSince = null;
  }

  /**
   * Holds a request until TallyPrime has been answering for STEADY_MS. A TallyPrime that is still opening can crash when it is
   * asked for books; the first requests after it comes up wait. Returns false when the request ran out of time waiting.
   */
  async function waitUntilSteady(deadline) {
    if (!state.tally.answeringSince) await pingTally(); // not seen answering yet (or it was closed): is it there now, and since when?
    while (state.tally.answeringSince && !steady()) {
      if (Date.now() + 1500 > deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    return true;
  }

  /** A plain "are you there?" (no XML), noted as an answer or a miss. */
  async function pingTally() {
    const up = await tally.ping(store.tallyUrl(), PING_WAIT_MS);
    if (up.ok) tallyAnswered();
    else tallyMissed(up.code, up.error);
    return up;
  }

  let checking = false;
  let companiesAt = 0;
  let wantCompanies = true; // read the company list as soon as TallyPrime has been answering for a while
  let recountLedgers = true;
  const ledgerCounts = new Map();
  /**
   * Is TallyPrime answering (a plain "are you there?", nothing more), and which companies are open. The company list is
   * only asked for once TallyPrime has been answering for a while, when something changed, or every few minutes; never
   * while a request from the dashboard is with TallyPrime. `force` also counts the ledgers again (a heavier question).
   */
  async function checkTally(force = false) {
    if (force) wantCompanies = recountLedgers = true;
    if (checking) return;
    checking = true;
    try {
      if (inFlight > 0) return; // TallyPrime is busy with our own request: it is alive, and must not be queued behind
      const up = await pingTally();
      if (!up.ok || !steady() || inFlight > 0) return;
      // No company open yet: look again once a minute (the user is probably opening one). Otherwise every few minutes.
      const every = state.tally.companies.length ? COMPANIES_EVERY_MS : 60_000;
      if (wantCompanies || Date.now() - companiesAt > every) {
        const url = store.tallyUrl();
        const recount = recountLedgers;
        wantCompanies = recountLedgers = false;
        companiesAt = Date.now(); // also when it fails: never ask in a hurry
        try {
          const list = await tally.listCompanies(url);
          const found = [];
          for (const c of list) {
            if (recount || !ledgerCounts.has(c.name)) ledgerCounts.set(c.name, await tally.ledgerCount(url, c.name));
            found.push({ ...c, ledgers: ledgerCounts.get(c.name) });
          }
          state.tally.companies = found;
          companiesAt = Date.now();
        } catch (err) {
          if (NETWORK_CODES.has(err.code)) tallyMissed(err.code, err.message);
          else note(`Could not read the company list: ${err.message}`, 'warn');
        }
      }
    } finally {
      checking = false;
    }
  }

  let monitor = null;
  store.onChange(() => {
    dashboardAnsweredAt = null; // a changed address or key is judged afresh
    wantCompanies = true; // the list of companies may have changed (not the ledger counts: those are heavy)
    checkTally();
  });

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
      checkTally(); // only "are you there?": the company list waits until TallyPrime has been answering for a while
      monitor = setInterval(() => checkTally(), PING_EVERY_MS);
    },
    stop() {
      running = false;
      clearInterval(monitor);
      wake();
    },
  };
}
