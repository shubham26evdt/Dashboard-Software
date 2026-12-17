// Import (write) support for the mock TallyPrime.
//
// The connector sends vouchers and masters with TALLYREQUEST "Import". This module checks them the way
// TallyPrime does (balanced vouchers, ledgers and groups that exist, no duplicate voucher numbers), keeps
// what was accepted, and applies it to the demo books so the next sync reads it back. What was accepted is
// saved in data/mock-tally-state.json, so restarting the mock does not make TallyPrime "forget" it.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { XMLParser } from 'fast-xml-parser';
import { addDays, allLedgers, groupBalances, stockSummary } from './data.js';

// MOCK_TALLY_STATE keeps a test run's books somewhere else, so they do not end up in the next demo.
const FILE = process.env.MOCK_TALLY_STATE || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'mock-tally-state.json');

const empty = () => ({ nextId: 1000, vouchers: [], ledgers: [], stockItems: [], units: [], stockGroups: [], ledgerEdits: {} });
let state = empty();

export function loadState() {
  try {
    state = { ...empty(), ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
  } catch {
    state = empty();
  }
  return state;
}

function saveState() {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(state, null, 1));
}

export function resetState() {
  state = empty();
  fs.rmSync(FILE, { force: true });
}

export const importedCounts = () => ({
  vouchers: state.vouchers.length,
  ledgers: state.ledgers.length,
  stockItems: state.stockItems.length,
});

/** Everything that was imported, for inspecting what TallyPrime was sent (a demo helper, not part of Tally). */
export const importedState = () => ({
  vouchers: state.vouchers.map((v) => ({
    id: v.id, type: v.type, number: v.number, date: v.date, party: v.party, cancelled: v.cancelled, narration: v.narration,
    amount: Math.round(v.entries.filter((e) => e.amount > 0).reduce((s, e) => s + e.amount, 0) * 100) / 100 || Math.round(v.inventory.filter((l) => l.dir !== 'in').reduce((s, l) => s + Math.abs(l.amount), 0) * 100) / 100,
    ledgers: v.entries.map((e) => [e.ledger, e.amount, ...e.allocations.map((a) => `${a.type}:${a.ref}:${a.amount}`)]),
    items: v.inventory.map((l) => [l.name, l.dir, l.qty, l.amount]),
  })),
  ledgers: state.ledgers,
  stockItems: state.stockItems,
  units: state.units.map((u) => u.name),
  stockGroups: state.stockGroups.map((g) => g.name),
  ledgerEdits: state.ledgerEdits,
});

// ------------------------------------------------------------------ parsing

const LIST_TAGS = ['VOUCHER', 'LEDGER', 'STOCKITEM', 'UNIT', 'STOCKGROUP', 'TALLYMESSAGE'];
const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  isArray: (name) => name.endsWith('.LIST') || LIST_TAGS.includes(name),
});

const txt = (n) => (n == null ? '' : typeof n === 'object' ? String(n['#text'] ?? '') : String(n));
const arr = (n) => (n == null ? [] : Array.isArray(n) ? n : [n]);
const num = (n) => {
  const v = Number(String(txt(n)).replace(/,/g, '').replace(/[^\d.+-]/g, ''));
  return Number.isFinite(v) ? v : 0;
};
const round2 = (n) => Math.round(n * 100) / 100;
const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

/** Every <VOUCHER>, <LEDGER> ... in the request, in the order Tally's messages list them. */
function messagesOf(xml) {
  const doc = parser.parse(xml);
  const found = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node)) {
      if (key === 'TALLYMESSAGE') {
        for (const m of value) for (const [tagName, items] of Object.entries(m)) if (LIST_TAGS.includes(tagName)) for (const item of arr(items)) found.push({ tag: tagName, item });
      } else if (typeof value === 'object') walk(value);
    }
  };
  walk(doc);
  return found;
}

// ------------------------------------------------------------------- masters

const KNOWN_GROUPS = [
  'Sales Accounts', 'Purchase Accounts', 'Direct Expenses', 'Indirect Expenses', 'Direct Incomes', 'Indirect Incomes', 'Duties & Taxes',
  'Current Assets', 'Current Liabilities', 'Fixed Assets', 'Capital Account', 'Loans (Liability)', 'Bank Accounts', 'Cash-in-Hand',
  'Sundry Debtors', 'Sundry Creditors', 'Bank OD A/c', 'Investments', 'Provisions', 'Reserves & Surplus', 'Stock-in-Hand',
  'Deposits (Asset)', 'Loans & Advances (Asset)', 'Suspense A/c', 'Secured Loans', 'Unsecured Loans',
  'Debtors - Wholesale', 'Debtors - Retail', 'Debtors - Distributors',
];

