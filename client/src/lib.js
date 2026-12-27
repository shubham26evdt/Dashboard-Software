import { useCallback, useEffect, useRef, useState } from 'react';

// ------------------------------------------------------------------- API

// The administrator can look at a client's dashboard. Which one is remembered per browser tab and sent with
// every request, so what a tab shows and what it writes to are always the same client.
const WORKSPACE_KEY = 'td-workspace';
export const workspaceId = () => sessionStorage.getItem(WORKSPACE_KEY) || '';
export function setWorkspaceId(id) {
  if (id) sessionStorage.setItem(WORKSPACE_KEY, id);
  else sessionStorage.removeItem(WORKSPACE_KEY);
}
const workspaceHeader = () => (workspaceId() ? { 'X-Workspace': workspaceId() } : {});

/** Fired when the server says this browser is no longer signed in, or the client being shown is gone. */
export const SIGNED_OUT_EVENT = 'td:signed-out';
/** Another account has signed in on this browser: this tab must not carry on as it. */
export const REPLACED_EVENT = 'td:replaced';
/** The account this tab is showing, sent with every request so the server can tell when it is no longer the one signed in. */
let signedInAs = '';
export const setSignedInAs = (username) => {
  signedInAs = username;
};
function noticeSignedOut(data) {
  if (data?.replaced) window.dispatchEvent(new Event(REPLACED_EVENT));
  if (data?.noSuchClient) setWorkspaceId('');
  if (data?.signedOut || data?.noSuchClient) window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
}

export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: { ...workspaceHeader(), ...(signedInAs && { 'X-Signed-In-As': signedInAs }), ...(body && { 'Content-Type': 'application/json' }) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    noticeSignedOut(data);
    const error = new Error(data?.error || `Request failed (HTTP ${res.status})`);
    error.status = res.status;
    error.data = data;
    throw error;
  }
  return data;
}

export const getDashboard = () => api('/dashboard');
export const getStatus = () => api('/status');
export const getReceivables = () => api('/receivables');
export const getReminders = () => api('/reminders');
export const getFollowUps = () => api('/followups');
export const triggerSync = () => api('/sync', { method: 'POST' });
export const sendReminder = (reminder) => api('/reminders', { method: 'POST', body: reminder });
export const completeFollowUp = (id) => api(`/followups/${encodeURIComponent(id)}/done`, { method: 'POST' });
export const getCollections = () => api('/collections');
export const getInvoices = () => api('/invoices');
/**
 * What TallyPrime says about an invoice made in the dashboard: the payments received against it so far (its
 * instalments) and what is still owed. `null` while TallyPrime does not have it (or this user may not see invoices),
 * and the documents are then made as before, with the whole amount due.
 */
export async function getInvoicePayments(number) {
  if (!number) return null;
  const data = await getInvoices().catch(() => null);
  const invoice = data?.invoices.find((i) => i.number === number);
  if (!invoice) return null;
  const { amount, paid, balance, payments, earlier } = invoice;
  return { amount, paid, balance, payments, earlier, asOf: data.fetchedAt };
}
export const getLedgers = () => api('/ledgers');
/** Each cash and bank account with its balance (needs the "Cash & Bank Balance" permission). */
export const getCashBank = () => api('/cash-bank');
export const getReceipts = () => api('/receipts');
/** Stock items; `from` / `to` ("YYYY-MM-DD") limit the sales figures to that period. */
export function getStock({ from, to } = {}) {
  const query = new URLSearchParams();
  if (from) query.set('from', from);
  if (to) query.set('to', to);
  const text = String(query);
  return api(text ? `/stock?${text}` : '/stock');
}
export const getPurchases = () => api('/purchases');
export const getPayments = () => api('/payments');
export const getDebitNotes = () => api('/debit-notes');
export const getReports = () => api('/reports');

