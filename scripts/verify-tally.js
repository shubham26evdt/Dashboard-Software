// Checks that everything the dashboard can store reaches TallyPrime: run it against a TEST company.
//
//   npm run verify-tally -- --company "Name of the open company"
//   options: --date YYYY-MM-DD   the date of the test vouchers (default today; must be inside the company's books)
//            --keep              leave the test records in the company instead of cancelling / deleting them
//
// It uses the same code the dashboard uses to write, against the TallyPrime in TALLY_URL (see .env). It creates
// a handful of records named "ZZ Verify ..." (a customer, a supplier, two ledgers, two stock items) and one
// voucher of every kind the dashboard sends, reads each back from TallyPrime, changes it, then cancels the vouchers
// and deletes the records again. Every step prints PASS or FAIL with TallyPrime's own message.
//
// It refuses to run unless --company names the open company exactly, so it can never be pointed at real books by
// accident. Even so, run it on a copy or a test company: the Sales, Purchase, Sales Returns and Purchase Returns
// ledgers are created if the company has none, and are left in place.

import { config } from '../server/config.js';
import { pingTally, tallyRequest } from '../server/tally/client.js';
import { parseCompanies, parseLedgerContacts, parseMasters, parseVoucherLookup } from '../server/tally/parse.js';
import { removeEntry, sendCustomerDetails, sendEntry, VOUCHER_KINDS } from '../server/tally/post.js';
import { escapeXml, importMastersRequest, requests } from '../server/tally/requests.js';
import { tallyImport } from '../server/tally/client.js';

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? null : args[i + 1]?.startsWith('--') || args[i + 1] === undefined ? true : args[i + 1];
};
const confirmed = flag('company');
const keep = flag('keep') === true;
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const date = typeof flag('date') === 'string' ? flag('date') : iso(new Date());
const day = (() => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d);
})();
const opts = { company: config.tallyCompany };
const ask = (xml) => tallyRequest(xml, { url: config.tallyUrl, timeoutMs: config.tallyTimeoutMs });
const plusDays = (n) => iso(new Date(day.getTime() + n * 864e5));

const NAMES = { customer: 'ZZ Verify Customer', supplier: 'ZZ Verify Supplier', expense: 'ZZ Verify Expense', bank: 'ZZ Verify Bank', itemA: 'ZZ Verify Item A', itemB: 'ZZ Verify Item B' };

const results = [];
let currentSection = '';
const record = (status, what, detail = '') => {
  results.push({ section: currentSection, status, what, detail });
  const mark = status === 'PASS' ? 'PASS' : status === 'WARN' ? 'warn' : 'FAIL';
  console.log(`  ${mark.padEnd(4)}  ${what}${detail ? `\n          ${String(detail).replace(/\n/g, '\n          ')}` : ''}`);
};
const section = (name) => {
  currentSection = name;
  console.log(`\n${name}`);
};
/** Runs one step; an error becomes a FAIL with TallyPrime's message instead of stopping the run. */
async function step(what, fn, { warn = false } = {}) {
  try {
    const detail = await fn();
    record('PASS', what, typeof detail === 'string' ? detail : '');
    return true;
  } catch (err) {
    record(warn ? 'WARN' : 'FAIL', what, err.message);
    return false;
  }
}
const expect = (cond, message) => {
  if (!cond) throw new Error(message);
};

// A cancelled voucher keeps its number in TallyPrime, so every run uses numbers of its own.
const RUN = Date.now().toString(36).slice(-5).toUpperCase();

const base = { date, channel: 'manual', tallyTries: 0, tallyId: null, status: 'not_synced', narration: 'ZZ Verify (can be deleted)', details: {} };
let serial = 0;
const entry = (kind, party, amount, details = {}, extra = {}) => ({ ...base, id: `verify-${(serial += 1)}`, kind, party, amount, number: '', details, ...extra });

async function readVoucher(type, number) {
  const found = parseVoucherLookup(await ask(requests.voucherByNumber({ type, number, from: day, to: day, ...opts })));
  return found.find((v) => v.type.toLowerCase() === type.toLowerCase() && v.number === number);
}
const hasMaster = async (request, tag, name) => parseMasters(await ask(request), tag).some((m) => m.name.toLowerCase() === name.toLowerCase());

// ---------------------------------------------------------------- start

