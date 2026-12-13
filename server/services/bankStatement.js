// Reads a bank statement file (.xls, .xlsx or .csv) into transactions.
//
// Banks lay statements out differently: a few lines about the account first, then a header row, then one row per
// transaction (Date, Narration, Cheque / Ref no., Withdrawal, Deposit, Balance), or one Amount column with a Dr / Cr
// marker. The header row is found by its words, so no bank has to be chosen. Dates are read day-first, as Indian banks
// write them; numbers in Excel files are read as the date they are.
//
// parseStatement(buffer, fileName) -> { lines, periodFrom, periodTo, accountEnding, bankName, warnings }
// Each line is { date: 'YYYY-MM-DD', narration, ref, debit, credit, balance, fingerprint }.

import { createHash } from 'node:crypto';
import * as XLSX from 'xlsx';

export class StatementError extends Error {
  constructor(message) {
    super(message);
    this.name = 'StatementError';
    this.status = 422;
  }
}

export const MAX_BYTES = 10 * 1024 * 1024;
const MAX_LINES = 5000;
const HEADER_SEARCH_ROWS = 80;

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const round2 = (n) => Math.round(n * 100) / 100;
const pad = (n) => String(n).padStart(2, '0');
const text = (v) => (v == null ? '' : String(v).replace(/\s+/g, ' ').trim());

// ------------------------------------------------------------------ values

function realDate(y, m, d) {
  if (!(y >= 1990 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null;
}

/** A date cell as 'YYYY-MM-DD', or null when the cell is not a date. */
export function parseDate(value) {
  if (value == null || value === '') return null;
  if (value instanceof Date) return realDate(value.getFullYear(), value.getMonth() + 1, value.getDate());
  if (typeof value === 'number') {
    if (value < 20000 || value > 80000) return null;
    const c = XLSX.SSF.parse_date_code(value);
    return c ? realDate(c.y, c.m, c.d) : null;
  }
  const s = text(value).replace(/[T ]\d{1,2}:\d{2}(:\d{2})?(\.\d+)?\s*(am|pm)?$/i, '');
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) return realDate(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{2}|\d{4})$/);
  if (m) {
    let [, a, b, y] = m;
    y = y.length === 2 ? 2000 + Number(y) : Number(y);
    a = Number(a);
    b = Number(b);
    // Day first, as Indian banks write it; a second number above 12 can only be the day.
    return b > 12 && a <= 12 ? realDate(y, a, b) : realDate(y, b, a);
  }
  m = s.match(/^(\d{1,2})[-/. ]([A-Za-z]{3})[A-Za-z]*[-/. ,]+(\d{2}|\d{4})$/);
  if (m && MONTHS[m[2].toLowerCase()]) return realDate(m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]), MONTHS[m[2].toLowerCase()], Number(m[1]));
  return null;
}

/**
 * An amount cell as a number (0 when empty): "1,23,456.78", "(500.00)", "₹ 1,000.00", 250.
 * With `drIsNegative`, a trailing "Dr" makes it negative (a balance that is overdrawn).
 */
export function parseAmount(value, { drIsNegative = false } = {}) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  let s = text(value);
  if (!s || /^[-–—]+$/.test(s)) return 0;
  let sign = 1;
  if (/^\(.*\)$/.test(s)) {
    sign = -1;
    s = s.slice(1, -1);
  }
  if (drIsNegative && /dr\.?$/i.test(s)) sign *= -1;
  s = s.replace(/(cr|dr)\.?$/i, '').replace(/[₹,\s]|^rs\.?/gi, '');
  if (s.startsWith('-')) {
    sign *= -1;
    s = s.slice(1);
  }
  const n = Number(s);
  return Number.isFinite(n) ? sign * n : 0;
}

// ------------------------------------------------------------------ the file

function decodeText(buffer) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.subarray(2).toString('utf16le');
  return buffer.toString('utf8').replace(/^﻿/, '');
}

/** Every sheet of the file as rows of cells. */
function readSheets(buffer, fileName) {
  const ext = /\.([a-z0-9]+)$/i.exec(fileName)?.[1]?.toLowerCase() ?? '';
  // A real spreadsheet starts with "PK" (.xlsx) or the old Office signature (.xls); a ".xls" some banks send is HTML or XML.
  const binary = (buffer[0] === 0x50 && buffer[1] === 0x4b) || (buffer[0] === 0xd0 && buffer[1] === 0xcf);
  const isText = !binary && !['xls', 'xlsx', 'xlsm'].includes(ext);
  let wb;
  try {
    // raw: true keeps CSV cells as the text they are, so "08/12/2026" is not guessed at as month-first.
    wb = isText ? XLSX.read(decodeText(buffer), { type: 'string', raw: true }) : XLSX.read(buffer, { type: 'buffer', cellDates: false });
  } catch {
    throw new StatementError('This file could not be opened. Upload the statement as .xls, .xlsx or .csv.');
  }
  return wb.SheetNames.map((name) => XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: '', blankrows: false }));
}

