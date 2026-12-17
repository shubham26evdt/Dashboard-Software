// Create Entries > Ledger: a panel from the right with the company and contact details of one ledger.
// Sizes and colours follow the design picture it was built from (see ledger.css).

import { useId, useState } from 'react';
import { ChevronDown, Loader2, Settings, X } from 'lucide-react';
import { confirmDeleteEntry, createEntry, updateEntry } from '../lib.js';
import { isoToday } from '../entries/config.js';
import { Modal } from './SendModals.jsx';
import '@fontsource/lato/700.css';
import '../modals.css';
import '../ledger.css';

const GROUPS = [
  'Sundry Debtors', 'Sundry Creditors', 'Bank Accounts', 'Cash-in-Hand', 'Sales Accounts', 'Purchase Accounts',
  'Direct Expenses', 'Indirect Expenses', 'Direct Incomes', 'Indirect Incomes', 'Duties & Taxes', 'Current Assets', 'Current Liabilities',
];
const COUNTRIES = [
  'India', 'Australia', 'Bangladesh', 'Bhutan', 'Canada', 'China', 'France', 'Germany', 'Japan', 'Malaysia', 'Nepal',
  'Saudi Arabia', 'Singapore', 'Sri Lanka', 'United Arab Emirates', 'United Kingdom', 'United States',
];
/** As TallyPrime spells them: it only accepts a state it knows. */
const STATES = [
  'Andaman & Nicobar Islands', 'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chandigarh', 'Chhattisgarh',
  'Dadra & Nagar Haveli and Daman & Diu', 'Delhi', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jammu & Kashmir',
  'Jharkhand', 'Karnataka', 'Kerala', 'Ladakh', 'Lakshadweep', 'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya',
  'Mizoram', 'Nagaland', 'Odisha', 'Puducherry', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura',
  'Uttar Pradesh', 'Uttarakhand', 'West Bengal',
];
/** TallyPrime's GST registration types. */
const TYPES = ['Regular', 'Composition', 'Consumer', 'Unregistered'];

const EMPTY = {
  gstin: '', party: '', group: '', address: '', pincode: '', country: 'India', state: '', regType: '',
  phone: '', openingBalance: '', openingType: 'Dr',
};

function startValues(entry, preset) {
  if (!entry) return { ...EMPTY, ...preset?.values };
  const values = { ...EMPTY, country: '', party: entry.party };
  for (const key of Object.keys(EMPTY)) if (entry.details?.[key] != null) values[key] = String(entry.details[key]);
  values.country ||= 'India';
  return values;
}

/** Why these values cannot be saved yet, by field. */
function problems(v) {
  const out = {};
  if (!v.party.trim()) out.party = 'Enter the company name';
  if (!v.group) out.group = 'Choose a group';
  if (v.gstin && v.gstin.length !== 15) out.gstin = 'A GST number has 15 characters';
  if (v.country === 'India' && v.pincode && v.pincode.length !== 6) out.pincode = 'A pincode has 6 digits';
  return out;
}

