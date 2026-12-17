import { XMLParser } from 'fast-xml-parser';
import { BridgeError, bridge } from '../agent/bridge.js';

// Tags Tally may return once or many times; always parse them as arrays so a
// single bill / group / voucher does not turn into a bare object.
const ARRAY_TAGS = new Set([
  'BILLFIXED', 'BILLCL', 'BILLDUE', 'BILLOVERDUE', 'GROUP', 'LEDGER', 'VOUCHER', 'COMPANY',
  'ALLLEDGERENTRIES.LIST', 'LEDGERENTRIES.LIST', 'BILLALLOCATIONS.LIST', 'BANKALLOCATIONS.LIST',
  'ALLINVENTORYENTRIES.LIST', 'INVENTORYENTRIES.LIST', 'BATCHALLOCATIONS.LIST', 'ADDRESS', 'BASICBUYERADDRESS',
]);

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  isArray: (name) => ARRAY_TAGS.has(name),
});

export class TallyError extends Error {
  constructor(message, { code = 'TALLY_ERROR', cause } = {}) {
    super(message, { cause });
    this.name = 'TallyError';
    this.code = code;
  }
}

/**
 * Tally sometimes emits control characters (raw or as &#4; style references)
 * that are illegal in XML 1.0 and make parsers choke. Remove them, keeping
 * tab, LF and CR.
 */
export function sanitizeXml(text) {
  return text
    .replace(/^﻿/, '')
    .replace(/&#(x[0-9a-f]+|\d+);/gi, (match, code) => {
      const n = code[0].toLowerCase() === 'x' ? parseInt(code.slice(1), 16) : Number(code);
      return n < 32 && n !== 9 && n !== 10 && n !== 13 ? '' : match;
    })
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
}

function decode(buffer) {
  // TallyPrime answers in UTF-8 by default, but some setups send UTF-16LE.
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.subarray(2).toString('utf16le');
  return buffer.toString('utf8');
}

function findLineError(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 6) return null;
  if (node.LINEERROR != null) {
    const v = node.LINEERROR;
    return typeof v === 'object' ? v['#text'] ?? JSON.stringify(v) : String(v);
  }
  for (const value of Object.values(node)) {
    const found = findLineError(value, depth + 1);
    if (found) return found;
  }
  return null;
}

/** Every LINEERROR text in a parsed response (an import can report several). */
function collectLineErrors(node, out = [], depth = 0) {
  if (!node || typeof node !== 'object' || depth > 8) return out;
  for (const [key, value] of Object.entries(node)) {
    if (key === 'LINEERROR') {
      for (const v of Array.isArray(value) ? value : [value]) out.push(String(typeof v === 'object' ? v?.['#text'] ?? JSON.stringify(v) : v).trim());
    } else if (value && typeof value === 'object') collectLineErrors(value, out, depth + 1);
  }
  return out;
}

/** POSTs the XML and returns the parsed document (no checks on what TallyPrime answered). */
async function exchange(xml, { url, timeoutMs }) {
  let text;
  if (bridge.enabled) {
    // The Tally Connector on the Tally PC makes the call and sends TallyPrime's answer back.
    try {
      text = decode(await bridge.request(xml, timeoutMs));
    } catch (err) {
      throw err instanceof BridgeError ? new TallyError(err.message, { code: err.code }) : err;
    }
  } else {
    text = await fetchText(xml, { url, timeoutMs });
  }

  let doc;
  try {
    doc = parser.parse(sanitizeXml(text));
  } catch (err) {
    throw new TallyError(`TallyPrime sent a response that is not valid XML: ${err.message}`, { code: 'PARSE', cause: err });
  }
  return doc;
}

