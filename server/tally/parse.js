// Turns parsed Tally XML into plain JavaScript records.

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const DAY_MS = 86_400_000;

const asArray = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
const round2 = (n) => Math.round(n * 100) / 100;

/** Text of a node that may carry attributes ({ '#text': '...', '@TYPE': 'Amount' }). */
export function textOf(node) {
  if (node == null) return '';
  if (typeof node === 'object') return node['#text'] == null ? '' : String(node['#text']);
  return String(node);
}

export function startOfDay(d = new Date()) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function daysBetween(from, to) {
  return Math.round((startOfDay(to) - startOfDay(from)) / DAY_MS);
}

export function isoDate(d) {
  if (!d) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Parses "1-Apr-25", "1-Apr-2025" and "20250401". Returns a local Date or null. */
export function parseTallyDate(value) {
  const s = textOf(value).trim();
  if (!s) return null;

  let m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));

  m = s.match(/^(\d{1,2})[-\s]([A-Za-z]{3})[A-Za-z]*[-\s](\d{2}|\d{4})$/);
  if (m) {
    const month = MONTHS[m[2].toLowerCase()];
    if (month == null) return null;
    let year = Number(m[3]);
    if (m[3].length === 2) year += year >= 70 ? 1900 : 2000;
    return new Date(year, month, Number(m[1]));
  }
  return null;
}

/**
 * Parses Tally amounts: "-125000.00", "1,25,000.00 Dr", "₹ 4,500 Cr".
 * Tally's sign convention: debit = negative, credit = positive, so a Dr
 * suffix forces a negative value and Cr a positive one.
 */
export function parseAmount(value) {
  let s = textOf(value).trim();
  if (!s) return 0;
  let sign = 0;
  const suffix = s.match(/\s*(Dr|Cr)\.?$/i);
  if (suffix) {
    sign = suffix[1].toLowerCase() === 'dr' ? -1 : 1;
    s = s.slice(0, suffix.index);
  }
  s = s.replace(/[₹,\s]/g, '').replace(/^Rs\.?/i, '');
  if (/^\(.*\)$/.test(s)) s = `-${s.slice(1, -1)}`;
  const n = Number(s);
  if (!Number.isFinite(n)) return 0;
  return round2(sign ? sign * Math.abs(n) : n);
}

/**
 * Bills Receivable / Bills Payable report. Tally exports each bill as flat
 * sibling groups, so the arrays are zipped by index. Receivables are debit
 * (negative BILLCL), payables credit (positive). Settled or advance bills
 * (amount <= 0) are dropped.
 */
export function parseBills(envelope, kind, today = startOfDay()) {
  const fixed = asArray(envelope?.BILLFIXED);
  const closing = asArray(envelope?.BILLCL);
  const due = asArray(envelope?.BILLDUE);
  const overdue = asArray(envelope?.BILLOVERDUE);

  return fixed
    .map((f, i) => {
      const raw = parseAmount(closing[i]);
      const amount = kind === 'receivable' ? -raw : raw;
      const date = parseTallyDate(f?.BILLDATE);
      const dueDate = parseTallyDate(due[i]) ?? date;
      const tallyOverdue = Number(textOf(overdue[i]));
      const overdueDays = dueDate ? daysBetween(dueDate, today) : Number.isFinite(tallyOverdue) ? tallyOverdue : 0;
      return {
        ref: textOf(f?.BILLREF),
        party: textOf(f?.BILLPARTY),
        date: isoDate(date),
        dueDate: isoDate(dueDate),
        amount,
        overdueDays,
        ageDays: date ? daysBetween(date, today) : Math.max(overdueDays, 0),
      };
    })
    .filter((b) => b.amount > 0);
}

/**
 * Finds the first array (or single node) stored under `key` anywhere in the tree.
 * TallyPrime puts a block of record COUNTS (<DESC><CMPINFO><VOUCHER>2</VOUCHER><LEDGER>7</LEDGER>...)
 * before the data, so that block is skipped: otherwise "2" would be found instead of the vouchers.
 */
function findAll(node, key, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 8) return [];
  if (node[key] != null) return asArray(node[key]);
  for (const [name, value] of Object.entries(node)) {
    if (name === 'DESC') continue;
    const found = findAll(value, key, depth + 1);
    if (found.length) return found;
  }
  return [];
}

