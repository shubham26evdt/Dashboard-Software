// Writes to TallyPrime: turns an entry made in the dashboard into the XML TallyPrime imports, and sends it.
//
//   vouchers  Sales, Credit Note, Purchase, Debit Note, Receipt, Contra, Journal, Stock Journal and the
//             order / note vouchers (imported with ACTION Create; changed with Alter; removed with Cancel).
//   masters   Ledger and Stock Item (Create / Alter / Delete), plus the unit and stock group an item needs.
//
// Before a voucher is sent, the ledgers and items it uses are looked up in TallyPrime. A ledger that only
// the dashboard itself relies on (Sales, Purchase, Sales Returns ...) is created if it is missing; a party
// or any ledger the user typed is never invented, because a typo would pollute the books.

import { config } from '../config.js';
import { computeInvoice, hasRows } from '../shared/invoice.js';
import { TallyError, tallyImport, tallyRequest } from './client.js';
import { parseMasters, parseVoucherLookup } from './parse.js';
import { escapeXml, importMastersRequest, importVouchersRequest, requests } from './requests.js';

const W = config.tallyWrite;

/** What the user can fix (a missing ledger, a field left empty). Not a connection problem, so it is not retried. */
export class PostError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PostError';
  }
}

/** True when TallyPrime answered and refused. Anything else (no connection, a timeout) is worth trying again. */
export const isRejection = (err) => err instanceof PostError || (err instanceof TallyError && (err.code === 'LINEERROR' || err.code === 'RESPONSE'));

/** Entry kinds that become vouchers: the voucher type and the prefix of the numbers the dashboard gives them. */
export const VOUCHER_KINDS = {
  invoice: { type: 'Sales', prefix: 'DB-INV' },
  'credit-note': { type: 'Credit Note', prefix: 'DB-CN' },
  'purchase-bills': { type: 'Purchase', prefix: 'DB-BILL' },
  'debit-note': { type: 'Debit Note', prefix: 'DB-DN' },
  receipts: { type: 'Receipt', prefix: 'DB-RCT' },
  contra: { type: 'Contra', prefix: 'DB-CON' },
  journals: { type: 'Journal', prefix: 'DB-JV' },
  'stock-journal': { type: 'Stock Journal', prefix: 'DB-SJ' },
  'sales-order': { type: 'Sales Order', prefix: 'DB-SO' },
  'purchase-order': { type: 'Purchase Order', prefix: 'DB-PO' },
  'delivery-note': { type: 'Delivery Note', prefix: 'DB-DLN' },
  'receipt-note': { type: 'Receipt Note', prefix: 'DB-RN' },
};
const MASTER_KINDS = ['ledger', 'stock-item'];

/** Bank statements are posted line by line (see sendBankLine), not as one entry. */
export const isPostable = (kind) => kind in VOUCHER_KINDS || MASTER_KINDS.includes(kind) || kind === 'bank-statements';

// ------------------------------------------------------------------ plumbing

const company = () => ({ company: config.tallyCompany });
const ask = (xml) => tallyRequest(xml, { url: config.tallyUrl, timeoutMs: config.tallyTimeoutMs });
const importIt = (xml) => tallyImport(xml, { url: config.tallyUrl, timeoutMs: config.tallyTimeoutMs });

const round2 = (n) => Math.round(Number(n) * 100) / 100;
const money = (n) => round2(n).toFixed(2);
const ymd = (iso) => String(iso).replace(/-/g, '');
const tag = (name, value) => `<${name}>${escapeXml(value)}</${name}>`;
const attr = (value) => escapeXml(value).replace(/"/g, '&quot;');
const localDate = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
};
const dayNumber = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / 86_400_000;
};
const daysBetween = (fromIso, toIso) => Math.round(dayNumber(toIso) - dayNumber(fromIso));
const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

function assertName(name, what) {
  if (!String(name ?? '').trim()) throw new PostError(`${what} is empty.`);
  if (String(name).includes('"')) throw new PostError(`${what} "${name}" has a double quote in it, which cannot be sent to TallyPrime. Remove the quote mark.`);
}

// ------------------------------------------------------------------- look-ups

async function ledgerExists(name) {
  assertName(name, 'The ledger name');
  return parseMasters(await ask(requests.ledgerByName(name, company())), 'LEDGER').some((l) => same(l.name, name));
}

/** The party or other ledger the user named: it must already be in TallyPrime. */
async function requireLedger(name, role) {
  if (!(await ledgerExists(name))) {
    throw new PostError(`${role} "${name}" is not in TallyPrime. Create it first (Create Entries > Ledger), then send this again.`);
  }
}

/** A ledger the dashboard relies on by itself: created under `group` when it is missing. */
async function ensureLedger(name, group) {
  if (await ledgerExists(name)) return;
  await importIt(importMastersRequest(ledgerMaster({ name, group }, 'Create'), company()));
}

async function stockItem(name) {
  assertName(name, 'The stock item name');
  const found = parseMasters(await ask(requests.stockItemByName(name, company())), 'STOCKITEM').find((s) => same(s.name, name));
  if (!found) throw new PostError(`Stock item "${name}" is not in TallyPrime. Create it first (Create Entries > Stock Item), then send this again.`);
  return { name: found.name, unit: found.unit || 'Nos' };
}

