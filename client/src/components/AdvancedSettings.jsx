import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronDown, CircleHelp, Loader2, X } from 'lucide-react';
import { formatAmount, getReminderSchedule } from '../lib.js';
import '../advanced.css';

const HELP = {
  term: 'How many days the customer has to pay after the invoice date.',
  manager: 'The person in your team who looks after this customer.',
  auto: 'Send payment reminders to this customer automatically.',
};

const MAX_DAYS = 12;

function Label({ children, required, help }) {
  return (
    <span className="adv-label">
      {required && <span className="req">*</span>}
      {children}
      {help && (
        <span className="adv-help" title={help} role="img" aria-label={help} tabIndex={0}>
          <CircleHelp size={17} />
        </span>
      )}
    </span>
  );
}

function Switch({ checked, onChange, label }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} className={`adv-switch${checked ? ' on' : ''}`} onClick={() => onChange(!checked)}>
      <span />
    </button>
  );
}

function Select({ value, onChange, disabled, label, children }) {
  return (
    <span className={`adv-select${disabled ? ' disabled' : ''}`}>
      <select value={value} onChange={onChange} disabled={disabled} aria-label={label}>
        {children}
      </select>
      <ChevronDown size={18} aria-hidden="true" />
    </span>
  );
}

/** The "Reminder days" box: type a number and press Enter (or comma / space); × removes one. */
function DayChips({ days, onChange, disabled, term }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const input = useRef(null);

  function commit(raw = text) {
    const value = raw.trim();
    if (!value) return;
    const n = Number(value);
    if (!/^\d+$/.test(value) || n < 1 || n > 365) return setError('Enter a whole number of days from 1 to 365.');
    if (days.includes(n)) return setError(`Day ${n} is already added.`);
    if (days.length >= MAX_DAYS) return setError(`You can add up to ${MAX_DAYS} days.`);
    onChange([...days, n].sort((a, b) => a - b));
    setText('');
    setError('');
  }

  function onKeyDown(e) {
    if (['Enter', ',', ' '].includes(e.key)) {
      e.preventDefault();
      commit();
    } else if (e.key === 'Backspace' && !text && days.length) {
      onChange(days.slice(0, -1));
    }
  }

  const late = term ? days.filter((d) => d > term) : [];
  return (
    <>
      <div className={`adv-chips${disabled ? ' disabled' : ''}`} onClick={() => input.current?.focus()}>
        {days.map((d) => (
          <span className="adv-chip" key={d}>
            {d}
            <button type="button" onClick={() => onChange(days.filter((x) => x !== d))} disabled={disabled} aria-label={`Remove day ${d}`}>
              <X size={13} strokeWidth={2.4} />
            </button>
          </span>
        ))}
        <input
          ref={input}
          value={text}
          inputMode="numeric"
          disabled={disabled}
          onChange={(e) => {
            setText(e.target.value.replace(/[^\d,\s]/g, ''));
            setError('');
          }}
          onKeyDown={onKeyDown}
          onBlur={() => commit()}
          placeholder={days.length ? '' : 'Type a day and press Enter'}
          aria-label="Add a reminder day"
        />
      </div>
      {error ? (
        <small className="adv-note err">{error}</small>
      ) : (
        <small className="adv-note">
          Days after the invoice date. {term ? `Days before day ${term} reach the customer before the payment is due.` : 'Set a payment term to see which reminders go out before the due date.'}
        </small>
      )}
      {late.length > 0 && (
        <small className="adv-note warn">
          {late.join(', ')} {late.length === 1 ? 'is' : 'are'} after the {term}-day payment term, so {late.length === 1 ? 'it' : 'they'} will go out after the due date.
        </small>
      )}
    </>
  );
}