function groupExists(books, name) {
  return [...KNOWN_GROUPS, ...groupBalances(books).map((g) => g.name)].some((g) => same(g, name));
}

const ledgerNames = (books) => allLedgers(books).map((l) => l.name);
const hasLedger = (books, name) => ledgerNames(books).some((n) => same(n, name));

function nameOf(item) {
  const fromList = arr(item['NAME.LIST'])[0]?.NAME;
  return txt(arr(fromList)[0] ?? item['@NAME'] ?? item.NAME).trim();
}

function importLedger(books, item, action, out) {
  const target = txt(item['@NAME']).trim() || nameOf(item);
  const name = nameOf(item) || target;
  const parent = txt(item.PARENT).trim();
  // Only what was sent: an alter that leaves a detail out does not wipe it.
  const sent = Object.fromEntries(
    Object.entries({
      address: arr(item['ADDRESS.LIST'])[0]?.ADDRESS,
      pincode: item.PINCODE,
      state: item.LEDSTATENAME,
      country: item.COUNTRYNAME,
      registrationType: item.GSTREGISTRATIONTYPE,
    }).filter(([, v]) => v !== undefined).map(([k, v]) => [k, txt(arr(v)[0])]),
  );

  if (/^create$/i.test(action)) {
    if (!name) return out.error('Ledger name is required');
    if (!parent) return out.error(`Parent group of ledger '${name}' is required`);
    if (!groupExists(books, parent)) return out.error(`Group '${parent}' does not exist!`);
    if (hasLedger(books, name)) return out.error(`Ledger '${name}' already exists!`);
    state.ledgers.push({ name, parent, opening: round2(num(item.OPENINGBALANCE)), gstin: txt(item.PARTYGSTIN), phone: txt(item.LEDGERPHONE), ...sent });
    return out.created();
  }

  const existing = state.ledgers.find((l) => same(l.name, target));

  // An alter that only sets contact details or the credit period works on any ledger, the demo company's own too.
  const contact = { email: item.EMAIL, emailCc: item.EMAILCC, mobile: item.LEDGERMOBILE, phone: item.LEDGERPHONE, creditPeriod: item.BILLCREDITPERIOD };
  const given = Object.entries(contact).filter(([, v]) => v !== undefined);
  if (/^alter$/i.test(action) && given.length && !parent && !item.OPENINGBALANCE && !arr(item['NAME.LIST']).length) {
    if (!existing && !hasLedger(books, target)) return out.error(`Ledger '${target}' does not exist!`);
    const key = (existing?.name ?? allLedgers(books).find((l) => same(l.name, target)).name);
    state.ledgerEdits[key] = { ...(state.ledgerEdits[key] ?? {}), ...Object.fromEntries(given.map(([k, v]) => [k, txt(v)])) };
    return out.altered();
  }
  if (/^delete$/i.test(action)) {
    if (!existing) return out.error(hasLedger(books, target) ? `Ledger '${target}' is part of the demo books and cannot be deleted here` : `Ledger '${target}' does not exist!`);
    if (state.vouchers.some((v) => !v.cancelled && v.entries.some((e) => same(e.ledger, existing.name)))) return out.error(`Ledger '${target}' cannot be deleted: it is used in vouchers`);
    state.ledgers = state.ledgers.filter((l) => l !== existing);
    return out.deleted();
  }
  if (!existing) return out.error(hasLedger(books, target) ? `Ledger '${target}' is part of the demo books and cannot be altered here` : `Ledger '${target}' does not exist!`);
  if (parent && !groupExists(books, parent)) return out.error(`Group '${parent}' does not exist!`);
  if (!same(name, existing.name) && hasLedger(books, name)) return out.error(`Ledger '${name}' already exists!`);
  for (const v of state.vouchers) for (const e of v.entries) if (same(e.ledger, existing.name)) e.ledger = name;
  for (const v of state.vouchers) if (v.party && same(v.party, existing.name)) v.party = name;
  Object.assign(existing, { name, parent: parent || existing.parent, opening: item.OPENINGBALANCE !== undefined ? round2(num(item.OPENINGBALANCE)) : existing.opening }, sent);
  if (item.PARTYGSTIN !== undefined) existing.gstin = txt(item.PARTYGSTIN);
  if (item.LEDGERPHONE !== undefined) existing.phone = txt(item.LEDGERPHONE);
  return out.altered();
}

