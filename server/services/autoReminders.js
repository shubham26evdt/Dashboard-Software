// Automatic payment reminders, from each customer's Advanced settings.
//
//   Datewise   a reminder goes out on each "reminder day" counted from the invoice date. With a
//              30-day payment term and days 1, 20 and 25 the customer is reminded on days 1, 20
//              and 25, all before the invoice is due. One message per customer per day lists every
//              invoice that has a reminder that day.
//   Frequency  every N days while the customer has an overdue invoice.
//
// A customer is only reminded when auto-reminders were turned on for them (or for everybody with
// "Set Auto-reminders for all"). The made-up default shown for a customer nobody configured does not
// count. Reminders are sent on the WhatsApp API (the real one, or the demo simulator). WhatsApp Web
// needs a person to press send, so in that mode nothing can go out automatically.
//
// Each reminder goes out once: it is logged (source "auto") and the log is what stops a repeat.
// A day that was missed (server off) is not sent later, as a "before it is due" reminder sent after
// the due date would say the wrong thing.

import { config } from '../config.js';
import { autoReminderSettings, listReminders, logReminders } from '../store/db.js';
import { getSnapshot } from './sync.js';
import { applyEarlyStatuses, sendText, whatsappInfo } from './whatsapp.js';

// ------------------------------------------------------------------- dates
// Plain calendar dates ("2026-12-11") in the server's time zone; no time of day.

const pad = (n) => String(n).padStart(2, '0');
export const dayKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
};
export function addDays(iso, n) {
  const d = parse(iso);
  d.setDate(d.getDate() + n);
  return dayKey(d);
}
export const daysBetween = (from, to) => Math.round((parse(to) - parse(from)) / 86_400_000);

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dMonY = (iso) => `${iso.slice(8, 10)}-${MON[Number(iso.slice(5, 7)) - 1]}-${iso.slice(0, 4)}`;
const money = (n) => Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const isDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

// ---------------------------------------------------------------- the plan

/** Open invoices by customer, from the latest Tally sync. */
function billsByParty(snapshot) {
  const map = new Map();
  for (const bill of snapshot.receivables) {
    if (!isDay(bill.date)) continue;
    map.set(bill.party, [...(map.get(bill.party) ?? []), bill]);
  }
  return map;
}

/** Reminders already sent automatically: which invoices on which days, and the last day per customer. */
function sentLog() {
  const keys = new Set(); // "party|invoice|date"
  const last = new Map(); // party -> latest day
  for (const r of listReminders()) {
    if (r.source !== 'auto') continue;
    const day = dayKey(new Date(r.sentAt));
    for (const ref of String(r.billRef || '').split(', ').filter(Boolean)) keys.add(`${r.party}|${ref}|${day}`);
    if (!last.has(r.party) || last.get(r.party) < day) last.set(r.party, day);
  }
  return { keys, last };
}

/** How a reminder date sits against the invoice's due date. */
function relation(date, dueDate) {
  if (!isDay(dueDate)) return null;
  const diff = daysBetween(date, dueDate);
  return diff > 0 ? { kind: 'before', days: diff } : diff === 0 ? { kind: 'on', days: 0 } : { kind: 'after', days: -diff };
}

