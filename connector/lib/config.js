// The connector's settings, saved as JSON so they survive a restart and an update.
//
// Installed:  <install folder>\data\config.json   (the program itself is in <install folder>\app)
// From source (npm run connector): data/connector/config.json in the repo.
// TC_HOME overrides the folder (the tests use it).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const installed = fs.existsSync(path.join(APP, '..', 'runtime'));

export const HOME = path.resolve(process.env.TC_HOME || (installed ? path.join(APP, '..') : path.join(APP, '..', 'data', 'connector')));
export const VERSION = JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8')).version;
const FILE = path.join(HOME, 'data', 'config.json');

export const DEFAULTS = {
  /** Where the dashboard is, e.g. http://192.168.1.10:4000 or https://dashboard.mycompany.com */
  dashboardUrl: '',
  /** The connection key shown by the dashboard. */
  key: '',
  /** TallyPrime on this PC: F1 > Settings > Connectivity shows the port. */
  tallyHost: 'http://localhost',
  tallyPort: 9000,
  /** The dashboard reads TallyPrime on this timer (minutes), or only when "Sync now" is pressed. */
  autoSync: true,
  intervalMinutes: 1,
  /** Lets the dashboard write entries (invoices, receipts, ledgers ...) into TallyPrime. Off = read only. */
  reverseSync: true,
  /** Where this program's own window is served. Only this PC can open it. */
  uiPort: 47600,
};

const bool = (v, fallback) => (typeof v === 'boolean' ? v : fallback);
const int = (v, min, max, fallback) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
};

/** "192.168.1.10:4000" -> "http://192.168.1.10:4000"; anything after the address is dropped. */
export function cleanDashboardUrl(text) {
  let url = String(text ?? '').trim();
  if (!url) return '';
  if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}`;
  } catch {
    return '';
  }
}

/** "localhost" -> "http://localhost" */
export function cleanTallyHost(text) {
  let host = String(text ?? '').trim().replace(/\/+$/, '');
  if (!host) return DEFAULTS.tallyHost;
  if (!/^https?:\/\//i.test(host)) host = `http://${host}`;
  try {
    const u = new URL(host);
    return `${u.protocol}//${u.hostname}`;
  } catch {
    return DEFAULTS.tallyHost;
  }
}

export const normaliseKey = (key) => String(key ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

function clean(raw = {}) {
  return {
    dashboardUrl: cleanDashboardUrl(raw.dashboardUrl),
    key: normaliseKey(raw.key),
    tallyHost: cleanTallyHost(raw.tallyHost),
    tallyPort: int(raw.tallyPort, 1, 65535, DEFAULTS.tallyPort),
    autoSync: bool(raw.autoSync, DEFAULTS.autoSync),
    intervalMinutes: int(raw.intervalMinutes, 1, 1440, DEFAULTS.intervalMinutes),
    reverseSync: bool(raw.reverseSync, DEFAULTS.reverseSync),
    uiPort: int(raw.uiPort, 1024, 65535, DEFAULTS.uiPort),
  };
}

export function createStore() {
  let current = clean(DEFAULTS);
  try {
    current = clean({ ...DEFAULTS, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) });
  } catch {
    /* first run, or an unreadable file: start from the defaults */
  }

  const listeners = new Set();
  return {
    get: () => current,
    /** Applies a change, keeps what is valid, saves it. Returns the new settings. */
    set(changes) {
      current = clean({ ...current, ...changes });
      fs.mkdirSync(path.dirname(FILE), { recursive: true });
      fs.writeFileSync(FILE, JSON.stringify(current, null, 2));
      for (const fn of listeners) fn(current);
      return current;
    },
    onChange: (fn) => listeners.add(fn),
    tallyUrl: () => `${current.tallyHost}:${current.tallyPort}`,
  };
}