const STOCK_UNITS = ['Coil', 'Nos', 'Mtr', 'Pkt'];

function importStockItem(books, item, action, out) {
  const target = txt(item['@NAME']).trim() || nameOf(item);
  const name = nameOf(item) || target;
  const unit = txt(item.BASEUNITS).trim();
  const parent = txt(item.PARENT).trim();
  const existsAnywhere = (n) => stockSummary(books).some((s) => same(s.name, n));
  const stockGroups = () => [...stockSummary(books).map((s) => s.group), ...state.stockGroups.map((g) => g.name), 'Primary'];
  const knownUnits = () => [...STOCK_UNITS, ...state.units.map((u) => u.name)];

  if (/^create$/i.test(action)) {
    if (!name) return out.error('Stock item name is required');
    if (existsAnywhere(name)) return out.error(`Stock item '${name}' already exists!`);
    if (!unit) return out.error(`Unit of stock item '${name}' is required`);
    if (!knownUnits().some((u) => same(u, unit))) return out.error(`Unit '${unit}' does not exist!`);
    if (parent && !stockGroups().some((g) => same(g, parent))) return out.error(`Stock group '${parent}' does not exist!`);
    const qty = num(item.OPENINGBALANCE);
    const rate = num(String(txt(item.OPENINGRATE)).split('/')[0]);
    state.stockItems.push({ name, group: parent || 'Primary', unit, qty, rate: rate || (qty ? Math.abs(num(item.OPENINGVALUE)) / qty : 0) });
    return out.created();
  }
  const existing = state.stockItems.find((s) => same(s.name, target));
  if (/^delete$/i.test(action)) {
    if (!existing) return out.error(`Stock item '${target}' does not exist!`);
    if (state.vouchers.some((v) => !v.cancelled && v.inventory.some((l) => same(l.name, existing.name)))) return out.error(`Stock item '${target}' cannot be deleted: it is used in vouchers`);
    state.stockItems = state.stockItems.filter((s) => s !== existing);
    return out.deleted();
  }
  if (!existing) return out.error(`Stock item '${target}' does not exist!`);
  if (!same(name, existing.name) && existsAnywhere(name)) return out.error(`Stock item '${name}' already exists!`);
  for (const v of state.vouchers) for (const l of v.inventory) if (same(l.name, existing.name)) l.name = name;
  const qty = item.OPENINGBALANCE !== undefined ? num(item.OPENINGBALANCE) : existing.qty;
  Object.assign(existing, { name, group: parent || existing.group, unit: unit || existing.unit, qty });
  if (item.OPENINGRATE !== undefined) existing.rate = num(String(txt(item.OPENINGRATE)).split('/')[0]);
  return out.altered();
}

function importSimple(list, key, item, action, out, label, parentCheck) {
  const name = nameOf(item) || txt(item['@NAME']).trim();
  if (/^delete$/i.test(action)) {
    // Only what an import created can be deleted again.
    const at = state[key].findIndex((x) => same(x.name, name));
    if (at < 0) return out.error(`${label} '${name}' does not exist or is part of the demo books`);
    if (key === 'stockGroups' && state.stockItems.some((s) => same(s.group, name))) return out.error(`${label} '${name}' cannot be deleted: stock items are under it`);
    state[key].splice(at, 1);
    return out.deleted();
  }
  if (!/^create$/i.test(action)) return out.error(`${label} '${name}' can only be created or deleted here`);
  if (!name) return out.error(`${label} name is required`);
  if (parentCheck && !parentCheck(item)) return;
  if (list().some((x) => same(x.name, name))) return out.error(`${label} '${name}' already exists!`);
  state[key].push({ name, parent: txt(item.PARENT).trim() });
  return out.created();
}

// ------------------------------------------------------------------- vouchers

const NO_ACCOUNTING = ['Stock Journal', 'Sales Order', 'Purchase Order', 'Delivery Note', 'Receipt Note'];

