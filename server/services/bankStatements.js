// Bank statements on the Banking To Tally screen: reading an upload into lines, showing a statement with a suggested
// ledger for every line, saving what a person chose, and posting the lines to TallyPrime (see outbox.js).

import { config } from '../config.js';
import { InvalidInput, addEntry, getEntry, updateEntry } from '../store/db.js';
import { addLines, lineCounts, linesOf, linesOfOthers, listRules, updateLine } from '../store/bank.js';
import { listBankLedgers, listLedgerNames } from '../tally/post.js';
import { suggest } from './bankMatch.js';
import { parseStatement } from './bankStatement.js';
import { sendEntryNow } from './outbox.js';
import { getSnapshot } from './sync.js';

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Lists that need TallyPrime: its ledgers and bank ledgers. Without a connection the dashboard's own copy is used. */
async function tallyLists() {
  const snapshot = getSnapshot();
  const fromSnapshot = (snapshot?.ledgers ?? []).map((l) => l.name);
  const [names, banks] = await Promise.all([listLedgerNames().catch(() => null), listBankLedgers().catch(() => null)]);
  return { names: names ?? fromSnapshot, banks: banks ?? [], online: names !== null };
}

/** Which of the bank ledgers a statement is probably of: its name or last digits are in the ledger's name. */
function guessBank(banks, { bankName, accountEnding }) {
  const hit = banks.find((b) => (accountEnding && b.includes(accountEnding)) || (bankName && b.toLowerCase().includes(bankName.toLowerCase().split(' ')[0])));
  return hit ?? (banks.length === 1 ? banks[0] : '');
}

// -------------------------------------------------------------------- upload

/** Reads an uploaded statement, saves it with its lines, and returns the statement entry. */
export async function importStatement(buffer, fileName) {
  const parsed = parseStatement(buffer, fileName); // throws a 422 with the reason when the file is not a statement

  // A line that is already in an earlier statement (the same file again, or an overlapping period) is not posted twice.
  const seen = new Map();
  for (const l of linesOfOthers('')) {
    const list = seen.get(l.fingerprint) ?? [];
    list.push(l.statementId);
    seen.set(l.fingerprint, list);
  }
  const occurrence = new Map();
  const lines = parsed.lines.map((l) => {
    const k = occurrence.get(l.fingerprint) ?? 0;
    occurrence.set(l.fingerprint, k + 1);
    const earlier = seen.get(l.fingerprint)?.[k];
    if (!earlier) return l;
    const from = getEntry(earlier)?.party ?? 'an earlier statement';
    return { ...l, status: 'skipped', skipReason: `Already in ${from}` };
  });

  const { banks } = await tallyLists();
  const entry = await addEntry({
    kind: 'bank-statements',
    date: today(),
    party: fileName.slice(0, 120),
    amount: 0,
    number: '',
    narration: parsed.warnings.join(' ').slice(0, 500),
    status: 'review',
    channel: 'upload',
    details: {
      bank: guessBank(banks, parsed) || '',
      account: parsed.accountEnding,
      bankName: parsed.bankName,
      periodFrom: parsed.periodFrom,
      periodTo: parsed.periodTo,
    },
  });
  await addLines(entry.id, lines);
  return withCounts(entry);
}

const withCounts = (entry) => ({ ...entry, lines: lineCounts(entry.id) });

// ---------------------------------------------------------------------- view

/** A voucher already in TallyPrime with the same date and amount, which may be this very transaction entered by hand. */
function lookAlike(line, vouchers) {
  const money = line.credit > 0 ? line.credit : line.debit;
  const types = line.credit > 0 ? ['Receipt', 'Contra', 'Journal'] : ['Payment', 'Contra', 'Journal'];
  const v = vouchers.find((x) => x.date === line.date && Math.abs(x.amount - money) < 0.005 && types.includes(x.type) && !/^DB-B/.test(x.number));
  return v ? `Looks like ${v.type} ${v.number}${v.party ? ` (${v.party})` : ''}, already in TallyPrime` : '';
}

