// Create Entries > Receipts: the receipt form on the left, the customer's unpaid invoices on the right.
//
// "Send as Regular Entry" off makes TallyPrime keep the receipt as an optional voucher: it is in the books
// but changes no balance until someone there makes it regular.
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { CalendarDays, ChevronDown, ChevronUp, Loader2 } from 'lucide-react';
import { createEntry, formatAmount, formatTallyDay, getEntryOptions, updateEntry } from '../lib.js';
import { isoToday } from '../entries/config.js';
import '../receipt.css';

const MODES = ['Cash', 'Cheque', 'Bank Transfer'];
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const decimal = (v) => v.replace(/[^\d.]/g, '').slice(0, 14);

/** A dropdown that opens under its field. With `search`, typing filters the list. */
function Combo({ id, value, options, onChange, search = false, clearable = false, invalid, placeholder }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState(null); // what is being typed; null shows the chosen value
  const [active, setActive] = useState(0);
  const shown = (query ? options.filter((o) => o.toLowerCase().includes(query.toLowerCase())) : options).slice(0, 200);

  const close = () => {
    setOpen(false);
    setQuery(null);
  };
  const pick = (option) => {
    onChange(option);
    close();
  };
  const show = () => {
    setActive(Math.max(0, shown.indexOf(value)));
    setOpen(true);
  };

  function onKeyDown(e) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) return show();
      setActive((i) => Math.min(shown.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1))));
    } else if (e.key === 'Enter' && open) {
      e.preventDefault(); // choose, do not submit the form
      if (shown[active] !== undefined) pick(shown[active]);
    } else if (e.key === 'Escape' && open) {
      e.stopPropagation();
      close();
    }
  }

  return (
    <div className={`rc-combo${open ? ' open' : ''}${invalid ? ' bad' : ''}`}>
      <input
        id={id}
        role="combobox"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-invalid={invalid ? 'true' : undefined}
        readOnly={!search}
        autoComplete="off"
        placeholder={placeholder}
        value={query ?? value}
        onClick={() => (open && !search ? close() : show())}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onKeyDown={onKeyDown}
        onBlur={() => {
          if (clearable && query === '') onChange('');
          close();
        }}
      />
      {open ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
      {open && (
        <ul role="listbox" id={`${id}-list`}>
          {shown.map((option, i) => (
            <li
              key={option}
              role="option"
              aria-selected={option === value}
              className={i === active ? 'active' : ''}
              ref={i === active ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => {
                e.preventDefault(); // before the blur closes the list
                pick(option);
              }}
            >
              {option}
            </li>
          ))}
          {!shown.length && <li className="none">No matches</li>}
        </ul>
      )}
    </div>
  );
}

/** Shows the date as 16-Dec-2026; clicking opens the browser's calendar. */
function DateField({ id, value, onChange }) {
  const picker = useRef(null);
  const open = () => {
    try {
      picker.current.showPicker();
    } catch {
      picker.current.focus();
    }
  };
  return (
    <div className="rc-date">
      <input
        id={id}
        readOnly
        value={value ? formatTallyDay(value) : ''}
        onClick={open}
        onKeyDown={(e) => ['Enter', ' ', 'ArrowDown'].includes(e.key) && (e.preventDefault(), open())}
      />
      <CalendarDays size={16} aria-hidden="true" />
      <input ref={picker} className="rc-date-native" type="date" value={value} tabIndex={-1} aria-hidden="true" onChange={(e) => e.target.value && onChange(e.target.value)} />
    </div>
  );
}

/** The invoices a saved receipt was applied to, with the amount for each. */
function savedApplied(entry) {
  const refs = entry?.details?.invoices ?? [];
  const amounts = entry?.details?.applied ?? [];
  return Object.fromEntries(refs.map((ref, i) => [ref, amounts[i] ?? '']));
}

/**
 * `preset` = { party, invoice }: a payment being recorded against one invoice. The customer is chosen, the invoice
 * is open with what it still owes, and the amount typed is put against it (up to what it owes) until the person
 * edits the amounts applied by hand. A bill paid in instalments is just that, once per instalment.
 */