async function ensureUnit(unit) {
  assertName(unit, 'The unit');
  if (parseMasters(await ask(requests.unitByName(unit, company())), 'UNIT').some((u) => same(u.name, unit))) return;
  const xml =
    `<UNIT NAME="${attr(unit)}" ACTION="Create">${tag('NAME', unit)}${tag('ORIGINALNAME', unit)}` +
    '<ISSIMPLEUNIT>Yes</ISSIMPLEUNIT><DECIMALPLACES>0</DECIMALPLACES></UNIT>';
  try {
    await importIt(importMastersRequest(xml, company()));
  } catch (err) {
    // Some TallyPrime releases will not take a new unit this way.
    if (!isRejection(err)) throw err;
    throw new PostError(`Unit "${unit}" is not in TallyPrime and could not be created from here. Create it in TallyPrime (Create > Unit), then send this again.`);
  }
}

async function ensureStockGroup(group) {
  assertName(group, 'The stock group');
  if (parseMasters(await ask(requests.stockGroupByName(group, company())), 'STOCKGROUP').some((g) => same(g.name, group))) return;
  const xml = `<STOCKGROUP NAME="${attr(group)}" ACTION="Create"><NAME.LIST>${tag('NAME', group)}</NAME.LIST></STOCKGROUP>`;
  await importIt(importMastersRequest(xml, company()));
}

/** The voucher of this type and date that carries `number` (as its number or its reference), or undefined. */
async function findVoucher(type, number, date) {
  assertName(number, 'The voucher number');
  const day = localDate(date);
  const found = parseVoucherLookup(await ask(requests.voucherByNumber({ type, number, from: day, to: day, ...company() })));
  return found.find((v) => same(v.type, type) && !v.cancelled && (same(v.number, number) || same(v.reference ?? '', number)));
}

const voucherExists = async (type, number, date) => Boolean(await findVoucher(type, number, date));

/** The number TallyPrime gave the voucher with this id, or '' when it cannot be read. */
async function numberOf(id, date) {
  const day = localDate(date);
  const found = parseVoucherLookup(await ask(requests.voucherByMasterId({ id, from: day, to: day, ...company() })));
  return found.find((v) => v.masterId === String(id))?.number ?? '';
}

let ledgerCache = { at: 0, list: null };

/** Every ledger in TallyPrime (name and group), cached for a short while. */
export async function listLedgers() {
  if (ledgerCache.list && Date.now() - ledgerCache.at < 30_000) return ledgerCache.list;
  const list = parseMasters(await ask(requests.ledgerNames(company())), 'LEDGER');
  ledgerCache = { at: Date.now(), list };
  return list;
}

/** Every ledger name in TallyPrime, for the suggestions in the entry forms. */
export const listLedgerNames = async () => (await listLedgers()).map((l) => l.name);

export const listGroups = async () => parseMasters(await ask(requests.groups(company())), 'GROUP');
export const listGodowns = async () => parseMasters(await ask(requests.godownNames(company())), 'GODOWN');
export const listSalesVoucherTypes = async () => parseMasters(await ask(requests.salesVoucherTypes(company())), 'VOUCHERTYPE');
/** The bank ledgers of the company (the ledgers under Bank Accounts and Bank OD A/c). */
export async function listBankLedgers() {
  const names = [];
  for (const group of ['Bank Accounts', 'Bank OD A/c']) {
    names.push(...parseMasters(await ask(requests.ledgersUnder(group, company())), 'LEDGER').map((l) => l.name));
  }
  return names;
}

export const forgetLedgerNames = () => {
  ledgerCache = { at: 0, list: null };
};

// ------------------------------------------------------------------- vouchers

function ledgerLine(name, amount, { party = false, allocations = '', bank = '', extra = '' } = {}) {
  return (
    '<LEDGERENTRIES.LIST>' +
    tag('LEDGERNAME', name) +
    extra +
    tag('ISDEEMEDPOSITIVE', amount < 0 ? 'Yes' : 'No') +
    (party ? '<ISPARTYLEDGER>Yes</ISPARTYLEDGER>' : '') +
    tag('AMOUNT', money(amount)) +
    allocations +
    bank +
    '</LEDGERENTRIES.LIST>'
  );
}

const bill = (name, type, amount, days = 0) =>
  `<BILLALLOCATIONS.LIST>${tag('NAME', name)}${tag('BILLTYPE', type)}${days > 0 ? tag('BILLCREDITPERIOD', `${days} Days`) : ''}${tag('AMOUNT', money(amount))}</BILLALLOCATIONS.LIST>`;

/** The days of credit between the voucher date and its due date (the bill's credit period). */
const creditDays = (entry) => (entry.details?.dueDate && entry.details.dueDate > entry.date ? daysBetween(entry.date, entry.details.dueDate) : 0);

const BANK_TYPE = { 'Bank Transfer': 'e-Fund Transfer', Cheque: 'Cheque/DD', 'NEFT / RTGS': 'e-Fund Transfer', 'Cheque / DD': 'Cheque/DD', UPI: 'Others', Others: 'Others' };

function inventoryLine(tagName, item, qty, amount, { order = '' } = {}) {
  const q = ` ${qty} ${item.unit}`;
  const rate = qty ? round2(Math.abs(amount) / qty) : 0;
  return (
    `<${tagName}>` +
    tag('STOCKITEMNAME', item.name) +
    tag('ISDEEMEDPOSITIVE', amount < 0 ? 'Yes' : 'No') +
    tag('RATE', `${money(rate)}/${item.unit}`) +
    tag('AMOUNT', money(amount)) +
    tag('ACTUALQTY', q) +
    tag('BILLEDQTY', q) +
    '<BATCHALLOCATIONS.LIST>' +
    tag('GODOWNNAME', W.godown) +
    tag('BATCHNAME', 'Primary Batch') +
    (order ? tag('ORDERNO', order) : '') +
    tag('AMOUNT', money(amount)) +
    tag('ACTUALQTY', q) +
    tag('BILLEDQTY', q) +
    '</BATCHALLOCATIONS.LIST>' +
    `</${tagName}>`
  );
}