const parseQty = (text) => {
  const m = String(txt(text)).match(/(-?[\d.,]+)\s*(.*)$/);
  return { qty: m ? Math.abs(Number(m[1].replace(/,/g, ''))) : 0, unit: m ? m[2].trim() : '' };
};

function specFrom(item, id) {
  const type = txt(item['@VCHTYPE']) || txt(item.VOUCHERTYPENAME);
  const entries = [...arr(item['LEDGERENTRIES.LIST']), ...arr(item['ALLLEDGERENTRIES.LIST'])].map((e) => ({
    ledger: txt(e.LEDGERNAME).trim(),
    amount: round2(num(e.AMOUNT)),
    allocations: arr(e['BILLALLOCATIONS.LIST']).map((a) => ({
      ref: txt(a.NAME).trim(),
      type: txt(a.BILLTYPE).trim() || 'New Ref',
      amount: round2(num(a.AMOUNT)),
      days: parseInt(txt(a.BILLCREDITPERIOD), 10) || 0,
    })),
    bankType: txt(arr(e['BANKALLOCATIONS.LIST'])[0]?.TRANSACTIONTYPE).trim(),
  }));
  const inventory = [
    ['ALLINVENTORYENTRIES.LIST', 'order'], ['INVENTORYENTRIES.LIST', 'order'],
    ['INVENTORYENTRIESIN.LIST', 'in'], ['INVENTORYENTRIESOUT.LIST', 'out'],
  ].flatMap(([key, dir]) =>
    arr(item[key]).map((l) => {
      const { qty, unit } = parseQty(l.BILLEDQTY ?? l.ACTUALQTY);
      return { name: txt(l.STOCKITEMNAME).trim(), dir, qty, unit, amount: round2(num(l.AMOUNT)) };
    }),
  );
  // An item invoice keeps the sales ledger inside each stock line.
  for (const line of arr(item['ALLINVENTORYENTRIES.LIST'])) {
    for (const a of arr(line['ACCOUNTINGALLOCATIONS.LIST'])) {
      entries.push({ ledger: txt(a.LEDGERNAME).trim(), amount: round2(num(a.AMOUNT)), allocations: [], bankType: '' });
    }
  }
  return {
    id,
    type,
    date: txt(item.DATE).trim(),
    number: txt(item.VOUCHERNUMBER).trim(),
    party: txt(item.PARTYLEDGERNAME).trim(),
    reference: txt(item.REFERENCE).trim(),
    narration: txt(item.NARRATION).trim(),
    entries,
    inventory,
    cancelled: false,
    optional: /^yes$/i.test(txt(item.ISOPTIONAL).trim()),
  };
}

