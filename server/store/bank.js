// The transactions of uploaded bank statements, and the payee -> ledger rules learned from posting them.
//
// Kept in memory like the rest of the store and written through to Postgres. The statement itself is an
// entry (kind "bank-statements", see db.js); its lines live here. Deleting the entry deletes its lines in
// the database (ON DELETE CASCADE); `dropLines` does the same for the copy in memory.

import { config } from '../config.js';
import { listEntries, updateEntry } from './db.js'; // db.js also makes sure the schema exists before the first query
import { query, transaction } from './pg.js';

/** One row of bank_lines as the app uses it. */
function lineFromRow(r) {
  return {
    id: r.id,
    statementId: r.statement_id,
    lineNo: r.line_no,
    date: r.txn_date,
    narration: r.narration,
    ref: r.ref,
    debit: r.debit,
    credit: r.credit,
    balance: r.balance,
    fingerprint: r.fingerprint,
    ledger: r.ledger,
    invoices: r.invoices ?? [],
    status: r.status,
    skipReason: r.skip_reason,
    number: r.number,
    tallyId: r.tally_id ?? null,
    tallyError: r.tally_error ?? '',
    tallyAt: r.tally_at ?? null,
    tallyTries: Number(r.tally_tries) || 0,
  };
}

const lines = (await query('SELECT * FROM bank_lines ORDER BY statement_id, line_no')).rows.map(lineFromRow);
const rules = new Map((await query('SELECT key, ledger, uses FROM bank_rules')).rows.map((r) => [r.key, { key: r.key, ledger: r.ledger, uses: r.uses }]));

const insertLine = (client, l) =>
  client.query(
    `INSERT INTO bank_lines (id, statement_id, line_no, txn_date, narration, ref, debit, credit, balance, fingerprint, ledger, invoices, status, skip_reason, number, tally_id, tally_error, tally_at, tally_tries)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14, $15, $16, $17, $18, $19)`,
    [
      l.id, l.statementId, l.lineNo, l.date, l.narration, l.ref, l.debit, l.credit, l.balance, l.fingerprint, l.ledger,
      JSON.stringify(l.invoices ?? []), l.status, l.skipReason, l.number, l.tallyId, l.tallyError, l.tallyAt, l.tallyTries,
    ],
  );

// ------------------------------------------------------------------- lines

/** The lines of one statement, in the order of the statement. */
export const linesOf = (statementId) => lines.filter((l) => l.statementId === statementId).sort((a, b) => a.lineNo - b.lineNo);

export const getLine = (id) => lines.find((l) => l.id === id) ?? null;

/** Every line of every statement except `statementId`, for spotting a statement that was uploaded twice. */
export const linesOfOthers = (statementId) => lines.filter((l) => l.statementId !== statementId);

/** How many lines of a statement are in each state. */
export function lineCounts(statementId) {
  const c = { total: 0, new: 0, skipped: 0, posted: 0, error: 0 };
  for (const l of lines) {
    if (l.statementId !== statementId) continue;
    c.total += 1;
    c[l.status] = (c[l.status] ?? 0) + 1;
  }
  return c;
}

/** Saves the lines of a new statement. `lines` carry everything except an id. */
export async function addLines(statementId, list) {
  const stamp = Date.now().toString(36);
  const made = list.map((l, i) => ({
    ledger: '',
    invoices: [],
    status: 'new',
    skipReason: '',
    number: '',
    tallyId: null,
    tallyError: '',
    tallyAt: null,
    tallyTries: 0,
    ...l,
    id: `bl-${stamp}-${Math.random().toString(36).slice(2, 6)}-${i}`,
    statementId,
    lineNo: i + 1,
  }));
  await transaction(async (client) => {
    for (const l of made) await insertLine(client, l);
  });
  lines.push(...made);
  return made;
}

/** Changes a line (the ledger chosen, skipped or not, and how sending it went). Returns null when it is gone. */
export async function updateLine(id, changes) {
  const line = getLine(id);
  if (!line) return null;
  const next = { ...line, ...changes };
  await query(
    `UPDATE bank_lines SET ledger = $2, invoices = $3::jsonb, status = $4, skip_reason = $5, number = $6, tally_id = $7, tally_error = $8, tally_at = $9, tally_tries = $10 WHERE id = $1`,
    [id, next.ledger, JSON.stringify(next.invoices ?? []), next.status, next.skipReason, next.number, next.tallyId ?? null, next.tallyError ?? '', next.tallyAt ?? null, next.tallyTries ?? 0],
  );
  Object.assign(line, next);
  return line;
}

/** The highest number used so far in a series such as DB-BR (0 when none). */
export function maxNumber(prefix) {
  let max = 0;
  for (const l of lines) {
    const n = l.number.startsWith(`${prefix}-`) ? Number(l.number.slice(prefix.length + 1)) : NaN;
    if (Number.isFinite(n) && n > max) max = n;
  }
  return max;
}

/** Forgets the lines of a statement that was deleted (the database rows go with the entry). */
export function dropLines(statementId) {
  for (let i = lines.length - 1; i >= 0; i -= 1) if (lines[i].statementId === statementId) lines.splice(i, 1);
}

// -------------------------------------------------------------- demo statements