const needs = (entry, ...fields) => {
  for (const [key, label] of fields) {
    const v = entry.details?.[key];
    if (v === undefined || v === null || String(v).trim() === '') throw new PostError(`Add the ${label} to send this ${entry.kind.replace('-', ' ')} to TallyPrime.`);
  }
};

/** A block of lines TallyPrime keeps as a list: an address, delivery terms, the description of an item. */
function textList(name, value) {
  const rows = String(value ?? '').split('\n').map((s) => s.trim()).filter(Boolean);
  return rows.length ? `<${name}.LIST TYPE="String">${rows.map((r) => tag(name, r)).join('')}</${name}.LIST>` : '';
}
const maybe = (name, value) => (String(value ?? '').trim() ? tag(name, String(value).trim()) : '');
const maybeDate = (name, iso) => (/^\d{4}-\d{2}-\d{2}$/.test(iso ?? '') ? tag(name, ymd(iso)) : '');
const block = (name, inner) => (inner ? `<${name}>${inner}</${name}>` : '');

/** Buyer, consignee, order and dispatch details of a sales invoice, in TallyPrime's tags. */
function invoiceHeader({ party, details = {} }) {
  const buyer = details.buyer ?? { address: details.address, gstin: details.gstin };
  const ship = details.ship ?? buyer; // no separate consignee: the goods go to the buyer
  const { order = {}, dispatch = {} } = details;

  return (
    tag('BASICBASEPARTYNAME', party) +
    maybe('PARTYMAILINGNAME', buyer.mailingName || buyer.name) +
    textList('ADDRESS', buyer.address) +
    maybe('STATENAME', buyer.state) +
    maybe('PARTYPINCODE', buyer.pincode) +
    maybe('COUNTRYOFRESIDENCE', buyer.country) +
    maybe('PARTYGSTIN', buyer.gstin) +
    maybe('GSTREGISTRATIONTYPE', buyer.registrationType) +
    maybe('PLACEOFSUPPLY', buyer.placeOfSupply) +
    tag('BASICBUYERNAME', ship.name || party) +
    textList('BASICBUYERADDRESS', ship.address) +
    maybe('CONSIGNEEMAILINGNAME', ship.mailingName) +
    maybe('CONSIGNEESTATENAME', ship.state) +
    maybe('CONSIGNEEPINCODE', ship.pincode) +
    maybe('CONSIGNEEGSTIN', ship.gstin) +
    block('INVOICEORDERLIST.LIST', maybeDate('BASICORDERDATE', order.date) + maybe('BASICPURCHASEORDERNO', order.number)) +
    maybe('BASICDUEDATEOFPYMT', order.terms) +
    maybe('BASICORDERREF', order.reference) +
    textList('BASICORDERTERMS', order.deliveryTerms) +
    block('INVOICEDELNOTES.LIST', maybeDate('BASICSHIPPINGDATE', dispatch.noteDate) + maybe('BASICSHIPDELIVERYNOTE', dispatch.noteNo)) +
    maybe('BASICSHIPDOCUMENTNO', dispatch.docNo) +
    maybe('BASICSHIPPEDBY', dispatch.through) +
    maybe('BASICFINALDESTINATION', dispatch.destination) +
    maybe('EICHECKPOST', dispatch.carrier) +
    maybe('BILLOFLADINGNO', dispatch.billNo) +
    maybeDate('BILLOFLADINGDATE', dispatch.billDate) +
    maybe('BASICSHIPVESSELNO', dispatch.vehicle)
  );
}

/**
 * A sales invoice with lines: TallyPrime's "item invoice". Each stock line carries its own share of the
 * sales ledger; then the party, the service ledgers, the taxes, the other ledgers and the round-off.
 */
async function salesInvoice(entry, days) {
  const { party, number, details } = entry;
  const own = { cgst: W.cgstLedger, sgst: W.sgstLedger, igst: W.igstLedger };
  const t = computeInvoice(details, own);
  const sales = String(details.salesLedger || W.salesLedger).trim();
  const items = new Map();
  for (const row of t.stock) if (!items.has(row.item)) items.set(row.item, await stockItem(row.item));

  const stockLines = t.stock.map((row) => {
    const item = items.get(row.item);
    const q = ` ${row.qty} ${item.unit}`;
    // TallyPrime keeps a line discount as a percentage, so a discount in rupees is turned into one.
    const percent = row.discMode === 'amt' ? Math.round((row.discount / row.gross) * 1e6) / 1e4 : row.disc;
    return (
      '<ALLINVENTORYENTRIES.LIST>' +
      tag('STOCKITEMNAME', item.name) +
      textList('BASICUSERDESCRIPTION', row.description) +
      maybe('GSTHSNNAME', row.hsn) +
      '<ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>' +
      tag('RATE', `${money(row.rate)}/${item.unit}`) +
      (row.discount ? tag('DISCOUNT', percent) : '') +
      tag('AMOUNT', money(row.net)) +
      tag('ACTUALQTY', q) +
      tag('BILLEDQTY', q) +
      '<BATCHALLOCATIONS.LIST>' +
      tag('GODOWNNAME', row.godown || W.godown) +
      tag('BATCHNAME', 'Primary Batch') +
      tag('AMOUNT', money(row.net)) +
      tag('ACTUALQTY', q) +
      tag('BILLEDQTY', q) +
      '</BATCHALLOCATIONS.LIST>' +
      `<ACCOUNTINGALLOCATIONS.LIST>${tag('LEDGERNAME', sales)}<ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>${tag('AMOUNT', money(row.net))}</ACCOUNTINGALLOCATIONS.LIST>` +
      '</ALLINVENTORYENTRIES.LIST>'
    );
  });

  // Only the ledgers the connector picks on its own are created; one the user chose must exist already.
  const isOwn = (name) => Object.values(own).some((n) => same(n, name));
  const salesGroup = (name) => (same(name, W.salesLedger) ? 'Sales Accounts' : undefined);
  const taxes = t.taxes.filter((x) => x.amount);

  return {
    view: 'Invoice Voucher View',
    party,
    ledgers: [
      { name: party, role: 'Customer' },
      ...(t.stock.length ? [{ name: sales, role: 'Sales ledger', create: salesGroup(sales) }] : []),
      ...t.services.map((s) => ({ name: s.ledger, role: 'Service ledger', create: salesGroup(s.ledger) })),
      ...taxes.map((x) => ({ name: x.ledger, role: 'Tax ledger', create: isOwn(x.ledger) ? 'Duties & Taxes' : undefined })),
      ...t.others.map((o) => ({ name: o.ledger, role: 'Ledger' })),
      ...(t.roundOff ? [{ name: W.roundOffLedger, role: 'Round off ledger', create: 'Indirect Expenses' }] : []),
    ],
    inner:
      invoiceHeader(entry) +
      '<ISINVOICE>Yes</ISINVOICE>' +
      stockLines.join('') +
      ledgerLine(party, -t.total, { party: true, allocations: bill(number, 'New Ref', -t.total, days) }) +
      t.services.map((s) => ledgerLine(s.ledger, s.net, { extra: textList('BASICUSERDESCRIPTION', s.description) + maybe('GSTHSNNAME', s.hsn) })).join('') +
      taxes.map((x) => ledgerLine(x.ledger, x.amount)).join('') +
      t.others.map((o) => ledgerLine(o.ledger, o.amount)).join('') +
      (t.roundOff ? ledgerLine(W.roundOffLedger, t.roundOff) : ''),
  };
}

