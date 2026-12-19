// The dashboard -> TallyPrime half of the sync.
//
// Every entry made on the Create Entries screens is sent to TallyPrime when it is saved. What happened is
// kept on the entry itself:
//
//   posted      TallyPrime has it (tallyId says how to find it there again).
//   error       TallyPrime answered and refused (tallyError has its reason). Fix the entry and save it again.
//   not_synced  Saved here, not in TallyPrime yet: it was never sent, or TallyPrime could not be reached.
//   (A customer's saved contacts and payment term are sent to their ledger the same way, with a state of their own.)
//   approved    The same for a purchase bill, which waits for a person to approve it first.
//
// An entry that could not be sent only because TallyPrime was unreachable is tried again after every
// successful sync. One that was never tried (for example a sample entry) waits until someone sends it.

import { EventEmitter } from 'node:events';
import { config } from '../config.js';
import { createHash } from 'node:crypto';
import { customerForTally, customersToSend, deleteEntry, getEntry, lastNumber, listEntries, reserveNumber, setCustomerTally, updateEntry } from '../store/db.js';
import { VOUCHER_KINDS, forgetLedgerNames, isPostable, isRejection, removeEntry, sendCustomerDetails, sendEntry } from '../tally/post.js';
import { getSnapshot, syncEvents, syncNow } from './sync.js';

export const outboxEvents = new EventEmitter();
const changed = () => outboxEvents.emit('changed');

/** Purchase bills wait for a person's approval before they go to TallyPrime; every other kind goes when it is saved. */
const NEEDS_APPROVAL = ['purchase-bills'];
const waitingStatus = (kind) => (NEEDS_APPROVAL.includes(kind) ? 'approved' : 'not_synced');

const canSend = (e) => isPostable(e.kind) && !(NEEDS_APPROVAL.includes(e.kind) && e.status === 'review');
/** Not in TallyPrime (yet): never sent, could not be reached, or refused. */
const isUnsent = (e) => canSend(e) && ['not_synced', 'approved', 'error'].includes(e.status);
/** Could not be reached on an earlier try: worth trying again by itself. */
const retryable = (e) => canSend(e) && ['not_synced', 'approved'].includes(e.status) && e.tallyTries > 0 && e.tallyTries < 6;

export function outboxStatus() {
  if (!config.tallyWrite.enabled) return { enabled: false, waiting: 0, failed: 0 };
  const entries = listEntries();
  const customers = customersToSend();
  return {
    enabled: true,
    waiting: entries.filter((e) => isUnsent(e) && e.status !== 'error').length + customers.filter((c) => c.state === 'pending').length,
    failed: entries.filter((e) => isUnsent(e) && e.status === 'error').length + customers.filter((c) => c.state === 'error').length,
  };
}

// ------------------------------------------------- customer contacts and terms

const unique = (list) => [...new Set(list.filter(Boolean))];

/** The ledger fields for a customer, from what was saved: the primary contact first. Empty fields are left out. */
export function customerPayload(party) {
  const { contacts, paymentTermDays } = customerForTally(party);
  const ordered = [...contacts].sort((a, b) => Number(b.primary) - Number(a.primary));
  const emails = unique(ordered.map((c) => c.email));
  const numbers = unique(ordered.flatMap((c) => [c.phone, c.whatsapp]));
  const payload = { email: emails[0], emailCc: emails.slice(1).join(', '), mobile: numbers[0], phone: numbers[1], creditDays: paymentTermDays };
  return Object.fromEntries(Object.entries(payload).filter(([, v]) => v));
}

const fingerprintOf = (payload) => createHash('sha1').update(JSON.stringify(payload)).digest('hex').slice(0, 16);

/**
 * Writes a customer's saved contacts and payment term to their ledger in TallyPrime. Returns
 * { state: 'sent' | 'unchanged' | 'none' | 'pending' | 'error' | 'off', error }.
 */