/** Datewise: every reminder date for each open invoice, with where it stands today. */
function datewiseDates(bills, days, today, party, sent) {
  const out = [];
  for (const bill of bills) {
    for (const day of days) {
      const date = addDays(bill.date, day);
      const done = sent.keys.has(`${party}|${bill.ref}|${date}`);
      const state = done ? 'sent' : date < today ? 'passed' : date === today ? 'today' : 'upcoming';
      out.push({ date, day, state, ref: bill.ref, amount: bill.amount, invoiceDate: bill.date, dueDate: bill.dueDate ?? null, relation: relation(date, bill.dueDate) });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.ref.localeCompare(b.ref));
}

/** Frequency: the next day a reminder is due (today if one is due now), or null when nothing is overdue. */
function frequencyNext(bills, every, today, party, sent) {
  const overdue = bills.filter((b) => b.overdueDays > 0);
  if (!overdue.length) return { overdue: 0, last: sent.last.get(party) ?? null, next: null };
  const last = sent.last.get(party) ?? null;
  const next = last ? (addDays(last, every) < today ? today : addDays(last, every)) : today;
  return { overdue: overdue.length, last, next };
}

/**
 * What the Advanced settings screen shows: the reminder dates for `party` with the settings being
 * edited (not yet saved), and whether they could be sent.
 */
export function previewSchedule(party, { type, days = [], every = 3 }, today = dayKey()) {
  const snapshot = getSnapshot();
  const bills = snapshot ? billsByParty(snapshot).get(party) ?? [] : [];
  const sent = sentLog();
  const info = whatsappInfo();
  const settings = autoReminderSettings(party);
  const result = {
    today,
    type,
    mode: info.mode,
    canSend: info.tracked,
    sendHour: config.autoReminders.hour,
    number: recipientOf(settings.contacts),
    openInvoices: bills.length,
    synced: Boolean(snapshot),
  };
  if (type === 'datewise') {
    const dates = datewiseDates(bills, days, today, party, sent);
    return {
      ...result,
      upcoming: dates.filter((d) => d.state === 'today' || d.state === 'upcoming').slice(0, 60),
      sent: dates.filter((d) => d.state === 'sent').length,
      passed: dates.filter((d) => d.state === 'passed').length,
    };
  }
  return { ...result, frequency: frequencyNext(bills, every, today, party, sent) };
}

/** The customer's WhatsApp number to use (the primary contact first), formatted "+91 98765 43210". */
function recipientOf(contacts = []) {
  const contact = [...contacts].sort((a, b) => Number(b.primary) - Number(a.primary)).find((c) => /^\d{10}$/.test(c.whatsapp ?? ''));
  return contact ? `+91 ${contact.whatsapp.slice(0, 5)} ${contact.whatsapp.slice(5)}` : null;
}

// ---------------------------------------------------------------- messages

function datewiseText(company, rows, today) {
  const lines = rows.map((r) => {
    const diff = r.dueDate ? daysBetween(today, r.dueDate) : null;
    const due =
      diff === null ? '' : diff > 0 ? `, due ${dMonY(r.dueDate)} (in ${plural(diff, 'day')})` : diff === 0 ? ', due today' : `, was due ${dMonY(r.dueDate)} (${plural(-diff, 'day')} overdue)`;
    return `${r.ref} - Rs. ${money(r.amount)}${due}`;
  });
  const beforeDue = rows.some((r) => r.dueDate && daysBetween(today, r.dueDate) >= 0);
  return [
    'Hi',
    `This is a gentle reminder about ${rows.length === 1 ? 'this invoice' : 'these invoices'} with ${company}:`,
    ...lines,
    beforeDue ? 'Please arrange the payment on or before the due date.' : 'Please arrange the payment at the earliest.',
    'Accounts Department',
    company,
  ].join('\n');
}

const frequencyText = (company, amount) =>
  ['Hi', `This is a gentle reminder that Rs. ${money(amount)} is overdue on your account with ${company}.`, 'Please arrange the payment at the earliest.', 'Accounts Department', company].join('\n');

// --------------------------------------------------------------------- run

let running = false;

/**
 * Sends the reminders that are due today. `dryRun` only reports them (and may be given another
 * `today`, to see what a day would send). Every item says what happened to it.
 */
export async function runAutoReminders({ dryRun = false, today = dayKey() } = {}) {
  const summary = { date: today, dryRun, mode: whatsappInfo().mode, items: [], sent: 0, failed: 0, skipped: 0 };
  const snapshot = getSnapshot();
  if (!snapshot) return { ...summary, note: 'Waiting for the first sync with TallyPrime' };
  if (running) return { ...summary, note: 'A run is already in progress' };
  running = true;
  try {
    const sent = sentLog();
    const tracked = whatsappInfo().tracked;

    for (const [party, bills] of billsByParty(snapshot)) {
      const s = autoReminderSettings(party);
      if (!s.enabled) continue;

      let item = null;
      if (s.reminderType === 'datewise') {
        const rows = datewiseDates(bills, s.reminderDays, today, party, sent).filter((d) => d.date === today && d.state === 'today');
        if (rows.length) {
          item = { party, kind: 'datewise', billRef: rows.map((r) => r.ref).join(', '), amount: rows.reduce((n, r) => n + r.amount, 0), text: datewiseText(snapshot.company, rows, today), days: rows.map((r) => r.day) };
        }
      } else {
        const f = frequencyNext(bills, s.reminderEvery, today, party, sent);
        if (f.next === today) {
          const amount = bills.filter((b) => b.overdueDays > 0).reduce((n, b) => n + b.amount, 0);
          item = { party, kind: 'frequency', billRef: '', amount, text: frequencyText(snapshot.company, amount) };
        }
      }
      if (!item) continue;

      item.to = recipientOf(s.contacts);
      if (!tracked) Object.assign(item, { status: 'skipped', reason: 'The WhatsApp API is not set up, and WhatsApp Web cannot send by itself' });
      else if (!item.to) Object.assign(item, { status: 'skipped', reason: 'No WhatsApp number saved for this customer' });
      else if (dryRun) item.status = 'would send';
      summary.items.push(item);
    }

    for (const item of summary.items) {
      if (item.status) {
        if (item.status === 'skipped') summary.skipped++;
        continue;
      }
      const entry = { party: item.party, billRef: item.billRef, amount: item.amount, channel: 'WhatsApp', kind: 'reminder', to: [item.to], message: item.text, source: 'auto' };
      try {
        const waId = await sendText({ to: item.to, body: item.text });
        const [logged] = await logReminders([{ ...entry, waId }]);
        for (const e of await applyEarlyStatuses(waId)) summary.changed = [...(summary.changed ?? []), e];
        Object.assign(item, { status: 'sent', id: logged.id });
        summary.sent++;
      } catch (err) {
        // Logged as a failed message too, so the same reminder is not retried every few minutes.
        const [logged] = await logReminders([{ ...entry, deliveryStatus: 'failed', deliveryError: String(err.message).slice(0, 300) }]);
        Object.assign(item, { status: 'failed', id: logged.id, reason: err.message });
        summary.failed++;
      }
    }
    return summary;
  } finally {
    running = false;
  }
}

// ---------------------------------------------------------------- scheduler

let timer = null;
let first = null;
let warnedOn = null;

/** Checks every few minutes; sends the day's reminders once it is past the send hour. */
export function startAutoReminders({ onSent } = {}) {
  const { enabled, hour, intervalMs } = config.autoReminders;
  if (!enabled) return console.log('[auto] Automatic reminders are switched off (AUTO_REMINDERS=off)');
  const tick = async () => {
    try {
      if (new Date().getHours() < hour) return;
      const result = await runAutoReminders();
      if (result.sent || result.failed) {
        console.log(`[auto] ${result.sent} reminder(s) sent, ${result.failed} failed`);
        onSent?.(result);
      }
      if (result.skipped && warnedOn !== result.date) {
        warnedOn = result.date;
        console.warn(`[auto] ${result.skipped} reminder(s) are due today but cannot be sent: ${result.items.find((i) => i.status === 'skipped')?.reason}`);
      }
    } catch (err) {
      console.warn(`[auto] Could not run automatic reminders: ${err.message}`);
    }
  };
  first = setTimeout(tick, 30_000);
  timer = setInterval(tick, intervalMs);
  console.log(`[auto] Automatic reminders go out after ${String(hour).padStart(2, '0')}:00 (checked every ${Math.round(intervalMs / 60_000)} min)`);
}

export function stopAutoReminders() {
  clearTimeout(first);
  clearInterval(timer);
}