/**
 * What one entry needs and the body of its voucher:
 * { view, party, reference, lines, ledgers: [{ name, role, create? }], items: [name] }
 */
async function plan(entry, deps) {
  const { kind, party, details = {}, number } = entry;
  const a = round2(entry.amount);
  const days = creditDays(entry);

  switch (kind) {
    case 'invoice':
      if (hasRows(details)) return salesInvoice(entry, days);
      return {
        view: 'Accounting Voucher View',
        party,
        ledgers: [{ name: party, role: 'Customer' }, { name: W.salesLedger, role: 'Sales ledger', create: 'Sales Accounts' }],
        inner: ledgerLine(party, -a, { party: true, allocations: bill(number, 'New Ref', -a, days) }) + ledgerLine(W.salesLedger, a),
      };

    case 'credit-note': {
      const alloc = details.against ? bill(details.against, 'Agst Ref', a) : bill(number, 'New Ref', a);
      return {
        view: 'Accounting Voucher View',
        party,
        ledgers: [{ name: party, role: 'Customer' }, { name: W.salesReturnLedger, role: 'Sales returns ledger', create: 'Sales Accounts' }],
        inner: ledgerLine(party, a, { party: true, allocations: alloc }) + ledgerLine(W.salesReturnLedger, -a),
      };
    }

    case 'purchase-bills':
      return {
        view: 'Accounting Voucher View',
        party,
        reference: number,
        ledgers: [{ name: party, role: 'Vendor' }, { name: W.purchaseLedger, role: 'Purchase ledger', create: 'Purchase Accounts' }],
        inner: ledgerLine(party, a, { party: true, allocations: bill(number, 'New Ref', a, days) }) + ledgerLine(W.purchaseLedger, -a),
      };

    case 'debit-note': {
      const alloc = details.against ? bill(details.against, 'Agst Ref', -a) : bill(number, 'New Ref', -a);
      return {
        view: 'Accounting Voucher View',
        party,
        ledgers: [{ name: party, role: 'Vendor' }, { name: W.purchaseReturnLedger, role: 'Purchase returns ledger', create: 'Purchase Accounts' }],
        inner: ledgerLine(party, -a, { party: true, allocations: alloc }) + ledgerLine(W.purchaseReturnLedger, a),
      };
    }

    case 'receipts': {
      const cash = details.mode === 'Cash';
      let bankName = String(details.bank ?? '').trim();
      if (!bankName && cash) bankName = W.cashLedger;
      if (!bankName) bankName = W.bankLedger;
      if (!bankName) {
        const banks = parseMasters(await ask(requests.ledgersUnder('Bank Accounts', company())), 'LEDGER');
        if (!banks.length) throw new PostError('Choose the bank ledger this was received in, or set TALLY_BANK_LEDGER.');
        bankName = banks[0].name;
      }
      // Each chosen invoice gets the amount applied to it (without one, the money settles them in order);
      // anything left over stays on account.
      const open = new Map(deps.openBills(party).map((b) => [b.ref, b.amount]));
      let left = a;
      let allocations = '';
      for (const [i, ref] of (Array.isArray(details.invoices) ? details.invoices : []).entries()) {
        if (left <= 0) break;
        const asked = Number(details.applied?.[i]);
        const paid = round2(Math.min(left, asked > 0 ? asked : open.get(ref) ?? left));
        if (paid <= 0) continue;
        allocations += bill(ref, 'Agst Ref', paid);
        left = round2(left - paid);
      }
      if (left > 0) allocations += bill(number, 'On Account', left);
      const bank = cash || same(bankName, W.cashLedger) ? '' : `<BANKALLOCATIONS.LIST>${tag('TRANSACTIONTYPE', BANK_TYPE[details.mode] ?? 'Others')}${tag('AMOUNT', money(-a))}</BANKALLOCATIONS.LIST>`;
      return {
        view: 'Accounting Voucher View',
        party,
        ledgers: [{ name: party, role: 'Customer' }, { name: bankName, role: 'Bank or cash ledger' }],
        inner: ledgerLine(bankName, -a, { bank }) + ledgerLine(party, a, { party: true, allocations }),
        // "Send as Regular Entry" switched off makes it an optional voucher. Receipts saved without the
        // switch say nothing, so TallyPrime keeps them as they are.
        optional: typeof details.regular === 'boolean' ? !details.regular : undefined,
      };
    }

    case 'contra':
      needs(entry, ['from', '"money goes from" ledger'], ['to', '"money goes to" ledger']);
      return {
        view: 'Accounting Voucher View',
        ledgers: [{ name: details.from, role: 'Cash or bank ledger' }, { name: details.to, role: 'Cash or bank ledger' }],
        inner: ledgerLine(details.to, -a) + ledgerLine(details.from, a),
      };

    case 'journals':
      needs(entry, ['dr', 'debit ledger'], ['cr', 'credit ledger']);
      return {
        view: 'Accounting Voucher View',
        ledgers: [{ name: details.dr, role: 'Debit ledger' }, { name: details.cr, role: 'Credit ledger' }],
        inner: ledgerLine(details.dr, -a) + ledgerLine(details.cr, a),
      };

    case 'stock-journal': {
      needs(entry, ['source', 'source item'], ['destination', 'destination item'], ['sourceQty', 'quantity consumed'], ['destQty', 'quantity produced']);
      const from = await stockItem(details.source);
      const to = await stockItem(details.destination);
      return {
        view: 'Accounting Voucher View',
        ledgers: [],
        inner:
          inventoryLine('INVENTORYENTRIESOUT.LIST', from, Number(details.sourceQty), a) +
          inventoryLine('INVENTORYENTRIESIN.LIST', to, Number(details.destQty), -a),
      };
    }

    case 'sales-order':
    case 'delivery-note':
    case 'purchase-order':
    case 'receipt-note': {
      // Orders and notes are stock vouchers in TallyPrime, so they need an item and a quantity.
      needs(entry, ['item', 'item'], ['qty', 'quantity']);
      const item = await stockItem(details.item);
      const qty = Number(details.qty);
      if (!(qty > 0)) throw new PostError('The quantity must be greater than zero.');
      const outward = kind === 'sales-order' || kind === 'delivery-note';
      return {
        view: 'Invoice Voucher View',
        party,
        ledgers: [{ name: party, role: outward ? 'Customer' : 'Supplier' }],
        inner:
          inventoryLine('ALLINVENTORYENTRIES.LIST', item, qty, outward ? a : -a, { order: number }) +
          ledgerLine(party, outward ? -a : a, { party: true }),
      };
    }

    default:
      throw new PostError(`${kind} entries are not sent to TallyPrime.`);
  }
}