export default function ReceiptForm({ entry, preset, onCancel, onSaved, onChanged }) {
  const uid = useId();
  const id = (key) => `${uid}-${key}`;
  const [current, setCurrent] = useState(entry ?? null); // the saved receipt, once there is one
  const [options, setOptions] = useState(null);
  const [values, setValues] = useState(() => ({
    party: entry?.party ?? preset?.party ?? '',
    number: entry?.number ?? '',
    // Receipts saved before this switch existed went in as regular vouchers. A payment recorded against an invoice
    // starts as a regular one: an optional voucher would change no balance, which is not what recording it is for.
    regular: entry ? entry.details?.regular !== false : Boolean(preset?.invoice),
    amount: entry ? String(entry.amount) : '0',
    date: entry?.date ?? isoToday(),
    mode: entry?.details?.mode ?? '',
    bank: entry?.details?.bank ?? '',
    narration: entry?.narration ?? '',
  }));
  const [applied, setApplied] = useState(() => savedApplied(entry));
  const [auto, setAuto] = useState(entry ? null : (preset?.invoice ?? null)); // the invoice the amount follows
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

  useEffect(() => setError(''), [values, applied]); // a message about the old figures goes once they change

  const set = (key) => (value) => setValues((v) => ({ ...v, [key]: value }));
  const chooseCustomer = (party) => {
    set('party')(party);
    setAuto(null);
    setApplied(party === current?.party ? savedApplied(current) : {});
  };

  /** The customer's open invoices. A receipt already in TallyPrime has lowered them, so what it paid is added back. */
  const invoices = useMemo(() => {
    const mine = current && current.party === values.party ? savedApplied(current) : {};
    const counted = current?.status === 'posted' && current.details?.regular !== false;
    const open = (options?.bills?.[values.party] ?? []).map((b) => ({ ...b, pending: round2(b.amount + (counted ? Number(mine[b.ref]) || 0 : 0)) }));
    const known = new Set(open.map((b) => b.ref));
    const settled = Object.keys(mine).filter((ref) => !known.has(ref));
    return [...open, ...settled.map((ref) => ({ ref, pending: Number(mine[ref]) || 0 }))];
  }, [options, values.party, current]);

  // Once the invoice's open amount is known, start the receipt at all of it: the person types what was actually received.
  const primed = useRef(false);
  useEffect(() => {
    if (primed.current || !auto || !options) return;
    primed.current = true;
    const bill = invoices.find((b) => b.ref === auto);
    if (!bill || !(bill.pending > 0)) return setAuto(null); // already paid, or not found: an ordinary receipt
    setValues((v) => ({ ...v, amount: String(bill.pending) }));
    setApplied({ [auto]: String(bill.pending) });
  }, [auto, options, invoices]);

  const received = Number(values.amount) || 0;
  const totalApplied = round2(invoices.reduce((s, b) => s + (Number(applied[b.ref]) || 0), 0));
  const over = invoices.find((b) => (Number(applied[b.ref]) || 0) > b.pending + 0.005);

  const missing = {
    party: !values.party,
    amount: !(received > 0),
    mode: !values.mode,
  };
  const bad = (key) => tried && missing[key];
  const appliedProblem = over
    ? `The amount applied to ${over.ref} is more than it still owes.`
    : totalApplied > received + 0.005
      ? `₹${formatAmount(totalApplied)} is applied to invoices, but only ₹${formatAmount(received)} was received.`
      : '';

  /** Puts as much of the invoice as the money allows against it (all of it while no amount is typed yet). */
  function applyInFull(bill) {
    setAuto(null);
    const others = round2(totalApplied - (Number(applied[bill.ref]) || 0));
    const room = received > 0 ? Math.max(0, round2(received - others)) : bill.pending;
    setApplied((a) => ({ ...a, [bill.ref]: String(Math.min(bill.pending, room) || '') }));
  }

  async function submit(e) {
    e.preventDefault();
    setTried(true);
    setError('');
    if (Object.values(missing).some(Boolean)) return;
    if (appliedProblem) return setError(appliedProblem);
    setSaving(true);
    const paid = invoices.filter((b) => Number(applied[b.ref]) > 0);
    const payload = {
      party: values.party,
      number: values.number.trim(),
      date: values.date,
      amount: received,
      narration: values.narration.trim(),
      details: {
        regular: values.regular,
        mode: values.mode,
        bank: values.bank,
        invoices: paid.map((b) => b.ref),
        applied: paid.map((b) => String(round2(applied[b.ref]))),
      },
    };
    try {
      const saved = current ? await updateEntry(current.id, payload) : await createEntry('receipts', payload);
      if (saved.status === 'error') {
        // Saved, but TallyPrime refused it: stay here so the reason can be read and fixed.
        setCurrent(saved);
        setSaving(false);
        onChanged?.();
        return;
      }
      const verb = current ? 'updated' : 'saved';
      if (saved.status === 'posted') onSaved(`Receipt ${verb} and sent to TallyPrime${values.regular ? '' : ' as an optional voucher'}`, 'green');
      else if (saved.tallyError) onSaved(`Receipt ${verb}. TallyPrime could not be reached, so it will be sent when it is back.`, 'red');
      else onSaved(`Receipt ${verb}`, 'green');
    } catch (err) {
      setError(err.message);
      setSaving(false);
    }
  }

  const customers = (options?.customers ?? []).map((c) => c.name);
  const modes = values.mode && !MODES.includes(values.mode) ? [...MODES, values.mode] : MODES;
  const accounts = options?.bankLedgers?.length ? options.bankLedgers : options?.ledgers ?? [];

  const row = (key, label, required, control) => (
    <div className="rc-row">
      <label htmlFor={id(key)}>
        {label}
        {required && <b className="req"> *</b>}
      </label>
      <div>
        {control}
        {bad(key) && <span className="rc-err">Required</span>}
      </div>
    </div>
  );

  return (
    <form className="rc" onSubmit={submit} noValidate>
      <section className="rc-form" aria-labelledby={id('title')}>
        <h1 id={id('title')}>{current ? 'Edit' : 'Create'} Receipt</h1>
        {auto && (
          <p className="rc-hint">
            Recording a payment against invoice <b>{auto}</b>. Change <b>Amount Received</b> to what came in now; whatever is left stays owed on the invoice.
          </p>
        )}

        {row('party', 'Customer', true, <Combo id={id('party')} value={values.party} options={customers} onChange={chooseCustomer} search invalid={bad('party')} />)}
        {row('number', 'Voucher Number', false, <input id={id('number')} value={values.number} maxLength={40} autoComplete="off" onChange={(e) => set('number')(e.target.value)} />)}
        {row(
          'regular',
          'Send as Regular Entry',
          false,
          <div className="rc-toggle">
            <button id={id('regular')} type="button" role="switch" aria-checked={values.regular} className={values.regular ? 'on' : ''} onClick={() => set('regular')(!values.regular)}>
              <span />
            </button>
            <span>Enable it to add entries in tally as regular vouchers</span>
          </div>,
        )}
        {row(
          'amount',
          'Amount Received',
          true,
          <input
            id={id('amount')}
            className={bad('amount') ? 'bad' : ''}
            inputMode="decimal"
            autoComplete="off"
            value={values.amount}
            onFocus={(e) => e.target.select()}
            onChange={(e) => {
              const text = decimal(e.target.value);
              set('amount')(text);
              const bill = auto && invoices.find((b) => b.ref === auto);
              if (bill) setApplied({ [auto]: String(Math.min(Number(text) || 0, bill.pending) || '') });
            }}
          />,
        )}
        {row('date', 'Date', true, <DateField id={id('date')} value={values.date} onChange={set('date')} />)}
        {row('mode', 'Payment Mode', true, <Combo id={id('mode')} value={values.mode} options={modes} onChange={set('mode')} invalid={bad('mode')} />)}
        {row('bank', 'Account', false, <Combo id={id('bank')} value={values.bank} options={accounts} onChange={set('bank')} search clearable />)}

        <div className="rc-narration">
          <label htmlFor={id('narration')}>Narration (Internal Use only):</label>
          <textarea id={id('narration')} rows={3} maxLength={500} value={values.narration} onChange={(e) => set('narration')(e.target.value)} />
        </div>

        {current?.status === 'error' && (
          <p className="rc-message" role="alert">
            <b>TallyPrime did not accept this.</b> {current.tallyError} Fix it here and submit again.
          </p>
        )}
        {error && (
          <p className="rc-message" role="alert">
            {error}
          </p>
        )}

        <div className="rc-actions">
          <button type="button" className="rc-cancel" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="rc-submit" disabled={saving}>
            {saving && <Loader2 size={14} className="spin" />} Submit
          </button>
        </div>
      </section>

      <section className="rc-invoices" aria-labelledby={id('unpaid')}>
        <header>
          <h2 id={id('unpaid')}>Unpaid Invoices</h2>
          <button type="button" onClick={() => { setAuto(null); setApplied({}); }}>
            Clear All Applied Amounts
          </button>
        </header>

        {!values.party ? (
          <p className="rc-none">Choose a customer to see the unpaid invoices.</p>
        ) : !options ? (
          <p className="rc-none">Loading invoices…</p>
        ) : !invoices.length ? (
          <p className="rc-none">There are no unpaid Invoices for this customer, that can be applied for this payment.</p>
        ) : (
          <>
            <div className="rc-table">
              <table>
                <thead>
                  <tr>
                    <th>Invoice No.</th>
                    <th>Invoice Date</th>
                    <th>Due Date</th>
                    <th className="num">Pending Amount</th>
                    <th className="num">Amount Applied</th>
                  </tr>
                </thead>
                <tbody>
                  {invoices.map((b) => (
                    <tr key={b.ref}>
                      <td>{b.ref}</td>
                      <td>{b.date ? formatTallyDay(b.date) : '—'}</td>
                      <td>{b.dueDate ? formatTallyDay(b.dueDate) : '—'}</td>
                      <td className="num">
                        <button type="button" title="Apply in full" onClick={() => applyInFull(b)}>
                          {formatAmount(b.pending)}
                        </button>
                      </td>
                      <td className="num">
                        <input
                          inputMode="decimal"
                          autoComplete="off"
                          aria-label={`Amount applied to ${b.ref}`}
                          className={(Number(applied[b.ref]) || 0) > b.pending + 0.005 ? 'bad' : ''}
                          value={applied[b.ref] ?? ''}
                          onChange={(e) => {
                            setAuto(null);
                            setApplied((a) => ({ ...a, [b.ref]: decimal(e.target.value) }));
                          }}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className={`rc-totals${appliedProblem ? ' bad' : ''}`}>
              Applied <b>₹{formatAmount(totalApplied)}</b> of ₹{formatAmount(received)}
              {received > totalApplied && <> · ₹{formatAmount(round2(received - totalApplied))} stays on account</>}
            </p>
          </>
        )}
      </section>
    </form>
  );
}