const CUSTOMERS = ['Sharma Electricals', 'Gupta Traders', 'Patel Enterprises', 'Reddy Agro Industries', 'Mehta Textiles', 'Iyer & Sons', 'Kapoor Distributors', 'Singh Hardware Mart', 'Nair Spices Co', 'Banerjee Pharma Distributors'];
const SUPPLIERS = ['Bharat Packaging Co', 'Shree Ganesh Metals', 'Laxmi Polymers', 'Om Sai Transport', 'Krishna Chemicals'];

/** Believable transactions for one sample statement. The same inputs always give the same lines. */
function demoStatementLines(index, endDate) {
  const pick = (list, j) => list[(index * 3 + j * 7) % list.length];
  const digits = (j, n) => String(Math.abs(Math.imul(index * 97 + j * 31 + 7, 2654435761)) % 10 ** n).padStart(n, '0');
  const amount = (j, lo, span) => Math.round((lo + ((index * 41 + j * 67) % span)) / 10) * 10;
  const ifsc = ['HDFC0001234', 'ICIC0000123', 'SBIN0004567', 'UTIB0000890'];
  const templates = [
    (j) => ({ credit: amount(j, 40000, 210000), narration: `NEFT CR-${ifsc[j % 4]}-${pick(CUSTOMERS, j).toUpperCase()}-INV PAYMENT-N${digits(j, 9)}` }),
    (j) => ({ credit: amount(j, 9000, 60000), narration: `UPI/CR/${digits(j, 12)}/${pick(CUSTOMERS, j + 2).toUpperCase()}/okhdfcbank` }),
    (j) => ({ debit: amount(j, 25000, 150000), narration: `NEFT DR-${ifsc[(j + 1) % 4]}-${pick(SUPPLIERS, j).toUpperCase()}-VENDOR PAYMENT-N${digits(j, 9)}` }),
    (j) => ({ credit: amount(j, 60000, 190000), narration: `RTGS CR-${ifsc[(j + 2) % 4]}-${pick(CUSTOMERS, j + 4).toUpperCase().replace('&', 'AND')}-SETTLEMENT` }),
    (j) => ({ debit: amount(j, 4000, 30000), narration: `UPI/DR/${digits(j, 12)}/${pick(SUPPLIERS, j + 1).toUpperCase()}/FREIGHT/paytm` }),
    (j) => ({ credit: amount(j, 15000, 80000), narration: `IMPS-${digits(j, 10)}-${pick(CUSTOMERS, j + 6).toUpperCase()}-PART PAYMENT` }),
    () => ({ debit: 118, narration: 'SMS CHARGES QUARTERLY' }),
    (j) => ({ credit: 50000, narration: 'CASH DEPOSIT - SELF' }),
    (j) => ({ debit: amount(j, 5000, 12000), narration: `ATM CASH WDL ${digits(j, 6)}` }),
    (j) => ({ debit: amount(j, 600, 1800), narration: `UPI/DR/${digits(j, 12)}/RAJU TEA STALL/paytm/Snacks` }),
  ];
  const [y, m, d] = endDate.split('-').map(Number);
  let balance = 400000 + index * 12000;
  return templates.map((make, j) => {
    const t = make((j + index) % 10);
    const day = new Date(y, m - 1, d - (templates.length - j) * 2);
    const date = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
    const line = { date, narration: t.narration, ref: '', debit: t.debit ?? 0, credit: t.credit ?? 0 };
    balance += line.credit - line.debit;
    return { ...line, balance, fingerprint: `demo-${index}-${j}` };
  });
}

/**
 * Demo mode only, once per database: the sample statements of Banking To Tally get transactions, so they can be
 * reviewed and posted. Statements somebody uploaded themselves are never touched.
 */
async function seedDemoLines() {
  if (!config.demoData) return;
  const flag = await query("SELECT 1 FROM meta WHERE key = 'bank_lines_seeded'");
  if (flag.rows.length) return;
  const statements = listEntries('bank-statements').filter((e) => e.id.startsWith('en-demo-bank-statements-') && !lines.some((l) => l.statementId === e.id));
  const banks = ['Main Current Account', 'Collections Account'];
  for (const e of statements.sort((a, b) => a.id.localeCompare(b.id))) {
    const index = Number(e.id.split('-').pop());
    const made = await addLines(e.id, demoStatementLines(index, e.date));
    const first = made[0].date;
    const last = made[made.length - 1].date;
    const account = /(?:X{4,}|_)(\d{4})(?:_|\.|$)/.exec(e.party)?.[1] ?? '';
    await updateEntry(e.id, { details: { ...e.details, bank: e.details?.bank || banks[index % 2], account: e.details?.account || account, periodFrom: first, periodTo: last } });
  }
  await query("INSERT INTO meta (key, value) VALUES ('bank_lines_seeded', '1') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value");
  if (statements.length) console.log(`[db] Added transactions to ${statements.length} sample bank statements (demo data)`);
}

// ------------------------------------------------------------------- rules

export const listRules = () => [...rules.values()];

/** Remembers that lines like this one belong to `ledger`. */
export async function learnRule(key, ledger) {
  if (!key || !ledger) return;
  const known = rules.get(key);
  await query(
    `INSERT INTO bank_rules (key, ledger, uses) VALUES ($1, $2, 1)
     ON CONFLICT (key) DO UPDATE SET ledger = EXCLUDED.ledger, uses = bank_rules.uses + 1, updated_at = now()`,
    [key, ledger],
  );
  rules.set(key, { key, ledger, uses: (known?.uses ?? 0) + 1 });
}

// The sample statements are filled in last, once everything above is defined.
await seedDemoLines();