if (!(await pingTally({ url: config.tallyUrl, timeoutMs: 5000 }))) {
  console.error(`TallyPrime does not answer at ${config.tallyUrl}. Open TallyPrime with a test company and switch its server on (see the README).`);
  process.exit(2);
}
const open = parseCompanies(await ask(requests.companies(opts)));
const company = config.tallyCompany || open[0] || '';
console.log(`TallyPrime at ${config.tallyUrl}`);
console.log(`Company: ${company || '(none open)'}${open.length > 1 ? `   (${open.length} open: ${open.join(', ')})` : ''}`);
if (!company) process.exit(2);
if (typeof confirmed !== 'string' || confirmed.trim().toLowerCase() !== company.toLowerCase()) {
  console.error(
    `\nThis writes test records into the company above and removes them again. To confirm it is a test company, run:\n\n  npm run verify-tally -- --company "${company}"\n`,
  );
  process.exit(2);
}
console.log(`Test date: ${date}${keep ? '   (test records will be kept)' : ''}`);

const made = []; // what to take out again: { kind, entry }
const sent = async (e) => {
  const { tallyId } = await sendEntry(e, { openBills: () => [], adopt: false });
  e.tallyId = tallyId;
  e.status = 'posted';
  if (!made.includes(e)) made.push(e);
  return tallyId;
};

// ------------------------------------------------------------ the masters

section('Masters (ledgers and stock items)');
const masters = [
  entry('ledger', NAMES.customer, 0, { group: 'Sundry Debtors', phone: '9811100000', openingBalance: 0, openingType: 'Dr' }),
  entry('ledger', NAMES.supplier, 0, { group: 'Sundry Creditors', openingBalance: 0, openingType: 'Cr' }),
  entry('ledger', NAMES.expense, 0, { group: 'Indirect Expenses', openingBalance: 0, openingType: 'Dr' }),
  entry('ledger', NAMES.bank, 0, { group: 'Bank Accounts', openingBalance: 0, openingType: 'Dr' }),
];
for (const m of masters) {
  const ok = await step(`create ledger "${m.party}" under ${m.details.group}`, async () => {
    await sent(m);
    expect(await hasMaster(requests.ledgerByName(m.party, opts), 'LEDGER', m.party), 'TallyPrime accepted it but does not list it');
  });
  if (!ok) console.log('        (later steps that need this ledger will fail too)');
}
const items = [
  entry('stock-item', NAMES.itemA, 500, { group: 'ZZ Verify Group', unit: 'Nos', gst: 0, openingQty: 10, openingRate: 50 }),
  entry('stock-item', NAMES.itemB, 0, { group: 'ZZ Verify Group', unit: 'Nos', gst: 0, openingQty: 0, openingRate: 0 }),
];
for (const it of items) {
  await step(`create stock item "${it.party}" (its unit and stock group are created first if missing)`, async () => {
    await sent(it);
    expect(await hasMaster(requests.stockItemByName(it.party, opts), 'STOCKITEM', it.party), 'TallyPrime accepted it but does not list it');
  });
}
await step('alter a ledger (change its phone)', async () => {
  const m = masters[0];
  m.details = { ...m.details, phone: '9811100001' };
  await sent(m);
});
await step('alter a stock item (change its opening quantity)', async () => {
  const it = items[0];
  it.details = { ...it.details, openingQty: 20 };
  it.amount = 1000;
  await sent(it);
});

// -------------------------------------------------------------- customers

section('Customer details written to the ledger');
await step('write email, mobile and credit period to a ledger', async () => {
  await sendCustomerDetails(NAMES.customer, { email: 'verify@example.com', emailCc: 'cc@example.com', mobile: '9876500001', creditDays: 30 });
});
await step('read the contact fields back from TallyPrime', async () => {
  const [c] = parseLedgerContacts(await ask(requests.ledgerContact(NAMES.customer, opts)));
  expect(c, 'the ledger was not found');
  const seen = [['email', c.email === 'verify@example.com'], ['CC email', c.emailCc === 'cc@example.com'], ['mobile', c.mobile === '9876500001']];
  const missing = seen.filter(([, ok]) => !ok).map(([n]) => n);
  expect(!missing.length, `TallyPrime did not report: ${missing.join(', ')} (it answered ${JSON.stringify(c)})`);
  return c.creditPeriod
    ? `credit period reads back as "${c.creditPeriod.trim()}"`
    : 'the credit period is NOT reported back. It may not be set, or the tag differs in this TallyPrime release: check the ledger in TallyPrime (Alter > the ledger > Default credit period)';
});

// --------------------------------------------------------------- vouchers