// ------------------------------------------------------------------ the table

const norm = (v) => text(v).toLowerCase().replace(/[._*]/g, ' ').replace(/\s+/g, ' ').trim();

/** What a header cell is, from its words (null when it is none of the columns that matter). */
function roleOf(cell) {
  const h = norm(cell);
  if (!h) return null;
  if (/^(txn|tran|trans|transaction)? ?date$|^date$|^posting date$|^booking date$|^txn dt$|^tran dt$|posted date/.test(h)) return 'date';
  if (/^value d(ate|t)$/.test(h)) return 'valueDate';
  if (/^(dr ?\/ ?cr|cr ?\/ ?dr|debit ?\/ ?credit|credit ?\/ ?debit|dr cr|type|txn type|transaction type|cr dr indicator|indicator)$/.test(h)) return 'type';
  if (/withdrawal|debit|^dr( amount| amt)?$|paid out|money out|outflow/.test(h)) return 'debit';
  if (/deposit|credit|^cr( amount| amt)?$|paid in|money in|inflow/.test(h)) return 'credit';
  if (/^(transaction |txn )?amount( \(?(inr|rs)\)?)?$|^amt$/.test(h)) return 'amount';
  if (/balance|^bal$|closing/.test(h)) return 'balance';
  if (/narration|description|particulars|remarks|transaction details|details/.test(h)) return 'narration';
  if (/chq|cheque|instrument|ref|utr|tran\w* id/.test(h)) return 'ref';
  return null;
}

/** The header row: which row it is and which column plays which part. */
function findHeader(rows) {
  for (let r = 0; r < Math.min(rows.length, HEADER_SEARCH_ROWS); r += 1) {
    const cols = {};
    const narration = [];
    rows[r].forEach((cell, c) => {
      const role = roleOf(cell);
      if (!role) return;
      if (role === 'narration') narration.push(c);
      else if (!(role in cols)) cols[role] = c;
    });
    const date = cols.date ?? cols.valueDate;
    const hasMoney = 'debit' in cols || 'credit' in cols || 'amount' in cols;
    if (date !== undefined && hasMoney && (narration.length || 'ref' in cols)) return { row: r, cols: { ...cols, date }, narration };
  }
  return null;
}

function readLines(rows, header) {
  const { cols, narration } = header;
  const out = [];
  for (let r = header.row + 1; r < rows.length; r += 1) {
    const row = rows[r];
    const date = parseDate(row[cols.date]);
    const words = [...new Set(narration.map((c) => text(row[c])).filter(Boolean))].join(' ');
    const ref = cols.ref === undefined ? '' : text(row[cols.ref]);

    let debit = 0;
    let credit = 0;
    if ('amount' in cols && !('debit' in cols) && !('credit' in cols)) {
      // One Amount column: the Dr / Cr marker is in its own column, after the figure ("500.00 Dr"), or the sign says it.
      const cell = row[cols.amount];
      const amount = Math.abs(parseAmount(cell));
      const kind = 'type' in cols ? norm(row[cols.type]) : /(dr|cr)\.?\s*$/i.exec(text(cell))?.[1]?.toLowerCase() ?? '';
      if (/^(dr|d|debit|w|withdrawal)\b/.test(kind)) debit = amount;
      else if (/^(cr|c|credit|d(ep|eposit))\b/.test(kind)) credit = amount;
      else if (!kind && parseAmount(cell) < 0) debit = amount;
      else if (!kind) credit = amount;
    } else {
      debit = cols.debit === undefined ? 0 : parseAmount(row[cols.debit]);
      credit = cols.credit === undefined ? 0 : parseAmount(row[cols.credit]);
      if (debit < 0) debit = -debit; // some exports sign the withdrawal column
      if (credit < 0) credit = -credit;
    }
    const balance = cols.balance === undefined || text(row[cols.balance]) === '' ? null : parseAmount(row[cols.balance], { drIsNegative: true });

    if (!date) {
      // A long narration that wraps onto the next row: no date, no money, only words.
      const prev = out[out.length - 1];
      const onlyWords = !row.some((v, c) => !narration.includes(c) && text(v) !== '');
      if (prev && words && onlyWords && !debit && !credit && !/^(opening|closing|total|statement|end of|page|generated|this is)/i.test(words)) {
        prev.narration = `${prev.narration} ${words}`.trim();
      }
      continue;
    }
    if (!debit && !credit) continue; // an opening or closing balance row
    if (debit && credit) {
      const net = round2(credit - debit);
      debit = net < 0 ? -net : 0;
      credit = net > 0 ? net : 0;
      if (!debit && !credit) continue;
    }
    out.push({ date, narration: words, ref, debit: round2(debit), credit: round2(credit), balance });
    if (out.length > MAX_LINES) throw new StatementError(`This statement has more than ${MAX_LINES} transactions. Upload it in smaller periods.`);
  }
  return out;
}