// Create Entries: what was entered in the dashboard. Saving sends it to TallyPrime; the entry says how that went.
export const getEntries = (kind) => api(`/entries?kind=${encodeURIComponent(kind)}`);
export const getEntryOptions = () => api('/entries/options');
export const getCompanyProfile = () => api('/company-profile');
export const saveCompanyProfile = (profile) => api('/company-profile', { method: 'PUT', body: profile });
export const createEntry = (kind, entry) => api('/entries', { method: 'POST', body: { kind, ...entry } });
export const updateEntry = (id, changes) => api(`/entries/${encodeURIComponent(id)}`, { method: 'PUT', body: changes });
/** Deletes an entry, and from TallyPrime too when it is there. `force` removes only the dashboard's copy. */
export const deleteEntry = (id, { force = false } = {}) => api(`/entries/${encodeURIComponent(id)}${force ? '?force=1' : ''}`, { method: 'DELETE' });
/** Sends one entry to TallyPrime (again). Resolves to the entry, with its new status. */
export const sendEntryToTally = (id) => api(`/entries/${encodeURIComponent(id)}/send`, { method: 'POST' });
// Bank statements (Banking To Tally): a file is read into transactions, each gets a ledger, and posting sends them to TallyPrime.
/** Uploads a statement file (.xls, .xlsx, .csv). Resolves to the new statement; rejects with the reason it could not be read. */
export async function uploadStatement(file) {
  const res = await fetch(`/api/bank-statements?name=${encodeURIComponent(file.name)}`, {
    method: 'POST',
    headers: { ...workspaceHeader(), 'Content-Type': 'application/octet-stream' },
    body: file,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    noticeSignedOut(data);
    const error = new Error(data?.error || `Upload failed (HTTP ${res.status})`);
    error.status = res.status;
    throw error;
  }
  return data;
}
export const getStatement = (id) => api(`/bank-statements/${encodeURIComponent(id)}`);
/** Saves the choices made so far: { bank?, suspense?, lines: [{ id, ledger?, invoices?, skip? }] }. */
export const saveStatement = (id, body) => api(`/bank-statements/${encodeURIComponent(id)}`, { method: 'PUT', body });
/** Saves the choices and sends the statement's lines to TallyPrime. Resolves to { statement, view }. */
export const postStatement = (id, body) => api(`/bank-statements/${encodeURIComponent(id)}/post`, { method: 'POST', body });

/** Sends every entry that is not in TallyPrime yet. Resolves to { tried, sent, failed, waiting, firstError }. */
export const sendPendingToTally = (kind) => api('/entries/send-pending', { method: 'POST', body: kind ? { kind } : {} });

/**
 * Deletes an entry after asking. One that is in TallyPrime is removed there too; if TallyPrime will not let
 * it go, the person is asked whether to remove only the dashboard's copy. Resolves true when it was deleted.
 */
export async function confirmDeleteEntry(entry, what) {
  const question = entry.tallyId
    ? `Delete this ${what}? It is in TallyPrime, so it will be removed there too (a voucher is cancelled).`
    : `Delete this ${what}? It is not in TallyPrime.`;
  if (!window.confirm(question)) return false;
  try {
    await deleteEntry(entry.id);
    return true;
  } catch (err) {
    if (!err.data?.canForce) throw err;
    if (!window.confirm(`${err.message}\n\nRemove it from the dashboard only? It will stay in TallyPrime.`)) return false;
    await deleteEntry(entry.id, { force: true });
    return true;
  }
}
export const updateCustomer = (party, changes) => api('/customers/update', { method: 'POST', body: { party, ...changes } });
export const getMissingContacts = () => api('/customers/missing-contacts');
export const saveSettings = (settings) => api('/settings', { method: 'POST', body: settings });
export const sendBulk = ({ items, channel = 'WhatsApp', kind = 'reminder' }) =>
  api('/reminders/bulk', { method: 'POST', body: { items, channel, kind } });

export const getInvoiceDetail = (number) => api(`/invoices/detail?number=${encodeURIComponent(number)}`);
export const getWhatsAppInfo = () => api('/whatsapp');
/** Reminder dates for a customer with the settings being edited: { type: 'datewise' | 'frequency', days, every }. */
export const getReminderSchedule = (party, { type, days, every }) =>
  api(`/auto-reminders/schedule?party=${encodeURIComponent(party)}&type=${type}&days=${days.join(',')}&every=${every}`);
export const getWhatsAppLatest = () => api('/whatsapp/latest');
export const getCustomerHistory = (party) => api(`/customers/history?party=${encodeURIComponent(party)}`);
export const addFollowUp = (task) => api('/followups', { method: 'POST', body: task });
export const getCustomerProfile = (party) => api(`/customers/profile?party=${encodeURIComponent(party)}`);
/**
 * Saves a customer's contacts, payment term and reminder settings. Contacts and the payment term are also written to the
 * customer's ledger in TallyPrime; the answer's `tally` is { state: 'sent' | 'pending' | 'error' | 'unchanged' | 'none' | 'off', error }.
 */
export const saveCustomerProfile = (party, profile) => api('/customers/profile', { method: 'PUT', body: { party, ...profile } });

/** What to add to "saved" after saving details that also go to TallyPrime: [text, tone]. */
export function tallyOutcome(tally) {
  if (tally?.state === 'sent') return [' and updated in TallyPrime', 'green'];
  if (tally?.state === 'pending') return ['. TallyPrime could not be reached, so it will be sent when it is back', 'red'];
  if (tally?.state === 'error') return [`, but TallyPrime did not accept it: ${tally.error}`, 'red'];
  return ['', 'green'];
}

// ------------------------------------------------- messaging helpers

/** "9490785789" -> "+91 94907 85789" */
export function formatPhone(digits) {
  const d = String(digits ?? '').replace(/\D/g, '');
  return d.length === 10 ? `+91 ${d.slice(0, 5)} ${d.slice(5)}` : d ? `+${d}` : '';
}

/**
 * WhatsApp Web chat link with the number and message pre-filled.
 * 10-digit Indian numbers get the 91 country code; the number goes in with digits only (no "+").
 */
export function whatsappWebUrl(number, message) {
  const d = String(number ?? '').replace(/\D/g, '');
  const phone = d.length === 10 ? `91${d}` : d;
  return `https://web.whatsapp.com/send?phone=${phone}&text=${encodeURIComponent(message ?? '')}`;
}

const GSM7 =/^[@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&'()*+,\-./0-9:;<=>?¡A-ZÄÖÑÜ§¿a-zäöñüà^{}\\[~\]|€]*$/;

/** SMS parts: 160/153 characters (GSM-7) or 70/67 (Unicode). */
export function smsSegments(text) {
  const n = text.length;
  if (!n) return 0;
  const [single, multi] = GSM7.test(text) ? [160, 153] : [70, 67];
  return n <= single ? 1 : Math.ceil(n / multi);
}

/** A link that opens this invoice in the dashboard's invoice viewer. */
export const invoiceLink = (number) => `${window.location.origin}/#/sales/invoices?view=${encodeURIComponent(number)}`;

/** A link that opens this customer's row on the Ledgers screen. */
export const ledgerLink = (party) => `${window.location.origin}/#/sales/ledgers?q=${encodeURIComponent(party)}`;

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const twoDigits = (n) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`);

function indianWords(n) {
  if (n === 0) return 'Zero';
  const crore = Math.floor(n / 1e7);
  const lakh = Math.floor((n % 1e7) / 1e5);
  const thousand = Math.floor((n % 1e5) / 1e3);
  const hundred = Math.floor((n % 1e3) / 100);
  const rest = n % 100;
  return [
    crore ? `${indianWords(crore)} Crore` : '',
    lakh ? `${twoDigits(lakh)} Lakh` : '',
    thousand ? `${twoDigits(thousand)} Thousand` : '',
    hundred ? `${ONES[hundred]} Hundred` : '',
    rest ? twoDigits(rest) : '',
  ]
    .filter(Boolean)
    .join(' ');
}

/** 11800 -> "Indian Rupees Eleven Thousand Eight Hundred only" */
export function amountInWords(amount) {
  const value = Math.round(Math.abs(Number(amount) || 0) * 100);
  const rupees = Math.floor(value / 100);
  const paise = value % 100;
  return `Indian Rupees ${indianWords(rupees)}${paise ? ` and ${twoDigits(paise)} paise` : ''} only`;
}

/** 1036900 -> "10,36,900.00" */
export const formatMoney2 = (value) =>
  (Number(value) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// ---------------------------------------------------- tables & exports

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const toDate = (iso) => (iso ? new Date(iso.length === 10 ? `${iso}T00:00:00` : iso) : null);

/** "9 Dec 2026" */
export function formatDay(iso) {
  const d = toDate(iso);
  return d ? `${d.getDate()} ${MON[d.getMonth()]} ${d.getFullYear()}` : '—';
}

/** "15-Oct-2026" (Tally style, zero-padded day) */
export function formatTallyDay(iso) {
  const d = toDate(iso);
  return d ? `${String(d.getDate()).padStart(2, '0')}-${MON[d.getMonth()]}-${d.getFullYear()}` : '—';
}

/** Indian digit grouping without the rupee sign: 16,21,600 (paise only when present). */
export function formatAmount(value) {
  const n = Number(value) || 0;
  return n.toLocaleString('en-IN', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 });
}

/** ₹3,59,56,784 */
export const formatRupees = (value) => `₹${formatAmount(value)}`;

/** Sorts a copy of `rows` by `sort = { key, dir }`, where `key` is a field or a function. */
export function sortRows(rows, sort) {
  if (!sort?.key) return rows;
  const get = typeof sort.key === 'function' ? sort.key : (r) => r[sort.key];
  const dir = sort.dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = get(a);
    const y = get(b);
    if (x == null && y == null) return 0;
    if (x == null) return 1;
    if (y == null) return -1;
    return (typeof x === 'string' ? x.localeCompare(y) : x - y) * dir;
  });
}

/** Downloads rows (arrays) as a CSV that Excel opens with the right encoding. */
export function downloadCsv(filename, rows) {
  const cell = (value) => {
    let s = String(value ?? '');
    if (/^[=+\-@]/.test(s)) s = `'${s}`; // keep spreadsheet formulas from running
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = rows.map((r) => r.map(cell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([`﻿${csv}`], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ------------------------------------------------------------ formatting

/** ₹8.65 Cr / ₹12.40 L / ₹45,000 (Indian grouping). */
export function formatINR(value, { full = false } = {}) {
  const n = Number(value) || 0;
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (!full && abs >= 1e7) return `${sign}₹${(abs / 1e7).toFixed(2)} Cr`;
  if (!full && abs >= 1e5) return `${sign}₹${(abs / 1e5).toFixed(2)} L`;
  return `${sign}₹${abs.toLocaleString('en-IN', { maximumFractionDigits: full ? 2 : 0 })}`;
}

export function formatDate(value) {
  if (!value) return '—';
  const d = new Date(value.length === 10 ? `${value}T00:00:00` : value);
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function formatDateTime(value) {
  const d = new Date(value);
  return d.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}

export function timeAgo(value, now = Date.now()) {
  if (!value) return 'never';
  const s = Math.max(0, Math.round((now - new Date(value).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

/**
 * How long ago, in the words people use: "a few seconds ago", "5 hours ago", "4 days ago", "a month ago",
 * "2 months ago". From a day on it counts calendar days, so a file captured on the 8th still says
 * "4 days ago" on the 12th whatever the time of day.
 */
export function fromNow(value, now = Date.now()) {
  if (!value) return '—';
  const then = new Date(value);
  const seconds = Math.max(0, Math.round((now - then.getTime()) / 1000));
  const minutes = Math.round(seconds / 60);
  const hours = Math.round(seconds / 3600);
  if (seconds < 45) return 'a few seconds ago';
  if (minutes <= 1) return 'a minute ago';
  if (minutes < 45) return `${minutes} minutes ago`;
  if (hours <= 1) return 'an hour ago';
  if (hours < 22) return `${hours} hours ago`;
  const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.max(1, Math.round((midnight(new Date(now)) - midnight(then)) / 86_400_000));
  if (days <= 1) return 'a day ago';
  if (days < 26) return `${days} days ago`;
  const months = Math.round(days / 30.4375);
  if (months <= 1) return 'a month ago';
  if (months < 11) return `${months} months ago`;
  const years = Math.round(days / 365.25);
  return years <= 1 ? 'a year ago' : `${years} years ago`;
}

// ---------------------------------------------------- live updates (SSE)

const listeners = new Set();
let source = null;

function ensureEventSource() {
  if (source || typeof EventSource === 'undefined') return;
  source = new EventSource(workspaceId() ? `/api/events?workspace=${encodeURIComponent(workspaceId())}` : '/api/events');
  for (const type of ['dashboard', 'status', 'whatsapp']) {
    source.addEventListener(type, (event) => {
      let data = null;
      try {
        data = JSON.parse(event.data);
      } catch {
        /* keep-alive or malformed payload */
      }
      for (const fn of listeners) fn(type, data);
    });
  }
}

/** Subscribes to server events; one shared EventSource for the whole app. */
export function subscribe(fn) {
  listeners.add(fn);
  ensureEventSource();
  return () => listeners.delete(fn);
}

/**
 * Loads data with `loader`, reloads whenever the server says the dashboard
 * changed, and polls every 60 s as a fallback in case the event stream drops.
 */
export function useLiveData(loader) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  const errorRef = useRef(null);

  const load = useCallback(async () => {
    try {
      const data = await loaderRef.current();
      errorRef.current = null;
      setState({ data, error: null, loading: false });
    } catch (error) {
      errorRef.current = error;
      setState((s) => ({ data: s.data, error, loading: false }));
    }
  }, []);

  useEffect(() => {
    load();
    const unsubscribe = subscribe((type) => {
      if (type === 'dashboard' || (type === 'status' && errorRef.current)) load();
    });
    const poll = setInterval(load, 60_000);
    return () => {
      unsubscribe();
      clearInterval(poll);
    };
  }, [load]);

  return { ...state, reload: load };
}

/**
 * How "Send WhatsApp" works on this server: { mode: 'web' | 'cloud' | 'demo', tracked }.
 * Tracked modes send through the WhatsApp API and get delivery ticks back; 'web' opens WhatsApp Web.
 * null until it has loaded (it is fetched once).
 */
let whatsappInfoPromise = null;
export function useWhatsAppInfo() {
  const [info, setInfo] = useState(null);
  useEffect(() => {
    let alive = true;
    whatsappInfoPromise ??= getWhatsAppInfo().catch((err) => {
      whatsappInfoPromise = null;
      throw err;
    });
    whatsappInfoPromise.then((i) => alive && setInfo(i)).catch(() => alive && setInfo({ mode: 'web', tracked: false, demo: false }));
    return () => {
      alive = false;
    };
  }, []);
  return info;
}

/** Calls `fn(event)` whenever WhatsApp reports that a message moved on (delivered, read or failed). */
export function useWhatsAppEvents(fn) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => subscribe((type, data) => type === 'whatsapp' && data && ref.current(data)), []);
}

/** Tally connection status, kept current from the event stream. */
export function useTallyStatus() {
  const [status, setStatus] = useState(null);
  useEffect(() => {
    let alive = true;
    getStatus()
      .then((s) => alive && setStatus(s))
      .catch(() => {});
    const unsubscribe = subscribe((_type, data) => {
      if (data && 'connected' in data) setStatus(data);
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);
  return [status, setStatus];
}

/** Re-renders every `ms` so relative times stay fresh. */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

// ----------------------------------------------------------------- router

function parseHash() {
  const raw = window.location.hash.replace(/^#\/?/, '');
  const [path, query = ''] = raw.split('?');
  return { path: path || 'dashboard', params: new URLSearchParams(query) };
}

export function useHashRoute() {
  const [route, setRoute] = useState(parseHash);
  useEffect(() => {
    const onChange = () => setRoute(parseHash());
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}

export function navigate(path) {
  window.location.hash = `#/${path.replace(/^#?\/?/, '')}`;
}

// ------------------------------------------------------------------ toast

export function useToast() {
  const [toast, setToast] = useState(null);
  const timer = useRef(null);
  const show = useCallback((message, tone = 'green') => {
    clearTimeout(timer.current);
    setToast({ message, tone, id: Date.now() });
    timer.current = setTimeout(() => setToast(null), 3200);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  return [toast, show];
}
