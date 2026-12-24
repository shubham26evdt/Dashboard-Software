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
  /** The connection key shown by the dashboard (or handed over when this PC signs in with a username and password). */
  key: '',
  /** Who signed in here (shown in the menu). The password is never kept. */
  accountName: '',
  accountUser: '',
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
  /**
   * The companies added on My Companies: [{ name, gstin, path, lastBackupAt, lastBackupError }]. The first one is
   * the company the dashboard reads and writes (one company per connection key). None = TallyPrime's active company.
   * `path` is the company's data folder in TallyPrime, used only for Tally Backup.
   */
  companies: [],
  /** ZIP Sync: TallyPrime's answers are compressed before they go to the dashboard (much less data on the internet). */
  zipSync: true,
  /** Delay Time (ms): 0 = requests go to TallyPrime together; more = one at a time with this pause, to spare a slow or busy TallyPrime (the default). */
  delayMs: 250,
  /** Tally Backup: zip each added company's data folder once a day, onto `backupDrive`. */
  backup: false,
  backupDrive: 'C:',
};

const MAX_COMPANIES = 20;
const shortText = (v, max) => String(v ?? '').trim().slice(0, max);
const isoOrNull = (v) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : null);

/** The added companies, cleaned: names unique (case ignored), at most 20. */
function cleanCompanies(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const c of list) {
    const name = shortText(c?.name, 200);
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push({
      name,
      gstin: shortText(c.gstin, 20),
      path: shortText(c.path, 400),
      lastBackupAt: isoOrNull(c.lastBackupAt),
      lastBackupError: shortText(c.lastBackupError, 400),
    });
    if (out.length === MAX_COMPANIES) break;
  }
  return out;
}

/** "d", "D:", "D:\" -> "D:" */
const cleanDrive = (v) => {
  const letter = String(v ?? '').trim().match(/^([A-Za-z])(:\\?)?$/)?.[1];
  return letter ? `${letter.toUpperCase()}:` : DEFAULTS.backupDrive;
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
    accountName: shortText(raw.accountName, 120),
    accountUser: shortText(raw.accountUser, 120),
    tallyHost: cleanTallyHost(raw.tallyHost),
    tallyPort: int(raw.tallyPort, 1, 65535, DEFAULTS.tallyPort),
    autoSync: bool(raw.autoSync, DEFAULTS.autoSync),
    intervalMinutes: int(raw.intervalMinutes, 1, 1440, DEFAULTS.intervalMinutes),
    reverseSync: bool(raw.reverseSync, DEFAULTS.reverseSync),
    uiPort: int(raw.uiPort, 1024, 65535, DEFAULTS.uiPort),
    companies: cleanCompanies(raw.companies),
    zipSync: bool(raw.zipSync, DEFAULTS.zipSync),
    delayMs: int(raw.delayMs, 0, 5000, DEFAULTS.delayMs),
    backup: bool(raw.backup, DEFAULTS.backup),
    backupDrive: cleanDrive(raw.backupDrive),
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