const money = (n) => Math.abs(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function validateVoucher(books, spec, selfId) {
  if (!spec.type) return 'Voucher type is required';
  if (!/^\d{8}$/.test(spec.date)) return `Voucher date '${spec.date}' is not valid`;
  const duplicate = state.vouchers.some((v) => v.id !== selfId && same(v.type, spec.type) && v.number && same(v.number, spec.number));
  if (duplicate) return `Voucher number '${spec.number}' already exists for ${spec.type}`;
  for (const e of spec.entries) if (!hasLedger(books, e.ledger)) return `Ledger '${e.ledger}' does not exist!`;
  for (const l of spec.inventory) if (!stockSummary(books).some((s) => same(s.name, l.name))) return `Stock item '${l.name}' does not exist!`;
  if (!NO_ACCOUNTING.includes(spec.type)) {
    if (spec.entries.length < 2) return 'A voucher needs at least two ledger entries';
    const dr = round2(spec.entries.filter((e) => e.amount < 0).reduce((s, e) => s - e.amount, 0));
    const cr = round2(spec.entries.filter((e) => e.amount > 0).reduce((s, e) => s + e.amount, 0));
    if (Math.abs(dr - cr) > 0.005) return `Voucher totals do not match! Dr: ${money(dr)} Dr Cr: ${money(cr)} Cr Diff: ${money(dr - cr)} ${dr > cr ? 'Dr' : 'Cr'}`;
  }
  return null;
}

const findVoucher = (item) => {
  const type = txt(item['@VCHTYPE']) || txt(item.VOUCHERTYPENAME);
  const number = txt(item['@TAGVALUE']).trim() || txt(item.VOUCHERNUMBER).trim();
  const date = txt(item['@DATE']).trim() || txt(item.DATE).trim();
  if (/^masterid$/i.test(txt(item['@TAGNAME']).trim())) return state.vouchers.find((v) => String(v.id) === number);
  return state.vouchers.find((v) => same(v.type, type) && same(v.number, number) && (!date || v.date === date));
};

function importVoucher(books, item, action, out) {
  if (/^create$/i.test(action)) {
    const spec = specFrom(item, state.nextId + 1);
    if (!spec.number) spec.number = String(state.vouchers.filter((v) => v.type === spec.type).length + 1);
    const problem = validateVoucher(books, spec);
    if (problem) return out.error(problem);
    state.nextId += 1;
    state.vouchers.push(spec);
    out.lastVchId = String(spec.id);
    out.vchNumber = spec.number;
    return out.created();
  }
  const found = findVoucher(item);
  if (!found) return out.error('Voucher not found: it may have been deleted in TallyPrime');
  if (/^cancel$/i.test(action)) {
    found.cancelled = true;
    return out.cancelled();
  }
  if (/^delete$/i.test(action)) {
    state.vouchers = state.vouchers.filter((v) => v !== found);
    return out.deleted();
  }
  const spec = specFrom(item, found.id);
  const problem = validateVoucher(books, spec, found.id);
  if (problem) return out.error(problem);
  Object.assign(found, spec);
  out.lastVchId = String(found.id);
  out.vchNumber = found.number;
  return out.altered();
}

// ---------------------------------------------------------------- the request

/** Handles one import request. Returns { xml, changed }; the caller rebuilds the books when `changed`. */
export function handleImport(xml, books) {
  const counts = { created: 0, altered: 0, deleted: 0, cancelled: 0, errors: 0 };
  const lineErrors = [];
  const out = {
    lastVchId: '0',
    vchNumber: '',
    error: (m) => {
      counts.errors += 1;
      lineErrors.push(m);
    },
    created: () => (counts.created += 1),
    altered: () => (counts.altered += 1),
    deleted: () => (counts.deleted += 1),
    cancelled: () => (counts.cancelled += 1),
  };

  const messages = messagesOf(xml);
  if (!messages.length) out.error('DESC not found');
  for (const { tag, item } of messages) {
    const action = txt(item['@ACTION']) || txt(item['@Action']) || 'Create';
    if (tag === 'VOUCHER') importVoucher(books, item, action, out);
    else if (tag === 'LEDGER') importLedger(books, item, action, out);
    else if (tag === 'STOCKITEM') importStockItem(books, item, action, out);
    else if (tag === 'UNIT') {
      importSimple(() => [...STOCK_UNITS.map((name) => ({ name })), ...state.units], 'units', item, action, out, 'Unit');
    } else if (tag === 'STOCKGROUP') {
      importSimple(() => [...stockSummary(books).map((s) => ({ name: s.group })), ...state.stockGroups], 'stockGroups', item, action, out, 'Stock group');
    }
  }

  const changed = counts.created + counts.altered + counts.deleted + counts.cancelled > 0;
  if (changed) saveState();

  const counters =
    ` <CREATED>${counts.created}</CREATED>\r\n <ALTERED>${counts.altered}</ALTERED>\r\n <DELETED>${counts.deleted}</DELETED>\r\n` +
    ` <LASTVCHID>${out.lastVchId}</LASTVCHID>\r\n <LASTMID>0</LASTMID>\r\n <COMBINED>0</COMBINED>\r\n <IGNORED>0</IGNORED>\r\n` +
    ` <ERRORS>${counts.errors}</ERRORS>\r\n <CANCELLED>${counts.cancelled}</CANCELLED>\r\n` +
    (out.vchNumber ? ` <VCHNUMBER>${out.vchNumber}</VCHNUMBER>\r\n` : '');
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const response = counts.errors
    ? '<ENVELOPE>\r\n <HEADER>\r\n  <VERSION>1</VERSION>\r\n  <STATUS>0</STATUS>\r\n </HEADER>\r\n <BODY>\r\n  <DATA>\r\n' +
      lineErrors.map((m) => `   <LINEERROR>${esc(m)}</LINEERROR>\r\n`).join('') +
      counters +
      '  </DATA>\r\n </BODY>\r\n</ENVELOPE>\r\n'
    : `<RESPONSE>\r\n${counters}</RESPONSE>\r\n`;
  return { xml: response, changed, summary: `${counts.created} created, ${counts.altered} altered, ${counts.deleted} deleted, ${counts.cancelled} cancelled, ${counts.errors} errors` };
}

// ---------------------------------------------------------------- the books

const BANK = /^bank accounts$/i;
const CASH = /^cash-in-hand$/i;

/**
 * Rebuilds the effect of everything that was accepted on top of fresh demo books: new ledgers and stock
 * items, and for every voucher that is not cancelled its bills, its cash and bank movement and its stock.
 */
export function applyState(books) {
  books.imports = {
    ledgers: state.ledgers.map((l) => ({ ...l })),
    stockItems: state.stockItems.map((s) => ({ ...s })),
    units: state.units.map((u) => u.name),
    stockGroups: state.stockGroups.map((g) => g.name),
    stockMoves: new Map(),
    ledgerEdits: { ...state.ledgerEdits },
  };
  const parents = new Map(allLedgers(books).map((l) => [l.name.toLowerCase(), l.parent]));
  const bankOrCash = (name) => parents.get(String(name).toLowerCase());
  const toDate = (s) => new Date(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8)));

  for (const spec of [...state.vouchers].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id)) {
    const date = toDate(spec.date);
    const partyEntry = spec.entries.find((e) => e.ledger === spec.party) ?? spec.entries.find((e) => e.allocations.length);
    const allocations = (partyEntry?.allocations ?? []).map((a) => ({ ref: a.ref, amount: Math.abs(a.amount), type: a.type }));
    // What the party owes, when there is a party line (a negative round-off would skew a plain total).
    const amount = Math.abs(partyEntry?.amount ?? 0) || round2(spec.entries.filter((e) => e.amount > 0).reduce((s, e) => s + e.amount, 0)) || round2(spec.inventory.reduce((s, l) => s + Math.abs(l.amount), 0));
    const mode = spec.entries.map((e) => e.bankType).find(Boolean);

    books.vouchers.push({
      date,
      type: spec.type,
      party: spec.party,
      amount,
      number: spec.number,
      reference: spec.reference,
      creditDays: partyEntry?.allocations[0]?.days || undefined,
      allocations,
      mode: mode ?? (spec.entries.some((e) => /^cash$/i.test(e.ledger)) && spec.type === 'Receipt' ? 'Cash' : undefined),
      entries: spec.entries,
      imported: true,
      cancelled: spec.cancelled,
      optional: spec.optional,
    });
    if (spec.cancelled || spec.optional) continue; // neither touches a balance

    for (const a of partyEntry?.allocations ?? []) {
      const days = a.days || 0;
      const base = { party: spec.party, date, dueDate: addDays(date, days), credit: days, amount: Math.abs(a.amount), original: Math.abs(a.amount), ref: a.ref };
      if (spec.type === 'Sales' && a.type === 'New Ref') books.receivables.push(base);
      else if (spec.type === 'Purchase' && a.type === 'New Ref') books.payables.push(base);
      else if (a.type === 'Agst Ref' && ['Receipt', 'Credit Note'].includes(spec.type)) settle(books.receivables, a);
      else if (a.type === 'Agst Ref' && ['Payment', 'Debit Note'].includes(spec.type)) settle(books.payables, a);
    }
    for (const e of spec.entries) {
      const group = bankOrCash(e.ledger) ?? state.ledgers.find((l) => same(l.name, e.ledger))?.parent ?? '';
      if (BANK.test(group)) books.bankAccounts = round2(books.bankAccounts + e.amount);
      else if (CASH.test(group)) books.cashInHand = round2(books.cashInHand + e.amount);
    }
    for (const l of spec.inventory) {
      if (l.dir === 'in') books.imports.stockMoves.set(l.name, (books.imports.stockMoves.get(l.name) ?? 0) + l.qty);
      else if (l.dir === 'out' || (spec.type === 'Sales' && l.dir === 'order')) books.imports.stockMoves.set(l.name, (books.imports.stockMoves.get(l.name) ?? 0) - l.qty);
    }
  }
  books.receivables = books.receivables.filter((b) => b.amount > 0);
  books.payables = books.payables.filter((b) => b.amount > 0);
  books.vouchers.sort((a, b) => a.date - b.date);
}

function settle(bills, allocation) {
  const bill = bills.find((b) => b.ref === allocation.ref);
  if (bill) bill.amount = round2(bill.amount - Math.abs(allocation.amount));
}

