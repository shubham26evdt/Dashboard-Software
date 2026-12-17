import { useEffect, useId, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { confirmDeleteEntry, createEntry, formatAmount, getEntryOptions, updateEntry } from '../lib.js';
import { buildPayload, ENTRY_KINDS, initialValues, missingFields } from '../entries/config.js';
import { Modal, ModalHeader } from './SendModals.jsx';
import '../modals.css';
import '../entries.css';

/** Which list of the options endpoint each `suggest` name reads from, as plain names. */
const SUGGESTIONS = {
  customers: (o) => (o.customers ?? []).map((c) => c.name),
  suppliers: (o) => o.suppliers ?? [],
  ledgers: (o) => [...new Set([...(o.ledgers ?? []), 'Cash'])],
  stockItems: (o) => (o.stockItems ?? []).map((s) => s.name),
  stockGroups: (o) => o.stockGroups ?? [],
};

/** The open invoices of the chosen customer, plus any already saved on the entry that are no longer open. */
function BillPicker({ bills, party, value, onChange, tried }) {
  const open = bills[party] ?? [];
  const known = new Set(open.map((b) => b.ref));
  const rows = [...open, ...value.filter((ref) => !known.has(ref)).map((ref) => ({ ref }))];
  const toggle = (ref) => onChange(value.includes(ref) ? value.filter((r) => r !== ref) : [...value, ref]);

  if (!party) return <p className="en-hint">Choose the customer to see the invoices it still owes.</p>;
  if (!rows.length) return <p className="en-hint">No open invoices for this customer. The receipt will be kept on account.</p>;
  return (
    <div className="en-bills" role="group" aria-label="Invoices this receipt settles" data-tried={tried}>
      {rows.map((b) => (
        <label key={b.ref} className={value.includes(b.ref) ? 'on' : ''}>
          <input type="checkbox" checked={value.includes(b.ref)} onChange={() => toggle(b.ref)} />
          <span>{b.ref}</span>
          {b.amount != null && <em>₹{formatAmount(b.amount)}</em>}
        </label>
      ))}
    </div>
  );
}

/** What to tell the person after a save: the toast text and its tone. */
function outcome(cfg, saved, verb) {
  if (cfg.keptHere || saved.status === 'review') return [`${cfg.label} ${verb}`, 'green'];
  if (saved.status === 'posted') return [`${cfg.label} ${verb} and sent to TallyPrime`, 'green'];
  if (saved.tallyError) return [`${cfg.label} ${verb}. TallyPrime could not be reached, so it will be sent when it is back.`, 'red'];
  return [`${cfg.label} ${verb}`, 'green'];
}

/**
 * The form behind the "Create ..." buttons (invoices and ledgers have screens of their own). With `entry` it edits that entry (and can delete it);
 * `preset` fills a new one, for example the name of an uploaded bill. Saving also sends the entry to
 * TallyPrime; if TallyPrime refuses it, the form stays open with the reason so it can be fixed.
 * `onClose` must stay the same function between renders, or the dialog would grab the keyboard focus
 * back on every keystroke. `onChanged` is called when the entry changed but the form stays open.
 */
export default function EntryForm({ kind, entry, preset, onClose, onSaved, onChanged }) {
  const cfg = ENTRY_KINDS[kind];
  const [current, setCurrent] = useState(entry ?? null); // the saved entry, once there is one
  const editing = Boolean(current);
  const uid = useId();
  const [options, setOptions] = useState(null);
  const [values, setValues] = useState(() => initialValues(cfg, entry, preset?.values));
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    getEntryOptions()
      .then((o) => alive && setOptions(o))
      .catch(() => alive && setOptions({}));
    return () => {
      alive = false;
    };
  }, []);

  const missing = missingFields(cfg, values);
  const set = (key) => (value) => setValues((v) => ({ ...v, [key]: value }));
  const review = Boolean(cfg.reviewTitle) && editing && current.status === 'review';
  const title = review ? cfg.reviewTitle : `${editing ? 'Edit' : 'Create'} ${cfg.label}`;

  let note = 'Saving sends this to TallyPrime.';
  if (cfg.keptHere) note = 'Kept in the dashboard. Nothing is read out of the file, so there is nothing to send to TallyPrime.';
  else if (options?.tallyWrite === false) note = 'Saved in the dashboard only: sending to TallyPrime is switched off.';
  else if (kind === 'purchase-bills' && (!current || current.status === 'review')) note = 'Bills wait here until they are approved. Approving sends the bill to TallyPrime as a purchase voucher.';
  else if (current?.tallyId) note = 'This is in TallyPrime. Saving changes updates it there as well.';

  async function save(extra = {}) {
    setTried(true);
    setError('');
    if (missing.length) return;
    setSaving(true);
    try {
      const channel = editing ? undefined : preset?.channel;
      const payload = { ...buildPayload(cfg, values, options ?? {}, channel), ...extra };
      const saved = editing ? await updateEntry(current.id, payload) : await createEntry(kind, payload);
      if (saved.status === 'error') {
        // Saved, but TallyPrime refused it: stay here so the reason can be read and fixed.
        setCurrent(saved);
        setSaving(false);
        onChanged?.();
        return;
      }
      const [message, tone] = outcome(cfg, saved, extra.status === 'approved' ? 'approved' : editing ? 'updated' : 'saved');
      onSaved(message, tone);
    } catch (err) {
      setError(err.message);
      setSaving(false);
    }
  }

  async function remove() {
    setSaving(true);
    try {
      if (await confirmDeleteEntry(current, cfg.label.toLowerCase())) onSaved(`${cfg.label} deleted`);
      else setSaving(false);
    } catch (err) {
      setError(err.message);
      setSaving(false);
    }
  }

  return (
    <Modal onClose={onClose} labelledBy={`${uid}-title`} className="entry-modal">
      <ModalHeader id={`${uid}-title`} title={title} subtitle={preset?.note} onClose={onClose} />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
        noValidate
      >
        <div className="en-form">
          {cfg.fields
            .filter((f) => !f.hidden)
            .map((f) => {
              const id = `${uid}-${f.key}`;
              const bad = tried && missing.includes(f.key);
              const list = f.suggest ? SUGGESTIONS[f.suggest]?.(options ?? {}) ?? [] : null;
              return (
                <div key={f.key} className={`en-field${f.half ? '' : ' full'}${bad ? ' bad' : ''}`}>
                  <label htmlFor={id}>
                    {f.label} {f.required && <b className="req">*</b>}
                  </label>
                  {f.type === 'textarea' ? (
                    <textarea id={id} rows={3} maxLength={500} value={values[f.key]} onChange={(e) => set(f.key)(e.target.value)} />
                  ) : f.type === 'select' ? (
                    <select id={id} value={values[f.key]} onChange={(e) => set(f.key)(e.target.value)}>
                      {f.options.map((o) => (
                        <option key={o} value={o}>
                          {o}
                        </option>
                      ))}
                    </select>
                  ) : f.type === 'bills' ? (
                    <BillPicker bills={options?.bills ?? {}} party={values.party.trim()} value={values[f.key]} onChange={set(f.key)} tried={tried} />
                  ) : (
                    <>
                      <input
                        id={id}
                        type={f.type === 'date' ? 'date' : 'text'}
                        inputMode={f.type === 'amount' || f.type === 'number' ? 'decimal' : undefined}
                        value={values[f.key]}
                        placeholder={f.placeholder}
                        list={list ? `${id}-list` : undefined}
                        autoComplete="off"
                        maxLength={f.type === 'date' ? undefined : 120}
                        aria-invalid={bad ? 'true' : undefined}
                        onChange={(e) => set(f.key)(f.type === 'amount' || f.type === 'number' ? e.target.value.replace(/[^\d.]/g, '').slice(0, 14) : e.target.value)}
                      />
                      {list && (
                        <datalist id={`${id}-list`}>
                          {list.slice(0, 300).map((name) => (
                            <option key={name} value={name} />
                          ))}
                        </datalist>
                      )}
                    </>
                  )}
                  {bad && <span className="en-err">Required</span>}
                </div>
              );
            })}
        </div>

        {current?.status === 'error' && (
          <p className="en-tally refused" role="alert">
            <b>TallyPrime did not accept this.</b> {current.tallyError} Fix it here and save again.
          </p>
        )}
        {current && current.status !== 'error' && current.status !== 'posted' && current.tallyError && (
          <p className="en-tally waiting">
            <b>Not in TallyPrime yet.</b> {current.tallyError}
          </p>
        )}
        <p className="en-note">{note}</p>
        {error && <p className="en-error">{error}</p>}

        <footer className="modal-foot tight en-foot">
          {editing ? (
            <button type="button" className="btn-danger" onClick={remove} disabled={saving}>
              Delete
            </button>
          ) : (
            <span />
          )}
          <div className="foot-actions">
            <button type="button" className="btn-cancel" onClick={onClose}>
              Cancel
            </button>
            {review && (
              <button type="button" className="btn-cancel" onClick={() => save({ status: 'approved' })} disabled={saving}>
                Approve
              </button>
            )}
            <button type="submit" className="btn-primary" disabled={saving}>
              {saving && <Loader2 size={14} className="spin" />} {editing ? 'Save changes' : `Save ${cfg.label.toLowerCase()}`}
            </button>
          </div>
        </footer>
      </form>
    </Modal>
  );
}