/** Cash & bank groups. Balances are debit (negative), so cash & bank = −sum. */
export function parseCashBank(envelope) {
  const groups = findAll(envelope, 'GROUP').map((g) => ({
    name: g['@NAME'] ?? textOf(g.NAME),
    closing: parseAmount(g.CLOSINGBALANCE),
  }));
  return { groups, total: round2(-groups.reduce((s, g) => s + g.closing, 0)) };
}

/** The ledgers under those groups, one per cash or bank account. `closing` keeps Tally's sign (debit = negative). */
export function parseCashBankLedgers(envelope) {
  return findAll(envelope, 'LEDGER')
    .map((l) => ({
      name: l['@NAME'] ?? textOf(l.NAME),
      group: textOf(l.PARENT),
      closing: parseAmount(l.CLOSINGBALANCE),
    }))
    .filter((l) => l.name);
}

const isYes = (node) => /^yes$/i.test(textOf(node).trim());

/**
 * The ledger lines of a voucher. TallyPrime can send the same lines twice, in ALLLEDGERENTRIES.LIST (all of
 * them) and again in LEDGERENTRIES.LIST (some of them): reading both would count every tax twice. Read the full
 * list when it is there, and the other one only when it is not.
 */
const ledgerEntriesOf = (v) => {
  const all = asArray(v['ALLLEDGERENTRIES.LIST']);
  return all.length ? all : asArray(v['LEDGERENTRIES.LIST']);
};

/**
 * Who a voucher is with, and the ledger lines that are theirs. For a receipt or payment TallyPrime's own
 * PARTYLEDGERNAME is the account the money went into or came from ("Cash", the bank), so the customer or supplier
 * is read from the other side: the credit lines of a receipt, the debit lines of a payment (one receipt can hold
 * several customers; the voucher is then listed under the first, and each bill keeps its own customer).
 */
function partyOf(v, entries) {
  const named = textOf(v.PARTYLEDGERNAME);
  const type = textOf(v.VOUCHERTYPENAME) || v['@VCHTYPE'] || '';
  const side = /^receipt/i.test(type) ? 1 : /^payment/i.test(type) ? -1 : 0; // credit is positive in Tally
  const theirs = side ? entries.filter((e) => parseAmount(e.AMOUNT) * side > 0) : [];
  if (!theirs.length) return { party: named, lines: entries.filter((e) => textOf(e.LEDGERNAME) === named) };
  const has = (test) => theirs.find(test);
  const main =
    has((e) => textOf(e.LEDGERNAME) === named) ??
    has((e) => asArray(e['BILLALLOCATIONS.LIST']).some((a) => textOf(a.BILLTYPE))) ??
    has((e) => isYes(e.ISPARTYLEDGER)) ??
    theirs[0];
  return { party: textOf(main.LEDGERNAME), lines: [main, ...theirs.filter((e) => e !== main)] };
}

/**
 * Vouchers with their party bill allocations (invoice refs, credit period)
 * and, for receipts, the payment mode from the bank allocation.
 */
export function parseVouchers(envelope) {
  // A cancelled voucher stays in Tally's books with its number, and an optional one is waiting there to be
  // made regular: neither counts for anything.
  return findAll(envelope, 'VOUCHER').filter((v) => !isYes(v.ISCANCELLED) && !isYes(v.ISOPTIONAL)).map((v) => {
    const entries = ledgerEntriesOf(v);
    const { party, lines: partyLines } = partyOf(v, entries);
    const allocations = partyLines
      .flatMap((e) => asArray(e['BILLALLOCATIONS.LIST']).map((a) => ({ ref: textOf(a.NAME), party: textOf(e.LEDGERNAME), amount: Math.abs(parseAmount(a.AMOUNT)), type: textOf(a.BILLTYPE) })))
      .filter((a) => a.ref);
    const creditPeriod = textOf(asArray(partyLines[0]?.['BILLALLOCATIONS.LIST'])[0]?.BILLCREDITPERIOD);
    const days = parseInt(creditPeriod, 10);

    let mode = '';
    for (const e of entries) {
      if (partyLines.includes(e)) continue;
      const tx = textOf(asArray(e['BANKALLOCATIONS.LIST'])[0]?.TRANSACTIONTYPE);
      if (tx) mode = tx;
      else if (!mode && /^cash$/i.test(textOf(e.LEDGERNAME))) mode = 'Cash';
    }

    return {
      date: isoDate(parseTallyDate(v.DATE)),
      type: textOf(v.VOUCHERTYPENAME) || v['@VCHTYPE'] || '',
      number: textOf(v.VOUCHERNUMBER),
      party,
      amount: Math.abs(parseAmount(v.AMOUNT)),
      reference: textOf(v.REFERENCE),
      allocations,
      refs: allocations.map((a) => a.ref),
      creditDays: Number.isFinite(days) ? days : null,
      mode,
    };
  });
}