async function attemptCustomer(party) {
  if (!config.tallyWrite.enabled) return { state: 'off', error: '' };
  const payload = customerPayload(party);
  if (!Object.keys(payload).length) {
    await setCustomerTally(party, { state: 'none' });
    return { state: 'none', error: '' };
  }
  const hash = fingerprintOf(payload);
  const before = customerForTally(party);
  if (before.tallyHash === hash && before.tallyState !== 'error') {
    await setCustomerTally(party, { state: 'sent' });
    return { state: 'unchanged', error: '' };
  }
  try {
    await sendCustomerDetails(party, payload);
    await setCustomerTally(party, { state: 'sent', hash });
    console.log(`[tally] Updated the ledger of ${party} with its contact details`);
    refreshSoon();
    changed();
    return { state: 'sent', error: '' };
  } catch (err) {
    const refused = isRejection(err);
    await setCustomerTally(party, { state: refused ? 'error' : 'pending', error: err.message });
    console.warn(`[tally] Could not update the ledger of ${party}: ${err.message}`);
    changed();
    return { state: refused ? 'error' : 'pending', error: err.message };
  }
}

/** Sends one customer's saved contacts and payment term now. */
export const sendCustomerNow = (party) => serial(() => attemptCustomer(party));

// -------------------------------------------------------------------- sending

// One send at a time: ledgers must be in TallyPrime before the vouchers that use them, and two sends of the
// same entry must never overlap.
let chain = Promise.resolve();
const serial = (fn) => {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
};

const openBills = (party) =>
  (getSnapshot()?.receivables ?? [])
    .filter((b) => b.party === party)
    .sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''))
    .map((b) => ({ ref: b.ref, amount: b.amount }));

/** The next number for a voucher kind, such as DB-INV-0007. Numbers are never used twice. */
async function nextNumber(entry) {
  const { prefix } = VOUCHER_KINDS[entry.kind];
  const used = listEntries(entry.kind)
    .map((e) => (e.number?.startsWith(`${prefix}-`) ? Number(e.number.slice(prefix.length + 1)) : NaN))
    .filter(Number.isFinite);
  return `${prefix}-${String(await reserveNumber(prefix, Math.max(0, ...used))).padStart(4, '0')}`;
}

/** The number the next new entry of this kind is expected to get (shown on the form; not reserved). */
export async function previewNumber(kind) {
  const { prefix } = VOUCHER_KINDS[kind];
  const used = listEntries(kind)
    .map((e) => (e.number?.startsWith(`${prefix}-`) ? Number(e.number.slice(prefix.length + 1)) : NaN))
    .filter(Number.isFinite);
  return `${prefix}-${String(Math.max(await lastNumber(prefix), 0, ...used) + 1).padStart(4, '0')}`;
}

/** True for a number the dashboard handed out itself (as opposed to one a person typed). */
const isOurNumber = (entry) => entry.kind in VOUCHER_KINDS && new RegExp(`^${VOUCHER_KINDS[entry.kind].prefix}-\\d+$`).test(entry.number ?? '');

let refreshTimer = null;
/** Reads TallyPrime again soon, so what was just written shows up in the dashboard's own figures. */
function refreshSoon() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => syncNow().catch(() => {}), 300);
}

/** Sends one entry (creates it in TallyPrime, or alters it there when it was sent before) and records the outcome. */
async function attempt(id) {
  const entry = getEntry(id);
  if (!entry || !config.tallyWrite.enabled || !canSend(entry)) return entry;

  const tries = (entry.tallyTries || 0) + 1;
  // A first send that never got an answer may have got through: look before creating it again. Decided before
  // this attempt is written down, because updateEntry changes `entry` itself: asked afterwards, every first
  // send looked like a retry and could take over a record TallyPrime already had.
  const adopt = !entry.tallyId && (entry.tallyTries || 0) > 0 && entry.status !== 'error';
  // The attempt is written down before anything is sent: if the server stops half-way, the next try knows the
  // entry may already be in TallyPrime and looks for it instead of creating it twice.
  await updateEntry(id, { tallyTries: tries });

  const changes = {};
  try {
    let number = entry.number;
    if (entry.kind in VOUCHER_KINDS) {
      if (!number) number = changes.number = await nextNumber(entry);
      else if (!entry.tallyId && listEntries(entry.kind).some((e) => e.id !== entry.id && e.number === number)) {
        throw Object.assign(new Error(`Another ${entry.kind.replace('-', ' ')} already uses the number ${number}. Use a different number.`), { rejection: true });
      }
    }
    let tallyId;
    for (let round = 0; ; round += 1) {
      try {
        const sent = await sendEntry({ ...entry, number }, { openBills, adopt: adopt && round === 0 });
        ({ tallyId } = sent);
        // TallyPrime may have numbered the voucher itself: the entry shows the same number as the books.
        if (sent.number && sent.number !== number) number = changes.number = sent.number;
        break;
      } catch (err) {
        // TallyPrime already has a voucher with a number the dashboard handed out (for example one it
        // cancelled earlier): take the next number instead of failing.
        const taken = /already exists/i.test(err.message) && isOurNumber({ ...entry, number }) && !entry.tallyId;
        if (!taken || round >= 5) throw err;
        number = changes.number = await nextNumber(entry);
      }
    }
    Object.assign(changes, { status: 'posted', tallyId, tallyError: '', tallyAt: new Date().toISOString(), tallyTries: tries });
    console.log(`[tally] Sent ${entry.kind} ${number || entry.party} to TallyPrime`);
    refreshSoon();
  } catch (err) {
    const refused = err.rejection || isRejection(err);
    Object.assign(changes, {
      // Refused: the entry has to be fixed. Unreachable: it keeps waiting and is tried again after the next sync.
      status: refused ? 'error' : waitingStatus(entry.kind),
      tallyError: err.message,
      tallyTries: tries,
    });
    console.warn(`[tally] Could not send ${entry.kind} ${entry.number || entry.party}: ${err.message}`);
  }
  const saved = await updateEntry(id, changes);
  if (entry.kind === 'ledger') forgetLedgerNames();
  changed();
  return saved;
}