const WEEKDAY = { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' };
const longDay = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-IN', WEEKDAY);
const shortDay = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
const inDays = (iso, today) => Math.round((new Date(`${iso}T00:00:00`) - new Date(`${today}T00:00:00`)) / 86_400_000);

/** "5 days before due (23 Oct)" / "on the due date" / "3 days after due (23 Oct)" */
function relationText(r, dueDate) {
  if (!r) return '';
  if (r.kind === 'on') return 'on the due date';
  return `${r.days} day${r.days === 1 ? '' : 's'} ${r.kind} due (${shortDay(dueDate)})`;
}

const SHOWN = 6;

/**
 * The dates reminders will go out on, from the settings being edited. Datewise: each open invoice
 * with its reminder dates, how each sits against the due date. Frequency: the next reminder.
 */
function ReminderSchedule({ party, draft }) {
  const [state, setState] = useState({ data: null, error: null });
  const [all, setAll] = useState(false);
  const days = draft.reminderDays.join(',');

  useEffect(() => {
    if (!draft.autoReminder) return undefined;
    let alive = true;
    const timer = setTimeout(() => {
      getReminderSchedule(party, { type: draft.reminderType, days: draft.reminderDays, every: draft.reminderEvery })
        .then((data) => alive && setState({ data, error: null }))
        .catch((error) => alive && setState({ data: null, error }));
    }, 250);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [party, draft.autoReminder, draft.reminderType, draft.reminderEvery, days]);

  if (!draft.autoReminder) return null;
  const { data, error } = state;
  if (error) return <small className="adv-note err">Could not work out the reminder dates: {error.message}</small>;
  if (!data) return <small className="adv-note">Working out the reminder dates…</small>;
  const hour = `${data.sendHour % 12 || 12}:00 ${data.sendHour < 12 ? 'am' : 'pm'}`;

  const notes = [];
  if (!data.canSend) notes.push('Automatic sending needs the WhatsApp API (demo or cloud mode). In WhatsApp Web mode these dates are shown but nothing goes out by itself.');
  if (!data.number) notes.push('No WhatsApp number is saved for this customer, so nothing can be sent. Add one in the contacts.');

  let body;
  if (data.type === 'datewise') {
    const list = all ? data.upcoming : data.upcoming.slice(0, SHOWN);
    body = data.upcoming.length ? (
      <>
        <ul className="sched-list">
          {list.map((u) => {
            const n = inDays(u.date, data.today);
            return (
              <li key={`${u.ref}-${u.date}`} className={u.state === 'today' ? 'today' : ''}>
                <span className="sched-date">
                  <b>{longDay(u.date)}</b>
                  <em>{u.state === 'today' ? `Today, after ${hour}` : `in ${n} day${n === 1 ? '' : 's'}`}</em>
                </span>
                <span className="sched-what">
                  {u.ref} · ₹{formatAmount(u.amount)}
                  <small className={u.relation?.kind === 'after' ? 'after' : 'before'}>
                    Day {u.day} after the invoice date{u.relation ? `, ${relationText(u.relation, u.dueDate)}` : ''}
                  </small>
                </span>
              </li>
            );
          })}
        </ul>
        {data.upcoming.length > SHOWN && (
          <button type="button" className="adv-more" onClick={() => setAll((a) => !a)}>
            {all ? 'Show fewer' : `Show all ${data.upcoming.length} reminders`}
          </button>
        )}
      </>
    ) : (
      <p className="sched-empty">
        {data.openInvoices
          ? `No upcoming reminders. Every reminder day has already passed for this customer's ${data.openInvoices} open invoice${data.openInvoices === 1 ? '' : 's'}.`
          : 'This customer has no open invoices, so there is nothing to remind about.'}
        {data.passed + data.sent > 0 && ` (${data.sent} sent, ${data.passed} passed)`}
      </p>
    );
  } else {
    const f = data.frequency;
    body = f.next ? (
      <p className="sched-empty">
        Next reminder: <b>{f.next === data.today ? `today, after ${hour}` : longDay(f.next)}</b> ({f.overdue} overdue invoice{f.overdue === 1 ? '' : 's'}
        {f.last ? `, last sent ${shortDay(f.last)}` : ', none sent yet'}). Then every {draft.reminderEvery} day{draft.reminderEvery === 1 ? '' : 's'} while something is overdue.
      </p>
    ) : (
      <p className="sched-empty">No overdue invoices, so no reminder is due.</p>
    );
  }

  return (
    <div className="sched" aria-live="polite">
      <div className="sched-head">{data.type === 'datewise' ? 'Upcoming reminders' : 'Reminder schedule'}</div>
      {body}
      {notes.map((n) => (
        <small className="adv-note warn" key={n}>
          {n}
        </small>
      ))}
    </div>
  );
}

/**
 * Advanced settings of a customer: payment term, account manager and automated reminder.
 * `value` is the current settings; `onSave(draft)` stores them (and throws with a message if it cannot).
 */
export default function AdvancedSettings({ party, profile, value, onBack, onClose, onSave }) {
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const set = (patch) => setDraft((d) => ({ ...d, ...patch }));

  async function save() {
    if (draft.autoReminder && draft.reminderType === 'datewise' && !draft.reminderDays.length) return setError('Add at least one reminder day.');
    setSaving(true);
    setError('');
    try {
      await onSave(draft);
    } catch (err) {
      setError(err.message);
      setSaving(false);
    }
  }

  return (
    <>
      <header className="adv-head">
        <button type="button" className="adv-back-btn" onClick={onBack} aria-label="Back to contacts">
          <ArrowLeft size={20} />
        </button>
        <div>
          <h2 id="contacts-title">Advanced settings</h2>
          <p>{party}</p>
        </div>
        <button type="button" className="modal-close" onClick={onClose} aria-label="Close">
          <X size={16} />
        </button>
      </header>

      <div className="adv-body">
        <button type="button" className="adv-crumb" onClick={onBack}>
          <ArrowLeft size={21} /> Advance Settings
        </button>

        <div className="adv-field">
          <Label help={HELP.term}>Payment Terms</Label>
          <Select value={draft.paymentTermDays ?? ''} label="Payment terms" onChange={(e) => set({ paymentTermDays: e.target.value ? Number(e.target.value) : null })}>
            <option value="">Not set</option>
            {profile.paymentTerms.map((d) => (
              <option key={d} value={d}>
                {d} Days
              </option>
            ))}
          </Select>
        </div>

        <div className="adv-field">
          <Label required help={HELP.manager}>
            Account Manager Name
          </Label>
          <Select value={draft.manager} label="Account manager name" onChange={(e) => set({ manager: e.target.value })}>
            {profile.managers.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </Select>
        </div>

        <hr className="adv-rule" />

        <div className="adv-row">
          <Label required help={HELP.auto}>
            Automated Reminder
          </Label>
          <Switch checked={draft.autoReminder} onChange={(on) => set({ autoReminder: on })} label="Automated reminder" />
        </div>

        <div className="adv-field">
          <span className="adv-label plain">Type of Reminder</span>
          <div className="adv-types" role="radiogroup" aria-label="Type of reminder">
            {[
              ['frequency', 'Frequency Reminder'],
              ['datewise', 'Datewise Reminder'],
            ].map(([id, text]) => (
              <label key={id} className={`adv-radio${draft.reminderType === id ? ' on' : ''}${draft.autoReminder ? '' : ' disabled'}`}>
                <input type="radio" name="reminder-type" checked={draft.reminderType === id} disabled={!draft.autoReminder} onChange={() => set({ reminderType: id })} />
                <span className="dot" aria-hidden="true" />
                {text}
              </label>
            ))}
          </div>
        </div>

        <div className="adv-field">
          {draft.reminderType === 'datewise' ? (
            <>
              <Label required>Reminder days</Label>
              <DayChips days={draft.reminderDays} onChange={(reminderDays) => set({ reminderDays })} disabled={!draft.autoReminder} term={draft.paymentTermDays} />
            </>
          ) : (
            <>
              <Label required>Remind every</Label>
              <Select value={draft.reminderEvery} label="Remind every" disabled={!draft.autoReminder} onChange={(e) => set({ reminderEvery: Number(e.target.value) })}>
                {profile.reminderIntervals.map((d) => (
                  <option key={d} value={d}>
                    {d} {d === 1 ? 'Day' : 'Days'}
                  </option>
                ))}
              </Select>
            </>
          )}
        </div>

        <ReminderSchedule party={party} draft={draft} />
      </div>

      {error && (
        <div className="adv-error" role="alert">
          {error}
        </div>
      )}
      <footer className="adv-foot">
        <button type="button" className="adv-btn" onClick={onBack} disabled={saving}>
          Back
        </button>
        <button type="button" className="adv-btn primary" onClick={save} disabled={saving}>
          {saving && <Loader2 size={15} className="spin" />} Save settings
        </button>
      </footer>
    </>
  );
}
