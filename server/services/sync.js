// Polls TallyPrime and keeps the latest snapshot in memory.
//
// Events on `syncEvents`:
//   'synced'      { changed, status }  after every successful sync
//   'sync-failed' { error, status }    when Tally is unreachable or errors
// There is deliberately no 'error' event: an 'error' emitted without a
// listener throws and would crash the process whenever Tally is offline.

import { EventEmitter } from 'node:events';
import { config } from '../config.js';
import { OFFLINE, connectorInfo, connectorPolicy } from '../agent/bridge.js';
import { tallyRequest } from '../tally/client.js';
import { requests } from '../tally/requests.js';
import {
  isoDate,
  parseBills,
  parseCashBank,
  parseCashBankLedgers,
  parseCompanies,
  parseCompanyInfo,
  parseInvoiceDetail,
  parseLedgers,
  parseSalesLines,
  parseStockItems,
  parseVouchers,
  startOfDay,
} from '../tally/parse.js';
import { recordSnapshot } from '../store/db.js';

export const syncEvents = new EventEmitter();

let snapshot = null;
let fingerprint = null;
const warnings = { ledgers: {}, stock: {}, salesLines: {}, cashBankLedgers: {} }; // the last message of each optional request, so it is logged once

/** Voucher history window: drives last payments, invoices and receipts. */
export const HISTORY_DAYS = 365;
let inflight = null;
let timer = null;
let status = {
  connected: false,
  company: null,
  tallyUrl: config.tallyUrl,
  lastSyncAt: null,
  lastAttemptAt: null,
  lastError: null,
  durationMs: null,
  syncIntervalMs: config.syncIntervalMs,
};

const round2 = (n) => Math.round(n * 100) / 100;
const sum = (list) => round2(list.reduce((s, x) => s + x.amount, 0));

/** How often to sync, and whether to at all. With the Tally Connector, its window decides ("Auto sync", "Sync every N minutes"). */
const syncPolicy = () => (config.connector.enabled ? connectorPolicy() : { auto: true, intervalMs: config.syncIntervalMs });

export const getSnapshot = () => snapshot;
export function getStatus() {
  const current = { ...status, syncIntervalMs: syncPolicy().intervalMs, syncing: Boolean(inflight) };
  // A connector that has gone quiet means TallyPrime is out of reach now, whatever the last sync said
  // (with a long sync interval the next sync could be a long way off).
  if (config.connector.enabled && !connectorInfo().online) {
    current.connected = false;
    current.lastError = current.lastError ?? OFFLINE;
  }
  return current;
}

export function totalsOf(snap) {
  const receivables = sum(snap.receivables);
  const payables = sum(snap.payables);
  return {
    receivables,
    payables,
    cashAndBank: snap.cashBank.total,
    net: round2(receivables - payables),
    receivableBills: snap.receivables.length,
    payableBills: snap.payables.length,
    vouchers: snap.vouchers.length,
    voucherTotal: sum(snap.vouchers),
  };
}