/** The vouchers a look-up by number found, cancelled ones included. */
export function parseVoucherLookup(envelope) {
  return findAll(envelope, 'VOUCHER').map((v) => ({
    type: textOf(v.VOUCHERTYPENAME) || v['@VCHTYPE'] || '',
    number: textOf(v.VOUCHERNUMBER),
    reference: textOf(v.REFERENCE),
    masterId: textOf(v.MASTERID).trim(),
    date: isoDate(parseTallyDate(v.DATE)),
    amount: Math.abs(parseAmount(v.AMOUNT)),
    cancelled: isYes(v.ISCANCELLED),
  }));
}

/** The contact fields of ledgers, as TallyPrime reports them (empty text when it reports nothing). */
export function parseLedgerContacts(envelope) {
  return findAll(envelope, 'LEDGER').map((l) => ({
    name: l['@NAME'] ?? textOf(l.NAME),
    email: textOf(l.EMAIL),
    emailCc: textOf(l.EMAILCC),
    mobile: textOf(l.LEDGERMOBILE),
    phone: textOf(l.LEDGERPHONE),
    creditPeriod: textOf(l.BILLCREDITPERIOD),
  }));
}

/** Masters of one kind (LEDGER, STOCKITEM, UNIT, STOCKGROUP): name, group and base unit. */
export function parseMasters(envelope, tag) {
  return findAll(envelope, tag).map((m) => ({
    name: m['@NAME'] ?? textOf(m.NAME),
    parent: textOf(m.PARENT),
    unit: textOf(m.BASEUNITS),
  }));
}

/** Party ledgers: name, group, primary group and closing balance. */
export function parseLedgers(envelope) {
  return findAll(envelope, 'LEDGER').map((l) => ({
    name: l['@NAME'] ?? textOf(l.NAME),
    parent: textOf(l.PARENT),
    primary: textOf(l.DASHPRIMARY) || textOf(l.PARENT),
    closing: parseAmount(l.CLOSINGBALANCE),
  }));
}

/**
 * Stock items with closing quantity, rate and value. Tally exports the value of
 * stock on hand as a debit (negative), so it is flipped to a positive amount.
 */
export function parseStockItems(envelope) {
  const number = (text) => {
    const n = parseFloat(String(text ?? '').replace(/,/g, '').trim());
    return Number.isFinite(n) ? n : 0;
  };
  return findAll(envelope, 'STOCKITEM').map((s) => {
    const qtyText = textOf(s.CLOSINGBALANCE).trim();
    return {
      name: s['@NAME'] ?? textOf(s.NAME),
      group: textOf(s.PARENT) || 'Primary',
      category: textOf(s.CATEGORY).replace(/^Not Applicable$/i, ''),
      unit: textOf(s.BASEUNITS) || qtyText.replace(/^-?[\d.,]+\s*/, ''),
      qty: number(qtyText),
      rate: number(textOf(s.CLOSINGRATE).split('/')[0]),
      value: round2(-parseAmount(s.CLOSINGVALUE)),
    };
  });
}

export function parseCompanies(envelope) {
  return findAll(envelope, 'COMPANY')
    .map((c) => c['@NAME'] ?? textOf(c.NAME))
    .filter(Boolean);
}

const lines = (list) => asArray(list).map(textOf).map((s) => s.trim()).filter(Boolean);

/** Address and GST registration of a company (the first one, or `name`). */
export function parseCompanyInfo(envelope, name) {
  const companies = findAll(envelope, 'COMPANY');
  const c = companies.find((x) => (x['@NAME'] ?? textOf(x.NAME)) === name) ?? companies[0];
  if (!c) return null;
  return {
    name: c['@NAME'] ?? textOf(c.NAME),
    address: lines(c['ADDRESS.LIST']?.ADDRESS),
    state: textOf(c.STATENAME).replace(/^\W*Not Applicable$/i, ''), // what TallyPrime says when none was chosen
    pincode: textOf(c.PINCODE),
    gstin: textOf(c.GSTREGISTRATIONNUMBER),
  };
}