/** One statement for the review screen: its lines with the ledger suggested for each, and the lists to choose from. */
export async function statementView(entry) {
  const snapshot = getSnapshot();
  const { names, banks, online } = await tallyLists();

  const kind = new Map();
  for (const l of snapshot?.ledgers ?? []) kind.set(l.name.toLowerCase(), /debtors/i.test(l.primary) ? 'debtor' : /creditors/i.test(l.primary) ? 'creditor' : 'other');
  for (const b of banks) kind.set(b.toLowerCase(), 'bank');
  const ctx = {
    ledgers: [...new Set(names)].map((name) => ({ name, kind: kind.get(name.toLowerCase()) ?? 'other' })),
    receivables: snapshot?.receivables ?? [],
    payables: snapshot?.payables ?? [],
    rules: listRules(),
    cashLedger: config.tallyWrite.cashLedger,
    exclude: entry.details?.bank ?? '',
  };

  const lines = linesOf(entry.id).map((l) => {
    const open = l.status === 'new' || l.status === 'error';
    return {
      id: l.id,
      lineNo: l.lineNo,
      date: l.date,
      narration: l.narration,
      ref: l.ref,
      debit: l.debit,
      credit: l.credit,
      balance: l.balance,
      ledger: l.ledger,
      invoices: l.invoices,
      status: l.status,
      skipReason: l.skipReason,
      number: l.number,
      tallyError: l.tallyError,
      suggestion: open && !l.ledger ? suggest(l, ctx) : null,
      hint: open ? lookAlike(l, snapshot?.vouchers ?? []) : '',
    };
  });

  return {
    statement: withCounts(entry),
    lines,
    ledgers: names,
    bankLedgers: banks,
    suspenseLedger: config.tallyWrite.suspenseLedger,
    tallyOnline: online,
    writeEnabled: config.tallyWrite.enabled,
  };
}

// ------------------------------------------------------------------- choices

const cleanText = (v, max) => String(v ?? '').trim().slice(0, max);

/** Saves what a person chose on the review screen: the bank ledger, and per line its ledger, invoices and whether to skip it. */
export async function saveChoices(entry, body = {}) {
  if (entry.kind !== 'bank-statements') throw new InvalidInput('That entry is not a bank statement');
  if (entry.status === 'posted') throw new InvalidInput('This statement has been posted; its lines can no longer be changed');

  const details = { ...entry.details };
  if (body.bank !== undefined) details.bank = cleanText(body.bank, 120);
  if (body.suspense !== undefined) details.suspense = Boolean(body.suspense);
  await updateEntry(entry.id, { details });

  const mine = new Map(linesOf(entry.id).map((l) => [l.id, l]));
  for (const change of Array.isArray(body.lines) ? body.lines.slice(0, 6000) : []) {
    const line = mine.get(change?.id);
    if (!line || line.status === 'posted') continue;
    const next = {};
    if (change.ledger !== undefined) {
      next.ledger = cleanText(change.ledger, 120);
      if (next.ledger !== line.ledger) {
        next.tallyError = '';
        if (line.status === 'error') next.status = 'new';
      }
    }
    if (change.invoices !== undefined) next.invoices = (Array.isArray(change.invoices) ? change.invoices : []).filter((r) => typeof r === 'string').slice(0, 20).map((r) => cleanText(r, 60));
    if (change.skip === true && line.status !== 'skipped') Object.assign(next, { status: 'skipped', skipReason: 'Skipped by you' });
    if (change.skip === false && line.status === 'skipped') Object.assign(next, { status: 'new', skipReason: '' });
    if (Object.keys(next).length) await updateLine(line.id, next);
  }
  return getEntry(entry.id);
}

/** Saves the choices, approves the statement and sends its lines to TallyPrime. Returns the statement and what happened. */
export async function postStatement(entry, body) {
  if (!config.tallyWrite.enabled) throw new InvalidInput('Sending to TallyPrime is switched off (TALLY_WRITE=off)');
  const saved = await saveChoices(entry, body);
  const bank = String(saved.details?.bank ?? '').trim();
  if (!bank) throw new InvalidInput('Choose the bank ledger this statement is of');

  const todo = linesOf(saved.id).filter((l) => l.status === 'new' || l.status === 'error');
  if (!todo.length) throw new InvalidInput('There is nothing left to post: every line is posted or skipped');
  if (saved.details?.suspense !== true) {
    const bare = todo.filter((l) => !l.ledger).length;
    if (bare) {
      throw new InvalidInput(`${bare} ${bare === 1 ? 'line has' : 'lines have'} no ledger yet. Choose one for each, skip them, or tick “Post lines without a ledger to ${config.tallyWrite.suspenseLedger}”.`);
    }
  }

  await updateEntry(saved.id, { status: 'approved', tallyError: '' });
  const after = await sendEntryNow(saved.id);
  return withCounts(after);
}