function voucherXml({ type, action, ident, view, date, number, party, reference, narration, inner, optional }) {
  const identify = ident ? ` DATE="${ymd(ident.date)}" ${tagFor(ident)}` : '';
  return (
    `<VOUCHER VCHTYPE="${attr(type)}" ACTION="${action}" OBJVIEW="${view}"${identify}>` +
    tag('DATE', ymd(date)) +
    tag('VOUCHERTYPENAME', type) +
    tag('VOUCHERNUMBER', number) +
    (optional === undefined ? '' : tag('ISOPTIONAL', optional ? 'Yes' : 'No')) +
    (party ? tag('PARTYLEDGERNAME', party) : '') +
    (reference ? tag('REFERENCE', reference) : '') +
    (narration ? tag('NARRATION', narration) : '') +
    tag('PERSISTEDVIEW', view) +
    inner +
    '</VOUCHER>'
  );
}

/** `m` is TallyPrime's own id of the voucher: it stays the same however the voucher is numbered. */
const voucherId = (type, date, number, m) => JSON.stringify({ t: type, d: date, n: number, ...(m ? { m } : {}) });

const tagFor = ({ number, id }) => (id ? `TAGNAME="MASTERID" TAGVALUE="${attr(id)}"` : `TAGNAME="Voucher Number" TAGVALUE="${attr(number)}"`);

async function sendVoucher(entry, spec, deps) {
  if (!entry.number) throw new PostError('The entry has no voucher number yet.');
  assertName(entry.number, 'The voucher number');
  let prior = entry.tallyId ? JSON.parse(entry.tallyId) : null;
  // An invoice may use a voucher type made under Sales. Once in TallyPrime, a voucher keeps its type.
  const type = prior?.t ?? ((entry.kind === 'invoice' && entry.details?.voucherType) || spec.type);
  const p = await plan(entry, deps);

  // Everything the voucher refers to has to exist before it is sent.
  const seen = new Set();
  for (const l of p.ledgers) {
    if (seen.has(l.name.toLowerCase())) continue;
    seen.add(l.name.toLowerCase());
    if (l.create) await ensureLedger(l.name, l.create);
    else await requireLedger(l.name, l.role);
  }

  // An earlier attempt may have got through although its answer never arrived. Then the voucher is there
  // already: it is altered to match the entry instead of being created twice.
  let number = entry.number;
  if (!prior && deps.adopt) {
    const there = await findVoucher(type, number, entry.date);
    if (there) {
      number = there.number || number;
      prior = { t: type, d: entry.date, n: number, m: there.masterId };
    }
  }

  // The reference keeps the dashboard's number, so an invoice can still be found if TallyPrime renumbers it.
  const reference = entry.kind === 'invoice' ? entry.number : undefined;
  const send = (body, ident) =>
    importIt(
      importVouchersRequest(
        voucherXml({ type, action: ident ? 'Alter' : 'Create', ident, date: entry.date, number, narration: entry.narration, reference, ...body }),
        company(),
      ),
    );

  const result = await send(number === entry.number ? p : await plan({ ...entry, number }, deps), prior ? { date: prior.d, number: prior.n, id: prior.m } : null);
  const id = prior?.m ?? (!prior && result.created ? result.lastVchId : '');

  // With automatic numbering TallyPrime ignores the number sent. Its number is then taken over, also as the
  // name of the bill. Only a number the dashboard made up is replaced, never a supplier's bill number.
  if (!prior && id && (entry.kind === 'invoice' || new RegExp(`^${spec.prefix}-\\d+$`).test(entry.number))) {
    const given = await numberOf(id, entry.date).catch(() => '');
    if (given && given !== number) {
      number = given;
      await send(await plan({ ...entry, number }, deps), { date: entry.date, number, id });
    }
  }
  return { tallyId: voucherId(type, entry.date, number, id), number };
}