/** Sends (or re-sends) one entry now. */
export const sendEntryNow = (id) => serial(() => attempt(id));

/**
 * Sends every entry that is not in TallyPrime yet (optionally of one kind). Masters go first, so the
 * ledgers and items exist before the vouchers that use them.
 */
export function sendPending({ kind } = {}) {
  return serial(async () => {
    const order = (e) => (e.kind === 'ledger' ? 0 : e.kind === 'stock-item' ? 1 : 2);
    const todo = listEntries(kind)
      .filter(isUnsent)
      .sort((a, b) => order(a) - order(b) || a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt));
    // Customers whose contacts or payment term are waiting go with the entries (they are ledger details, so after the ledgers).
    const customers = kind ? [] : customersToSend();
    const result = { tried: todo.length + customers.length, sent: 0, failed: 0, waiting: 0, firstError: '' };
    for (const e of todo) {
      const after = await attempt(e.id);
      if (after?.status === 'posted') result.sent += 1;
      else if (after?.status === 'error') result.failed += 1;
      else result.waiting += 1;
      if (after?.tallyError && !result.firstError && after.status !== 'posted') result.firstError = after.tallyError;
    }
    for (const c of customers) {
      const after = await attemptCustomer(c.party);
      if (after.state === 'sent' || after.state === 'unchanged' || after.state === 'none') result.sent += 1;
      else if (after.state === 'error') result.failed += 1;
      else result.waiting += 1;
      if (after.error && !result.firstError) result.firstError = after.error;
    }
    return result;
  });
}

/** Deleting an entry that is in TallyPrime deletes it there too; `force` removes only the dashboard's copy. */
export function removeEntryEverywhere(id, { force = false } = {}) {
  return serial(async () => {
    const entry = getEntry(id);
    if (!entry) return { found: false };
    if (entry.tallyId && config.tallyWrite.enabled && !force) {
      try {
        await removeEntry(entry);
        console.log(`[tally] Removed ${entry.kind} ${entry.number || entry.party} from TallyPrime`);
        refreshSoon();
      } catch (err) {
        return { found: true, removed: false, error: err.message };
      }
    }
    await deleteEntry(id);
    if (entry.kind === 'ledger') forgetLedgerNames();
    changed();
    return { found: true, removed: true };
  });
}

// ---------------------------------------------------------- retry after a sync

let retrying = false;
syncEvents.on('synced', () => {
  if (retrying || !config.tallyWrite.enabled) return;
  const waiting = listEntries().filter(retryable);
  const customers = customersToSend().filter((c) => c.state === 'pending'); // a refused one waits for a fix, not a retry
  if (!waiting.length && !customers.length) return;
  retrying = true;
  serial(async () => {
    for (const e of waiting) {
      const fresh = getEntry(e.id); // it may have been sent, or changed, while this waited in line
      if (fresh && retryable(fresh)) await attempt(fresh.id);
    }
    for (const c of customers) await attemptCustomer(c.party);
  }).finally(() => {
    retrying = false;
  });
});