/** How many lines do not follow from the line before them (the running balance should always add up). */
function balanceBreaks(list, flip = false) {
  let breaks = 0;
  let checked = 0;
  for (let i = 1; i < list.length; i += 1) {
    const [p, l] = [list[i - 1], list[i]];
    if (p.balance == null || l.balance == null) continue;
    checked += 1;
    const move = flip ? l.debit - l.credit : l.credit - l.debit;
    if (Math.abs(p.balance + move - l.balance) > 0.02) breaks += 1;
  }
  return { breaks, checked };
}

// -------------------------------------------------------------------- facts

const BANKS = [
  ['HDFC', /hdfc/i], ['ICICI', /icici/i], ['State Bank of India', /\bsbi\b|state bank/i], ['Axis', /\baxis\b/i], ['Kotak', /kotak/i],
  ['Yes Bank', /yes bank/i], ['IDFC First', /idfc/i], ['Punjab National Bank', /punjab national|\bpnb\b/i], ['Bank of Baroda', /bank of baroda|\bbob\b/i],
  ['Canara', /canara/i], ['Union Bank', /union bank/i], ['IndusInd', /indusind/i], ['Federal Bank', /federal bank/i], ['RBL', /\brbl\b/i], ['Bandhan', /bandhan/i],
];

function facts(rows, header, fileName) {
  const top = rows
    .slice(0, header.row)
    .flat()
    .map(text)
    .filter(Boolean)
    .join(' | ');
  const haystack = `${top} | ${fileName}`;
  const bankName = BANKS.find(([, re]) => re.test(haystack))?.[0] ?? '';
  const account = /(?:a\/c|account)(?:\s*(?:no|number|num))?\.?\s*[:#-]?\s*([X*\d]{6,})/i.exec(haystack)?.[1] ?? /([X*]{3,}\d{3,6})/i.exec(haystack)?.[1] ?? '';
  const digits = /(\d{4})\D*$/.exec(account)?.[1] ?? '';
  return { bankName, accountEnding: digits };
}

/** A line's identity, to recognise it when the same statement (or an overlapping one) is uploaded again. */
export function fingerprint(line) {
  const words = line.narration.toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim().slice(0, 60);
  return createHash('sha1').update(`${line.date}|${line.debit}|${line.credit}|${line.ref.toUpperCase()}|${words}`).digest('hex').slice(0, 20);
}

// --------------------------------------------------------------------- main

export function parseStatement(buffer, fileName = '') {
  if (!buffer?.length) throw new StatementError('The file is empty.');
  if (buffer.length > MAX_BYTES) throw new StatementError('The file is larger than 10 MB. Upload the statement in smaller periods.');

  let best = null;
  for (const rows of readSheets(buffer, fileName)) {
    const header = findHeader(rows);
    if (!header) continue;
    const list = readLines(rows, header);
    if (!best || list.length > best.list.length) best = { rows, header, list };
  }
  if (!best) {
    throw new StatementError('I could not find the transactions in this file. It needs a header row with columns such as Date, Narration, Withdrawal and Deposit (or Amount with Dr/Cr).');
  }
  if (!best.list.length) throw new StatementError('The file has the right columns but no transactions in it.');

  let list = best.list;
  const warnings = [];

  // Some banks list the newest transaction first: put them in the order they happened.
  if (list[0].date > list[list.length - 1].date) list = [...list].reverse();

  // A balance that never adds up usually means the withdrawal and deposit columns are the wrong way round.
  const straight = balanceBreaks(list);
  if (straight.checked >= 3 && straight.breaks > straight.checked * 0.5) {
    const flipped = balanceBreaks(list, true);
    if (flipped.breaks < straight.breaks / 2) {
      list = list.map((l) => ({ ...l, debit: l.credit, credit: l.debit }));
      warnings.push('Withdrawals and deposits looked swapped (the running balance only adds up that way), so they were swapped back.');
    } else {
      warnings.push(`The running balance does not add up on ${straight.breaks} of ${straight.checked} lines. Check the amounts before posting.`);
    }
  } else if (straight.breaks) {
    warnings.push(`The running balance does not add up on ${straight.breaks} of ${straight.checked} lines. Check those amounts.`);
  }

  const { bankName, accountEnding } = facts(best.rows, best.header, fileName);
  const dates = list.map((l) => l.date).sort();
  return {
    lines: list.map((l) => ({ ...l, fingerprint: fingerprint(l) })),
    periodFrom: dates[0],
    periodTo: dates[dates.length - 1],
    bankName,
    accountEnding,
    warnings,
  };
}