async function cancelVoucher(entry) {
  const prior = JSON.parse(entry.tallyId);
  const xml =
    `<VOUCHER VCHTYPE="${attr(prior.t)}" ACTION="Cancel" DATE="${ymd(prior.d)}" ${tagFor({ number: prior.n, id: prior.m })}>` +
    tag('DATE', ymd(prior.d)) +
    tag('VOUCHERTYPENAME', prior.t) +
    tag('VOUCHERNUMBER', prior.n) +
    tag('NARRATION', 'Cancelled from the dashboard') +
    '</VOUCHER>';
  await importIt(importVouchersRequest(xml, company()));
}

// -------------------------------------------------------------------- masters

const BILLWISE_GROUPS = /^sundry (debtors|creditors)$/i;

/** The XML of one ledger. With `oldName`, the ledger of that name is changed (and renamed). */
function ledgerMaster({ name, group, gstin, phone, openingBalance, openingType, address, pincode, state, country, regType }, action, oldName) {
  const opening = round2(openingBalance || 0);
  const signed = opening ? (openingType === 'Cr' ? opening : -opening) : 0;
  const billwise = BILLWISE_GROUPS.test(group ?? '');
  const registration = regType || (gstin ? 'Regular' : '');
  const addressList = address ? `<ADDRESS.LIST TYPE="String">${tag('ADDRESS', address)}</ADDRESS.LIST>` : '';
  const optional = (name_, value) => (value ? tag(name_, value) : '');
  // Address and GST details are written twice: the plain tags are what older TallyPrime reads, and the dated
  // lists are where TallyPrime 3.0 onwards keeps them.
  const mailing = address || pincode || state || country
    ? '<LEDMAILINGDETAILS.LIST><APPLICABLEFROM>20170401</APPLICABLEFROM>' +
      tag('MAILINGNAME', name) + addressList + optional('STATE', state) + optional('COUNTRY', country) + optional('PINCODE', pincode) +
      '</LEDMAILINGDETAILS.LIST>'
    : '';
  const gstDetail = registration
    ? '<LEDGSTREGDETAILS.LIST><APPLICABLEFROM>20170701</APPLICABLEFROM>' +
      tag('GSTREGISTRATIONTYPE', registration) + optional('GSTIN', gstin) +
      '</LEDGSTREGDETAILS.LIST>'
    : '';
  return (
    `<LEDGER NAME="${attr(oldName ?? name)}" ACTION="${action}">` +
    `<NAME.LIST>${tag('NAME', name)}</NAME.LIST>` +
    tag('PARENT', group) +
    (billwise ? '<ISBILLWISEON>Yes</ISBILLWISEON>' : '') +
    addressList +
    optional('COUNTRYNAME', country) + optional('COUNTRYOFRESIDENCE', country) +
    optional('LEDSTATENAME', state) +
    optional('PINCODE', pincode) +
    optional('PARTYGSTIN', gstin) +
    optional('GSTREGISTRATIONTYPE', registration) +
    mailing +
    gstDetail +
    (phone ? tag('LEDGERPHONE', phone) : '') +
    (signed ? tag('OPENINGBALANCE', money(signed)) : '') +
    (signed && billwise
      ? `<BILLALLOCATIONS.LIST>${tag('NAME', 'Opening Balance')}<ISADVANCE>No</ISADVANCE>${tag('OPENINGBALANCE', money(signed))}</BILLALLOCATIONS.LIST>`
      : '') +
    '</LEDGER>'
  );
}

function stockMaster({ name, group, unit, openingQty, openingRate, gst }, action, oldName) {
  const qty = Number(openingQty) || 0;
  const rate = round2(openingRate || 0);
  return (
    `<STOCKITEM NAME="${attr(oldName ?? name)}" ACTION="${action}">` +
    `<NAME.LIST>${tag('NAME', name)}</NAME.LIST>` +
    (group ? tag('PARENT', group) : '') +
    tag('BASEUNITS', unit) +
    (qty > 0 ? tag('OPENINGBALANCE', ` ${qty} ${unit}`) + tag('OPENINGRATE', `${money(rate)}/${unit}`) + tag('OPENINGVALUE', money(qty * rate)) : '') +
    (W.gstOnStockItems && Number(gst) > 0 ? gstDetails(Number(gst)) : '') +
    '</STOCKITEM>'
  );
}