/** POSTs the XML to TallyPrime itself and returns its answer as text. */
async function fetchText(xml, { url, timeoutMs }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let text;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/xml; charset=utf-8' },
      body: xml,
      signal: controller.signal,
    });
    if (!res.ok) throw new TallyError(`TallyPrime returned HTTP ${res.status} ${res.statusText}`.trim(), { code: 'HTTP' });
    text = decode(Buffer.from(await res.arrayBuffer()));
  } catch (err) {
    if (err instanceof TallyError) throw err;
    if (err.name === 'AbortError') {
      throw new TallyError(`TallyPrime did not respond within ${Math.round(timeoutMs / 1000)}s at ${url}`, {
        code: 'TIMEOUT',
        cause: err,
      });
    }
    const code = err.cause?.code ?? err.code;
    if (code === 'ECONNREFUSED') {
      throw new TallyError(
        `Cannot reach TallyPrime at ${url}. Make sure TallyPrime is running with a company open and its HTTP server enabled on this port.`,
        { code: 'ECONNREFUSED', cause: err },
      );
    }
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
      throw new TallyError(`Cannot resolve the TallyPrime host in ${url}.`, { code, cause: err });
    }
    throw new TallyError(`Request to TallyPrime failed: ${err.cause?.message ?? err.message}`, { code: code ?? 'NETWORK', cause: err });
  } finally {
    clearTimeout(timer);
  }
  return text;
}

/**
 * POST an XML request to TallyPrime and return the parsed <ENVELOPE>.
 * Throws a TallyError with a readable message on connection problems,
 * timeouts, HTTP errors and Tally LINEERRORs.
 */
export async function tallyRequest(xml, opts) {
  const doc = await exchange(xml, opts);
  if (typeof doc.RESPONSE === 'string' && !doc.ENVELOPE) {
    throw new TallyError(`TallyPrime: ${doc.RESPONSE}`, { code: 'RESPONSE' });
  }
  const lineError = findLineError(doc);
  if (lineError) throw new TallyError(`TallyPrime: ${lineError}`, { code: 'LINEERROR' });

  return doc.ENVELOPE ?? {};
}

const count = (v) => Number(typeof v === 'object' ? v?.['#text'] : v) || 0;
const plain = (v) => String(typeof v === 'object' ? v?.['#text'] ?? '' : v ?? '').trim();

/**
 * POST an import (vouchers or masters) and return TallyPrime's counters:
 * { created, altered, deleted, cancelled, ignored, errors, lastVchId, vchNumber }.
 * Throws a TallyError when TallyPrime reports an error for it, with Tally's own message.
 */
export async function tallyImport(xml, opts) {
  const doc = await exchange(xml, opts);
  const lineErrors = collectLineErrors(doc);
  // TallyPrime itself nests a voucher import's counters one level deeper, under <IMPORTRESULT>.
  const body = doc.ENVELOPE?.BODY?.DATA;
  const nested = [body?.IMPORTRESULT].flat()[0];
  const data = doc.RESPONSE ?? nested ?? body ?? {};
  const fail = (message, code = 'LINEERROR') => {
    // TallyPrime without a licence words its date limit as a missing date.
    const clear = /voucher date is missing/i.test(message)
      ? 'it did not accept the voucher date. TallyPrime without a licence (Educational mode) only takes vouchers dated the 1st, 2nd or 31st of a month. Change the date, or activate the licence.'
      : message;
    throw new TallyError(`TallyPrime: ${clear}`, { code });
  };

  if (typeof data === 'string' && data.trim()) fail(data.trim(), 'RESPONSE'); // e.g. "DESC not found"
  const counters = typeof data === 'object' ? data : {};
  const result = {
    created: count(counters.CREATED),
    altered: count(counters.ALTERED),
    deleted: count(counters.DELETED),
    cancelled: count(counters.CANCELLED),
    ignored: count(counters.IGNORED),
    errors: count(counters.ERRORS),
    exceptions: count(counters.EXCEPTIONS), // how TallyPrime itself reports a record it would not take
    lastVchId: plain(counters.LASTVCHID),
    vchNumber: plain(counters.VCHNUMBER),
  };
  if (lineErrors.length || result.errors > 0 || result.exceptions > 0) {
    fail([...new Set(lineErrors)].join(' ') || 'it did not accept the entry (the details are in Tally.imp in the TallyPrime folder)');
  }
  if (!(result.created || result.altered || result.deleted || result.cancelled || count(counters.COMBINED))) {
    fail(result.ignored ? 'it ignored the entry, which usually means it already exists' : 'it did not save the entry, and gave no reason');
  }
  return result;
}

/** GET / — TallyPrime replies "<RESPONSE>TallyPrime Server is Running</RESPONSE>". */
export async function pingTally({ url, timeoutMs }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    return /running/i.test(await res.text());
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