export default function LedgerForm({ entry, preset, onClose, onSaved, onChanged }) {
  const uid = useId();
  const [current, setCurrent] = useState(entry ?? null); // the saved entry, once there is one
  const [values, setValues] = useState(() => startValues(entry, preset));
  const [more, setMore] = useState(() => Boolean(entry?.details?.phone || entry?.details?.openingBalance));
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const editing = Boolean(current);
  const invalid = problems(values);
  const set = (key, clean = (x) => x) => (e) => setValues((v) => ({ ...v, [key]: clean(e.target.value) }));

  async function save(e) {
    e.preventDefault();
    setTried(true);
    setError('');
    if (Object.keys(invalid).length) return;
    setSaving(true);
    const { party, openingBalance, ...rest } = values;
    const details = Object.fromEntries(Object.entries(rest).map(([k, x]) => [k, x.trim()]));
    if (openingBalance.trim()) details.openingBalance = Number(openingBalance);
    const payload = { party: party.trim(), date: current?.date ?? isoToday(), details };
    try {
      const saved = editing ? await updateEntry(current.id, payload) : await createEntry('ledger', payload);
      if (saved.status === 'error') {
        // Saved, but TallyPrime refused it: stay here so the reason can be read and fixed.
        setCurrent(saved);
        setSaving(false);
        onChanged?.();
        return;
      }
      const verb = editing ? 'updated' : 'saved';
      if (saved.status === 'posted') onSaved(`Ledger ${verb} and sent to TallyPrime`, 'green');
      else if (saved.tallyError) onSaved(`Ledger ${verb}. TallyPrime could not be reached, so it will be sent when it is back.`, 'red');
      else onSaved(`Ledger ${verb}`, 'green');
    } catch (err) {
      setError(err.message);
      setSaving(false);
    }
  }

  async function remove() {
    setSaving(true);
    try {
      if (await confirmDeleteEntry(current, 'ledger')) onSaved('Ledger deleted');
      else setSaving(false);
    } catch (err) {
      setError(err.message);
      setSaving(false);
    }
  }

  const bad = (key) => (tried ? invalid[key] : undefined);
  const message = (key) => bad(key) && <span className="ld-err" role="alert">{bad(key)}</span>;

  const input = (key, label, { clean, ...extra } = {}) => (
    <div className="ld-field">
      <input
        className={`ld-input${bad(key) ? ' bad' : ''}`}
        type="text"
        aria-label={label}
        placeholder={label}
        autoComplete="off"
        maxLength={120}
        value={values[key]}
        onChange={set(key, clean)}
        aria-invalid={bad(key) ? 'true' : undefined}
        {...extra}
      />
      {message(key)}
    </div>
  );

  const select = (key, label, options) => (
    <div className="ld-field">
      <div className="ld-select">
        <select
          className={`ld-input${values[key] ? '' : ' empty'}${bad(key) ? ' bad' : ''}`}
          aria-label={label}
          value={values[key]}
          onChange={set(key)}
          aria-invalid={bad(key) ? 'true' : undefined}
        >
          <option value="" disabled hidden>
            {label}
          </option>
          {/* a saved value that is not in the list must still show */}
          {(values[key] && !options.includes(values[key]) ? [values[key], ...options] : options).map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
        <ChevronDown size={19} strokeWidth={1.4} aria-hidden="true" />
      </div>
      {message(key)}
    </div>
  );

  return (
    <Modal onClose={onClose} labelledBy={`${uid}-title`} className="ledger-drawer">
      <header className="ld-head">
        <h2 id={`${uid}-title`}>{editing ? 'Edit Ledger' : 'Create Ledger'}</h2>
        <button type="button" className="ld-icon gear" onClick={() => setMore((m) => !m)} aria-pressed={more} aria-label="More details" title="Phone and opening balance">
          <Settings size={21} strokeWidth={1.6} />
        </button>
        <button type="button" className="ld-icon close" onClick={onClose} aria-label="Close">
          <X size={20} strokeWidth={1.6} />
        </button>
      </header>

      <form className="ld-body" onSubmit={save} noValidate>
        <h3>Company Details</h3>
        {input('gstin', 'GST Number', { maxLength: 15, clean: (x) => x.toUpperCase().replace(/[^0-9A-Z]/g, '') })}
        {input('party', 'Company Name *')}
        {select('group', 'Group *', GROUPS)}

        <h3>Contact Details</h3>
        {input('address', 'Address', { maxLength: 250 })}
        {input('pincode', 'Pincode', values.country === 'India' ? { inputMode: 'numeric', maxLength: 6, clean: (x) => x.replace(/\D/g, '') } : { maxLength: 12 })}
        {select('country', 'Country', COUNTRIES)}
        {input('state', 'State', { list: `${uid}-states` })}
        <datalist id={`${uid}-states`}>
          {values.country === 'India' && STATES.map((s) => <option key={s} value={s} />)}
        </datalist>
        {select('regType', 'Type', TYPES)}

        {more && (
          <>
            <h3>Other Details</h3>
            {input('phone', 'Phone', { inputMode: 'tel', maxLength: 20 })}
            {input('openingBalance', 'Opening Balance (₹)', { inputMode: 'decimal', clean: (x) => x.replace(/[^\d.]/g, '').slice(0, 14) })}
            {select('openingType', 'Opening balance is', ['Dr', 'Cr'])}
          </>
        )}

        {current?.status === 'error' && (
          <p className="ld-notice bad" role="alert">
            <b>TallyPrime did not accept this.</b> {current.tallyError} Fix it here and save again.
          </p>
        )}
        {current && current.status !== 'error' && current.status !== 'posted' && current.tallyError && (
          <p className="ld-notice">
            <b>Not in TallyPrime yet.</b> {current.tallyError}
          </p>
        )}
        {error && <p className="ld-notice bad" role="alert">{error}</p>}

        <button type="submit" className="ld-submit" disabled={saving}>
          {saving && <Loader2 size={15} className="spin" />}
          {editing ? 'Save changes' : 'Create Ledger'}
        </button>
        {editing && (
          <button type="button" className="ld-delete" onClick={remove} disabled={saving}>
            Delete ledger
          </button>
        )}
      </form>
    </Modal>
  );
}