/** The GST rate of an item, split the way TallyPrime keeps it (Central + State, and Integrated). */
function gstDetails(rate) {
  const head = (name, value) => `<RATEDETAILS.LIST>${tag('GSTRATEDUTYHEAD', name)}<GSTRATEVALUATIONTYPE>Based on Value</GSTRATEVALUATIONTYPE>${tag('GSTRATE', value)}</RATEDETAILS.LIST>`;
  return (
    '<GSTDETAILS.LIST><APPLICABLEFROM>20170701</APPLICABLEFROM><CALCULATIONTYPE>On Value</CALCULATIONTYPE><TAXABILITY>Taxable</TAXABILITY>' +
    '<STATEWISEDETAILS.LIST><STATENAME>Any</STATENAME>' +
    head('Central Tax', rate / 2) +
    head('State Tax', rate / 2) +
    head('Integrated Tax', rate) +
    '</STATEWISEDETAILS.LIST></GSTDETAILS.LIST>'
  );
}

const masterId = (kind, name) => JSON.stringify({ m: kind, n: name });

async function sendLedger(entry, deps) {
  const d = entry.details ?? {};
  let prior = entry.tallyId ? JSON.parse(entry.tallyId) : null;
  const group = d.group || 'Sundry Debtors';
  assertName(entry.party, 'The ledger name');

  if (!prior || !same(prior.n, entry.party)) {
    const found = parseMasters(await ask(requests.ledgerByName(entry.party, company())), 'LEDGER').find((l) => same(l.name, entry.party));
    if (found) {
      // Only a retry of our own unanswered send may take a ledger over, and only one under the same group:
      // anything else is the user's own ledger, which must not be overwritten.
      const ours = !prior && deps.adopt && same(found.parent ?? '', group);
      if (!ours) throw new PostError(`A ledger named "${entry.party}" already exists in TallyPrime.`);
      prior = { m: 'ledger', n: entry.party };
    }
  }
  const { gstin, phone, openingBalance, openingType, address, pincode, state, country, regType } = d;
  const fields = { name: entry.party, group, gstin, phone, openingBalance, openingType, address, pincode, state, country, regType };
  const xml = ledgerMaster(fields, prior ? 'Alter' : 'Create', prior?.n);
  await importIt(importMastersRequest(xml, company()));
  forgetLedgerNames();
  return { tallyId: masterId('ledger', entry.party) };
}

async function sendStockItem(entry, deps) {
  const d = entry.details ?? {};
  let prior = entry.tallyId ? JSON.parse(entry.tallyId) : null;
  const unit = d.unit || 'Nos';
  assertName(entry.party, 'The item name');

  if (!prior || !same(prior.n, entry.party)) {
    const found = parseMasters(await ask(requests.stockItemByName(entry.party, company())), 'STOCKITEM').some((s) => same(s.name, entry.party));
    if (found) {
      if (!(!prior && deps.adopt)) throw new PostError(`A stock item named "${entry.party}" already exists in TallyPrime.`);
      prior = { m: 'stock-item', n: entry.party };
    }
  }
  await ensureUnit(unit);
  if (d.group) await ensureStockGroup(d.group);
  const xml = stockMaster({ name: entry.party, group: d.group, unit, openingQty: d.openingQty, openingRate: d.openingRate, gst: d.gst }, prior ? 'Alter' : 'Create', prior?.n);
  await importIt(importMastersRequest(xml, company()));
  return { tallyId: masterId('stock-item', entry.party) };
}

async function deleteMaster(entry) {
  const prior = JSON.parse(entry.tallyId);
  const tagName = prior.m === 'ledger' ? 'LEDGER' : 'STOCKITEM';
  await importIt(importMastersRequest(`<${tagName} NAME="${attr(prior.n)}" ACTION="Delete"><NAME.LIST>${tag('NAME', prior.n)}</NAME.LIST></${tagName}>`, company()));
  if (prior.m === 'ledger') forgetLedgerNames();
}

// ------------------------------------------------------------ bank statement lines

/** The number series of the vouchers a statement makes. */
export const BANK_LINE_PREFIX = { Receipt: 'DB-BR', Payment: 'DB-BP', Contra: 'DB-BC' };

/** How the money moved, as TallyPrime names it, judged from the bank's own words. */
function bankTypeOf(narration) {
  if (/\bchq\b|cheque|\bclg\b|clearing/i.test(narration)) return 'Cheque/DD';
  if (/neft|rtgs|imps|\bupi\b|\bach\b|\becs\b|nach|e-?fund/i.test(narration)) return 'e-Fund Transfer';
  return 'Others';
}

const CASH_OR_BANK = /^(cash-in-hand|bank accounts|bank od a\/c)$/i;

/** The ledger a line goes to and what TallyPrime calls its group; `cache` spares asking again for each line. */
async function counterLedger(name, deps) {
  const key = name.toLowerCase();
  if (deps.cache.has(key)) return deps.cache.get(key);
  assertName(name, 'The ledger name');
  let found = parseMasters(await ask(requests.ledgerByName(name, company())), 'LEDGER').find((l) => same(l.name, name));
  if (!found && same(name, W.suspenseLedger)) {
    await importIt(importMastersRequest(ledgerMaster({ name, group: 'Suspense A/c' }, 'Create'), company()));
    found = { name, parent: 'Suspense A/c' };
  }
  if (!found) throw new PostError(`Ledger "${name}" is not in TallyPrime. Create it first (Create Entries > Ledger), then post this again.`);
  deps.cache.set(key, found);
  return found;
}

/**
 * Sends one line of a bank statement to TallyPrime as a voucher: a Receipt when money came in, a Payment when it went
 * out, a Contra when the other ledger is cash or a bank account. `deps`:
 *   bank          the bank ledger of the statement
 *   suspense      the ledger for lines with none ('' = such lines are refused)
 *   cache         a Map shared by the lines of one statement
 *   partyKind(n)  'debtor', 'creditor' or null for a ledger name
 *   billsFor(party, incoming)  the party's open bills [{ ref, amount }]
 *   assignNumber(type, fresh)  gives the line its voucher number (and saves it before anything is sent)
 *   adopt         an earlier try may have got through
 * Returns { tallyId, ledger } (ledger is the one it went to).
 */