const VOUCHERS = [
  ['invoice', NAMES.customer, 1000, { dueDate: plusDays(30) }],
  ['credit-note', NAMES.customer, 100, {}],
  ['purchase-bills', NAMES.supplier, 2000, { dueDate: plusDays(30) }],
  ['debit-note', NAMES.supplier, 50, {}],
  ['receipts', NAMES.customer, 500, { mode: 'NEFT / RTGS', invoices: [], bank: NAMES.bank }],
  ['contra', `${NAMES.bank} → ${config.tallyWrite.cashLedger}`, 700, { from: NAMES.bank, to: config.tallyWrite.cashLedger, instrument: 'Cash deposit' }],
  ['journals', NAMES.expense, 75, { dr: NAMES.expense, cr: NAMES.supplier }],
  ['stock-journal', NAMES.itemA, 100, { source: NAMES.itemA, sourceQty: 2, destination: NAMES.itemB, destQty: 2 }],
  ['sales-order', NAMES.customer, 100, { item: NAMES.itemA, qty: 1, deliveryDate: plusDays(5) }],
  ['purchase-order', NAMES.supplier, 100, { item: NAMES.itemA, qty: 1, deliveryDate: plusDays(5) }],
  ['delivery-note', NAMES.customer, 100, { item: NAMES.itemA, qty: 1 }],
  ['receipt-note', NAMES.supplier, 100, { item: NAMES.itemA, qty: 1 }],
];
const ACCOUNTING = new Set(['Sales', 'Credit Note', 'Purchase', 'Debit Note', 'Receipt', 'Contra', 'Journal']);

for (const [kind, party, amount, details] of VOUCHERS) {
  const type = VOUCHER_KINDS[kind].type;
  const number = `ZZV-${RUN}-${VOUCHER_KINDS[kind].prefix.replace('DB-', '')}`;
  section(`${type} voucher (the dashboard's "${kind}")`);
  const e = entry(kind, party, amount, details, { number });
  const created = await step(`create ${type} ${number}`, async () => {
    await sent(e);
    const v = await readVoucher(type, number);
    expect(v && !v.cancelled, 'TallyPrime accepted it but a look-up by number does not find it');
    if (ACCOUNTING.has(type)) expect(Math.abs(v.amount - amount) < 0.01, `it is there but for ${v.amount}, not ${amount}`);
  });
  if (!created) continue;
  await step('alter it (change the amount)', async () => {
    e.amount = amount + 10;
    await sendEntry(e, { openBills: () => [], adopt: false });
    const v = await readVoucher(type, number);
    expect(v && !v.cancelled, 'it is gone after the alter');
    if (ACCOUNTING.has(type)) expect(Math.abs(v.amount - (amount + 10)) < 0.01, `still ${v.amount} after the alter, not ${amount + 10}`);
  });
  if (!keep) {
    await step('cancel it', async () => {
      await removeEntry(e);
      const v = await readVoucher(type, number);
      expect(!v || v.cancelled, 'it is still active after the cancel');
      made.splice(made.indexOf(e), 1);
    });
  }
}

// ---------------------------------------------------------------- clean up

if (!keep) {
  section('Clean-up');
  for (const m of [...made].reverse()) {
    const what = m.kind === 'ledger' ? 'ledger' : m.kind === 'stock-item' ? 'stock item' : `${VOUCHER_KINDS[m.kind]?.type ?? m.kind} voucher`;
    await step(`remove ${what} "${m.number || m.party}"`, () => removeEntry(m), { warn: true });
  }
  await step('delete the test stock group "ZZ Verify Group"', async () => {
    const xml = `<STOCKGROUP NAME="${escapeXml('ZZ Verify Group')}" ACTION="Delete"><NAME.LIST><NAME>ZZ Verify Group</NAME></NAME.LIST></STOCKGROUP>`;
    await tallyImport(importMastersRequest(xml, opts), { url: config.tallyUrl, timeoutMs: config.tallyTimeoutMs });
  }, { warn: true });
}

// ----------------------------------------------------------------- summary

const count = (s) => results.filter((r) => r.status === s).length;
console.log(`\n${'-'.repeat(60)}\n${count('PASS')} passed, ${count('FAIL')} failed, ${count('WARN')} warnings`);
const failedSections = [...new Set(results.filter((r) => r.status === 'FAIL').map((r) => r.section))];
if (failedSections.length) console.log(`Failed in: ${failedSections.join('; ')}`);
if (count('WARN') || keep) console.log('Some "ZZ Verify ..." records may remain in the company; delete them by hand if so.');
process.exit(count('FAIL') ? 1 : 0);