/** "1,250.00/Nos" -> { value: 1250, unit: 'Nos' }; " 10 Nos" -> { value: 10, unit: 'Nos' } */
function valueWithUnit(node) {
  const s = textOf(node).trim();
  const m = s.match(/^(-?[\d,.]+)\s*\/?\s*(.*)$/);
  if (!m) return { value: 0, unit: '' };
  return { value: Math.abs(Number(m[1].replace(/,/g, ''))) || 0, unit: m[2].trim() };
}

/**
 * The stock lines of the sales vouchers in a voucher export: which item, how many, for how much
 * (before tax) and when. Orders, notes and returns are not sales, so they are left out.
 */
export function parseSalesLines(envelope) {
  const lines = [];
  for (const v of findAll(envelope, 'VOUCHER')) {
    const type = textOf(v.VOUCHERTYPENAME) || v['@VCHTYPE'] || '';
    if (!/sales|invoice/i.test(type) || /order|note|return/i.test(type)) continue;
    const date = isoDate(parseTallyDate(v.DATE));
    for (const e of [...asArray(v['ALLINVENTORYENTRIES.LIST']), ...asArray(v['INVENTORYENTRIES.LIST'])]) {
      const name = textOf(e.STOCKITEMNAME);
      if (!name) continue;
      lines.push({ date, name, qty: valueWithUnit(e.BILLEDQTY ?? e.ACTUALQTY).value, amount: Math.abs(parseAmount(e.AMOUNT)) });
    }
  }
  return lines;
}

/** One sales invoice with stock lines, tax ledgers and buyer details. */
export function parseInvoiceDetail(envelope) {
  const v = findAll(envelope, 'VOUCHER')[0];
  if (!v) return null;
  const party = textOf(v.PARTYLEDGERNAME);

  const items = [...asArray(v['ALLINVENTORYENTRIES.LIST']), ...asArray(v['INVENTORYENTRIES.LIST'])].map((e) => {
    const qty = valueWithUnit(e.BILLEDQTY ?? e.ACTUALQTY);
    const rate = valueWithUnit(e.RATE);
    return {
      name: textOf(e.STOCKITEMNAME),
      hsn: textOf(e.GSTHSNNAME) || textOf(e.HSNCODE),
      batch: textOf(asArray(e['BATCHALLOCATIONS.LIST'])[0]?.BATCHNAME),
      qty: qty.value,
      unit: qty.unit || rate.unit,
      rate: rate.value,
      discount: Math.abs(parseAmount(e.DISCOUNT)),
      amount: Math.abs(parseAmount(e.AMOUNT)),
    };
  });

  const taxes = [];
  for (const e of ledgerEntriesOf(v)) {
    const ledger = textOf(e.LEDGERNAME);
    const kind = ledger.match(/\b(CGST|SGST|UTGST|IGST|CESS)\b/i)?.[1]?.toUpperCase();
    if (!kind || ledger === party) continue;
    const rate = Number(ledger.match(/@\s*([\d.]+)\s*%/)?.[1]);
    taxes.push({ ledger, kind, rate: Number.isFinite(rate) ? rate : null, amount: Math.abs(parseAmount(e.AMOUNT)) });
  }

  return {
    number: textOf(v.VOUCHERNUMBER),
    date: isoDate(parseTallyDate(v.DATE)),
    type: textOf(v.VOUCHERTYPENAME),
    party,
    amount: Math.abs(parseAmount(v.AMOUNT)),
    buyer: {
      name: textOf(v.BASICBUYERNAME) || party,
      address: lines(v['BASICBUYERADDRESS.LIST']?.BASICBUYERADDRESS),
      gstin: textOf(v.PARTYGSTIN),
      state: textOf(v.STATENAME),
      placeOfSupply: textOf(v.PLACEOFSUPPLY),
    },
    terms: textOf(v.BASICDUEDATEOFPYMT),
    orderRef: textOf(v.BASICORDERREF),
    shippedBy: textOf(v.BASICSHIPPEDBY),
    destination: textOf(v.BASICFINALDESTINATION),
    narration: textOf(v.NARRATION),
    items,
    taxes,
  };
}