async function runSync() {
  const started = Date.now();
  const opts = { company: config.tallyCompany };
  const call = (xml) => tallyRequest(xml, { url: config.tallyUrl, timeoutMs: config.tallyTimeoutMs });
  const now = new Date();
  const today = startOfDay(now);
  const historyFrom = new Date(today.getFullYear(), today.getMonth(), today.getDate() - HISTORY_DAYS);
  status.lastAttemptAt = now.toISOString();

  try {
    // Ask which companies are open first, on its own. TallyPrime can crash (c0000005) when a report is asked for
    // while it is still starting up with no company loaded, so nothing else is sent until one is open.
    const companies = await call(requests.companies(opts));
    if (parseCompanies(companies).length === 0) {
      throw new Error('No company is open in TallyPrime yet. Open your company in TallyPrime and the dashboard will read it.');
    }

    // One request at a time: TallyPrime answers one thing at a time anyway, and a pile of simultaneous requests
    // is what its startup and busy moments cope with worst.
    const rec = await call(requests.billsReceivable(opts));
    const pay = await call(requests.billsPayable(opts));
    const groups = await call(requests.cashBankGroups(opts));
    const vouchers = await call(requests.vouchers({ ...opts, from: historyFrom, to: today }));
    // The next three are optional: a TallyPrime that rejects one of them must not break the whole sync.
    const optional = async (xml, what, warned) => {
      try {
        return await call(xml);
      } catch (err) {
        if (warned.message !== err.message) console.warn(`[sync] ${what} unavailable: ${err.message}`);
        warned.message = err.message;
        return null;
      }
    };
    const ledgers = await optional(requests.partyLedgers(opts), 'Party ledgers', warnings.ledgers); // groups and vendor advances
    const stock = await optional(requests.stockItems(opts), 'Stock items', warnings.stock); // the inventory figures
    const salesLines = await optional(requests.salesLines({ ...opts, from: historyFrom, to: today }), 'Sales lines', warnings.salesLines); // "sold" on Stock Items
    const cashBankLedgers = await optional(requests.cashBankLedgers(opts), 'Cash and bank accounts', warnings.cashBankLedgers); // the Cash & Bank page

    const companyNames = parseCompanies(companies);
    const company = config.tallyCompany || companyNames[0] || 'TallyPrime';

    snapshot = {
      company,
      fetchedAt: now.toISOString(),
      receivables: parseBills(rec, 'receivable', today),
      payables: parseBills(pay, 'payable', today),
      cashBank: parseCashBank(groups),
      cashBankLedgers: cashBankLedgers ? parseCashBankLedgers(cashBankLedgers) : null, // null: this TallyPrime would not list them
      vouchers: parseVouchers(vouchers),
      ledgers: ledgers ? parseLedgers(ledgers) : [],
      companyInfo: parseCompanyInfo(companies, company),
      stock: stock ? parseStockItems(stock) : null,
      salesLines: salesLines ? parseSalesLines(salesLines) : null,
      salesSince: isoDate(historyFrom),
    };

    const totals = totalsOf(snapshot);
    const nextFingerprint = JSON.stringify(totals);
    const changed = nextFingerprint !== fingerprint;
    fingerprint = nextFingerprint;
    // Saving the daily totals is the database's job: if Postgres is down, say so
    // but keep the (successful) Tally sync.
    await recordSnapshot({
      receivables: totals.receivables,
      payables: totals.payables,
      cashAndBank: totals.cashAndBank,
      net: totals.net,
    }).catch((err) => console.warn(`[sync] Could not save today's totals to Postgres: ${err.message}`));

    const wasConnected = status.connected;
    status = {
      ...status,
      connected: true,
      company,
      lastSyncAt: new Date().toISOString(),
      lastError: null,
      durationMs: Date.now() - started,
    };
    if (!wasConnected) console.log(`[sync] Connected to TallyPrime at ${config.tallyUrl} (${company})`);
    if (changed) console.log(`[sync] Data changed: receivables ${totals.receivables}, payables ${totals.payables}, cash ${totals.cashAndBank}`);

    syncEvents.emit('synced', { changed, status: getStatus() });
    return { ok: true, changed };
  } catch (err) {
    const wasConnected = status.connected;
    const message = err?.message ?? String(err);
    if (wasConnected || status.lastError !== message) console.warn(`[sync] ${message}`);
    status = { ...status, connected: false, lastError: message, durationMs: Date.now() - started };
    syncEvents.emit('sync-failed', { error: message, status: getStatus() });
    return { ok: false, error: message };
  }
}

/** Runs a sync now; concurrent callers share the one in flight. */
export function syncNow() {
  if (!inflight) {
    inflight = runSync().finally(() => {
      inflight = null;
    });
  }
  return inflight;
}

/** Polls every SYNC_INTERVAL_MS; retries sooner (≤ 5 s) while disconnected. */
export function startSyncLoop() {
  const tick = async () => {
    const { auto, intervalMs } = syncPolicy();
    // With Auto sync off, only people ask for a sync (the connector's "Sync now"), except to fill an empty dashboard.
    const result = auto || !snapshot ? await syncNow() : { ok: true };
    const delay = result.ok ? (auto ? intervalMs : 5000) : Math.min(intervalMs, 5000);
    timer = setTimeout(tick, delay);
  };
  tick();
}

export function stopSyncLoop() {
  clearTimeout(timer);
}

// ------------------------------------------------------ invoice details

const detailCache = new Map();
syncEvents.on('synced', ({ changed }) => changed && detailCache.clear());

/**
 * Fetches one sales invoice (stock lines, taxes, buyer) from Tally on demand.
 * `date` (YYYY-MM-DD) narrows the voucher period to that day.
 */
export async function fetchInvoiceDetail(number, date) {
  const key = `${number}|${date}`;
  if (detailCache.has(key)) return detailCache.get(key);
  const [y, m, d] = date.split('-').map(Number);
  const xml = requests.invoiceDetail({ company: config.tallyCompany, number, date: new Date(y, m - 1, d) });
  const detail = parseInvoiceDetail(await tallyRequest(xml, { url: config.tallyUrl, timeoutMs: config.tallyTimeoutMs }));
  if (detail) {
    detailCache.set(key, detail);
    if (detailCache.size > 200) detailCache.delete(detailCache.keys().next().value);
  }
  return detail;
}