export async function sendBankLine(line, deps, { fresh = false } = {}) {
  const incoming = line.credit > 0;
  const a = round2(incoming ? line.credit : line.debit);
  if (!(a > 0)) throw new PostError('The line has no amount.');
  if (!deps.bank) throw new PostError('Choose the bank ledger of this statement.');
  const name = (line.ledger || deps.suspense || '').trim();
  if (!name) throw new PostError('This line has no ledger. Choose one, or post unmatched lines to Suspense.');
  if (same(name, deps.bank)) throw new PostError('The ledger of a line cannot be the bank ledger itself.');

  const bank = await counterLedger(deps.bank, deps).catch((err) => {
    throw err instanceof PostError ? new PostError(`Bank ledger "${deps.bank}" is not in TallyPrime.`) : err;
  });
  const counter = await counterLedger(name, deps);
  const contra = CASH_OR_BANK.test(counter.parent) || same(name, W.cashLedger);
  const type = contra ? 'Contra' : incoming ? 'Receipt' : 'Payment';
  const number = await deps.assignNumber(type, fresh);
  const kind = contra ? null : deps.partyKind(counter.name);

  // Settling bills: the ones the line names, in order, and the rest on account (parties only).
  let allocations = '';
  if (kind) {
    const open = new Map(deps.billsFor(counter.name, incoming).map((b) => [b.ref, b.amount]));
    const sign = incoming ? 1 : -1;
    let left = a;
    for (const ref of line.invoices ?? []) {
      if (left <= 0) break;
      const paid = round2(Math.min(left, open.get(ref) ?? left));
      if (paid <= 0) continue;
      allocations += bill(ref, 'Agst Ref', sign * paid);
      left = round2(left - paid);
    }
    if (left > 0) allocations += bill(number, 'On Account', sign * left);
  }
  const bankAlloc = (amount) => `<BANKALLOCATIONS.LIST>${tag('TRANSACTIONTYPE', bankTypeOf(line.narration))}${tag('AMOUNT', money(amount))}</BANKALLOCATIONS.LIST>`;
  const inner = incoming
    ? ledgerLine(deps.bank, -a, { bank: bankAlloc(-a) }) + ledgerLine(counter.name, a, { party: Boolean(kind), allocations })
    : ledgerLine(counter.name, -a, { party: Boolean(kind), allocations }) + ledgerLine(deps.bank, a, { bank: bankAlloc(a) });

  const narration = [line.narration, line.ref && !line.narration.includes(line.ref) ? `Ref ${line.ref}` : ''].filter(Boolean).join(' ').slice(0, 240);
  const tallyId = voucherId(type, line.date, number);
  const exists = deps.adopt && !fresh && (await voucherExists(type, number, line.date));
  const xml = voucherXml({
    type,
    action: exists ? 'Alter' : 'Create',
    ident: exists ? { date: line.date, number } : null,
    view: 'Accounting Voucher View',
    date: line.date,
    number,
    party: kind ? counter.name : '',
    narration,
    inner,
  });
  await importIt(importVouchersRequest(xml, company()));
  return { tallyId, ledger: counter.name, number, type, bankLedger: bank.name };
}

// ------------------------------------------------------- customer details

/**
 * Writes a customer's contact details and default credit period onto the customer's ledger (an Alter that only names
 * the fields it sets, so everything else on the ledger stays). Only what is given is sent: nothing is ever blanked.
 * `details`: { email, emailCc, mobile, phone, creditDays }
 */
export async function sendCustomerDetails(party, details) {
  assertName(party, 'The customer name');
  if (!(await ledgerExists(party))) {
    throw new PostError(`Customer "${party}" is not in TallyPrime, so there is no ledger to put the details on.`);
  }
  const xml =
    `<LEDGER NAME="${attr(party)}" ACTION="Alter">` +
    (details.email ? tag('EMAIL', details.email) : '') +
    (details.emailCc ? tag('EMAILCC', details.emailCc) : '') +
    (details.mobile ? tag('LEDGERMOBILE', details.mobile) : '') +
    (details.phone ? tag('LEDGERPHONE', details.phone) : '') +
    (details.creditDays ? tag('BILLCREDITPERIOD', `${details.creditDays} Days`) : '') +
    '</LEDGER>';
  await importIt(importMastersRequest(xml, company()));
}

// ------------------------------------------------------------------ the API

/**
 * Creates the entry in TallyPrime, or alters it there when it was sent before (`entry.tallyId`).
 * `deps.openBills(party)` lists the open invoices of a customer; `deps.adopt` says an earlier attempt may
 * have got through, so what is already there is taken as sent. Returns { tallyId }.
 */
export async function sendEntry(entry, deps = {}) {
  const d = { openBills: () => [], adopt: false, ...deps };
  if (entry.kind in VOUCHER_KINDS) return sendVoucher(entry, VOUCHER_KINDS[entry.kind], d);
  if (entry.kind === 'ledger') return sendLedger(entry, d);
  if (entry.kind === 'stock-item') return sendStockItem(entry, d);
  throw new PostError(`${entry.kind} entries are not sent to TallyPrime.`);
}

/** Takes a sent entry out of TallyPrime again: a voucher is cancelled, a master is deleted. */
export async function removeEntry(entry) {
  if (!entry.tallyId) return;
  if (entry.kind in VOUCHER_KINDS) await cancelVoucher(entry);
  else await deleteMaster(entry);
}
