import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Banknote, FileText, Loader2, Mail, Pencil, Phone, Printer, Sun, Trash2, X } from 'lucide-react';
import {
  amountInWords,
  formatMoney2,
  formatPhone,
  getCustomerProfile,
  getInvoiceDetail,
  navigate,
  saveCustomerProfile,
  sendReminder,
  tallyOutcome,
  smsSegments,
  useWhatsAppInfo,
  whatsappWebUrl,
} from '../lib.js';
import AdvancedSettings from './AdvancedSettings.jsx';
import { useAuth } from '../auth.jsx';
import '../modals.css';

// ------------------------------------------------------------------ shell

export function Modal({ onClose, labelledBy, className = '', children }) {
  const ref = useRef(null);

  useEffect(() => {
    const previous = document.activeElement;
    const onKey = (e) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    document.body.classList.add('modal-open');
    ref.current?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.classList.remove('modal-open');
      previous?.focus?.({ preventScroll: true });
    };
  }, [onClose]);

  return createPortal(
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${className}`} role="dialog" aria-modal="true" aria-labelledby={labelledBy} ref={ref} tabIndex={-1}>
        {children}
      </div>
    </div>,
    document.body,
  );
}

export function ModalHeader({ id, title, subtitle, onClose }) {
  return (
    <header className="modal-head">
      <div>
        <h2 id={id}>{title}</h2>
        {subtitle && <p>{subtitle}</p>}
      </div>
      <button type="button" className="modal-close" onClick={onClose} aria-label="Close">
        <X size={16} />
      </button>
    </header>
  );
}

function useProfile(party) {
  const [state, setState] = useState({ profile: null, error: null });
  const load = () =>
    getCustomerProfile(party)
      .then((profile) => setState({ profile, error: null }))
      .catch((error) => setState({ profile: null, error }));
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [party]);
  return { ...state, reload: load };
}

// ------------------------------------------------------- message templates

export function invoiceMessage({ number, link, company, channel }) {
  return [
    'Hi',
    'Please find the invoice(s) in the link below',
    'Invoice number(s)',
    number,
    `Link - ${link}`,
    ...(channel === 'SMS' ? [''] : []),
    'Accounts Department',
    company,
  ].join('\n');
}

export function ledgerMessage({ company, link }) {
  return [
    `Dear Manager, pls find the attached ledger statement of ${company} for your reference.`,
    `See Ledger: ${link}`,
    '',
    'Thanks and regards',
    '',
    '',
    'Account Manager',
    '',
    `-${company}`,
  ].join('\n');
}

export function reminderMessage({ amount, overdue, company, channel }) {
  return [
    'Hi',
    `This is a gentle reminder that Rs. ${amount} is ${overdue ? 'overdue' : 'outstanding'} on your account with ${company}.`,
    'Please arrange the payment at the earliest.',
    ...(channel === 'SMS' ? [''] : []),
    'Accounts Department',
    company,
  ].join('\n');
}

export function receiptMessage({ number, amount, date, refs, company, channel }) {
  return [
    'Hi',
    `Thank you for your payment of Rs. ${amount} received on ${date}.`,
    'Receipt number',
    number,
    ...(refs.length ? ['Against invoice(s)', refs.join(', ')] : []),
    ...(channel === 'SMS' ? [''] : []),
    'Accounts Department',
    company,
  ].join('\n');
}

// ------------------------------------------------- Send on WhatsApp / SMS

/**
 * Sends a document to the customer's saved contacts.
 * `doc` = { kind: 'invoice' | 'receipt', party, ref, amount, attachment, message(channel) }
 */
export function SendMessageModal({ channel, doc, onClose, onSent, onOpenContacts, onOpenAttachment }) {
  const { profile, error } = useProfile(doc.party);
  const isSms = channel === 'SMS';
  // With the WhatsApp API set up (or its simulator) the main button sends through the API, and
  // WhatsApp reports delivered / read back as ticks. Without it, the button opens WhatsApp Web.
  const waInfo = useWhatsAppInfo();
  const tracked = !isSms && Boolean(waInfo?.tracked);
  const field = isSms ? 'phone' : 'whatsapp';
  const numbers = useMemo(() => {
    const seen = new Set();
    return (profile?.contacts ?? [])
      .filter((c) => c[field] && !seen.has(c[field]) && seen.add(c[field]))
      .sort((a, b) => Number(b.primary) - Number(a.primary))
      .map((c) => c[field]);
  }, [profile, field]);

  const [selected, setSelected] = useState([]); // SMS: the phones ticked
  const [waNumber, setWaNumber] = useState(''); // WhatsApp: the number to send to (10 digits, editable)
  const [baseNumber, setBaseNumber] = useState(''); // the saved number it started from
  const [saveNumber, setSaveNumber] = useState(false);
  const [message, setMessage] = useState(() => doc.message(channel));
  const [sending, setSending] = useState(false);

  useEffect(() => {
    setSelected(numbers.slice(0, 1));
    setWaNumber(numbers[0] ?? '');
    setBaseNumber(numbers[0] ?? '');
  }, [numbers]);

  const toggle = (n) => setSelected((s) => (s.includes(n) ? s.filter((x) => x !== n) : [...s, n]));
  const recipients = isSms ? selected : waNumber ? [waNumber] : [];
  const numberOk = isSms ? selected.length > 0 : waNumber.length === 10;
  const edited = !isSms && waNumber.length === 10 && !numbers.includes(waNumber);

  /** Puts the number on the customer's contact that it replaces (else the primary one, else a new contact). */
  async function rememberNumber() {
    const list = profile.contacts.map((c) => ({ ...c }));
    const target = list.find((c) => c.whatsapp && c.whatsapp === baseNumber) ?? list.find((c) => c.primary) ?? list[0];
    if (target) target.whatsapp = waNumber;
    else list.push({ id: `ct-new-${Date.now().toString(36)}`, email: null, phone: null, whatsapp: waNumber, primary: true });
    await saveCustomerProfile(doc.party, { contacts: list });
  }

  /** `how`: 'web' opens WhatsApp Web (no ticks) even when the WhatsApp API is available. */
  async function send(how) {
    const viaApi = tracked && how !== 'web';
    // WhatsApp Web: the tab has to be opened right here, in the click itself. After an await the
    // browser would block it as a popup.
    let blocked = false;
    if (!isSms && !viaApi) {
      const tab = window.open(whatsappWebUrl(waNumber, message), '_blank');
      if (tab) tab.opener = null;
      else blocked = true;
    }
    setSending(true);
    try {
      await sendReminder({
        party: doc.party,
        billRef: doc.ref,
        amount: doc.amount,
        channel,
        kind: doc.kind,
        to: recipients.map(formatPhone),
        message,
        via: viaApi ? 'api' : undefined,
      });
      let saved = '';
      if (edited && saveNumber) {
        try {
          await rememberNumber();
          saved = ` ${formatPhone(waNumber)} is saved as the WhatsApp number.`;
        } catch (err) {
          saved = ` The number could not be saved to the contacts (${err.message}).`;
        }
      }
      const label =
        doc.kind === 'invoice' ? `Invoice ${doc.ref}` : doc.kind === 'receipt' ? `Receipt ${doc.ref}` : doc.kind === 'ledger' ? 'Ledger statement' : 'Payment reminder';
      if (isSms) onSent(`${label} sent on SMS to ${recipients.map(formatPhone).join(', ')}`);
      else if (viaApi) onSent(`${label} sent on WhatsApp to ${formatPhone(waNumber)}. ✓ once delivered, ✓✓ once read.${saved}`);
      else if (blocked) onSent(`${label} logged, but the browser blocked WhatsApp Web. Allow pop-ups for this site and send again.`, 'red');
      else onSent(`WhatsApp Web opened for ${formatPhone(waNumber)}. Press send there to deliver the ${what}.${saved}`);
      onClose();
    } catch (err) {
      onSent(`Could not send: ${err.message}`, 'red');
      setSending(false);
    }
  }

  const title = isSms ? 'Send on SMS' : 'Send on WhatsApp';
  const what = doc.kind === 'invoice' ? 'invoice' : doc.kind === 'receipt' ? 'receipt' : doc.kind === 'ledger' ? 'ledger statement' : 'payment reminder';
  const count = message.length;
  const canSend = !sending && numberOk && Boolean(message.trim()) && (isSms || Boolean(waInfo));

  return (
    <Modal onClose={onClose} labelledBy="send-title" className="send-modal">
      <ModalHeader
        id="send-title"
        title={title}
        subtitle={isSms ? `Send ${what} via SMS to saved customer contacts` : `Send ${what} on WhatsApp to a saved contact or another number`}
        onClose={onClose}
      />

      <div className="field-label">To</div>
      {!profile && !error && (
        <div className="muted-row">
          <Loader2 size={13} className="spin" /> Loading saved contacts…
        </div>
      )}
      {error && <div className="form-error">{error.message}</div>}
      {profile && (
        <>
          {numbers.length > 0 && (
            <div className="recipients" role={isSms ? 'group' : 'radiogroup'} aria-label={isSms ? 'Recipients' : 'Saved WhatsApp numbers'}>
              {numbers.map((n) => (
                <label key={n} className={`recipient${(isSms ? selected.includes(n) : waNumber === n) ? ' on' : ''}`}>
                  <input
                    type={isSms ? 'checkbox' : 'radio'}
                    name="recipient"
                    checked={isSms ? selected.includes(n) : waNumber === n}
                    onChange={() => (isSms ? toggle(n) : setWaNumber(n))}
                  />
                  <span className={isSms ? 'fake-check' : 'fake-radio'} aria-hidden="true" />
                  {formatPhone(n)}
                </label>
              ))}
            </div>
          )}
          {isSms && !numbers.length && <div className="no-recipient">No saved phone number for {doc.party}.</div>}

          {!isSms && (
            <div className="wa-number">
              <label className="input-label" htmlFor="wa-number">
                WhatsApp number
              </label>
              <span className="prefixed">
                <span className="prefix">+91</span>
                <input
                  id="wa-number"
                  inputMode="numeric"
                  autoComplete="off"
                  value={waNumber}
                  onChange={(e) => setWaNumber(indianMobile(e.target.value))}
                  placeholder="10-digit mobile number"
                  aria-invalid={waNumber.length > 0 && waNumber.length !== 10}
                />
              </span>
              {waNumber.length > 0 && waNumber.length !== 10 && <div className="form-error slim">Enter the 10-digit mobile number.</div>}
              {edited && (
                <label className="same-check">
                  <input type="checkbox" checked={saveNumber} onChange={(e) => setSaveNumber(e.target.checked)} />
                  Also save this as {doc.party}&rsquo;s WhatsApp number
                </label>
              )}
            </div>
          )}

          <p className="hint">
            {isSms ? 'Only saved contacts can receive this. To add another, use ' : 'Change the number to send to someone else. To manage saved contacts, use '}
            <button type="button" className="link-btn" onClick={onOpenContacts}>
              contact settings
            </button>
            .
          </p>
        </>
      )}

      <label className="field-label" htmlFor="send-message">
        Message
      </label>
      <textarea id="send-message" className="message-box" value={message} onChange={(e) => setMessage(e.target.value)} rows={doc.kind === 'ledger' ? 11 : 8} maxLength={2000} />
      <div className="char-count">
        {count} characters{isSms ? `, ${smsSegments(message)} SMS` : ''}
      </div>
      {tracked && (
        <p className="hint wa-track">
          {waInfo.demo ? 'Demo mode: the WhatsApp API is simulated, so nothing reaches WhatsApp. ' : 'Sent through the WhatsApp API. '}
          Next to the WhatsApp icon you will see ✓ once it is delivered and blue ✓✓ once it is read.{' '}
          <button type="button" className="link-btn" onClick={() => send('web')} disabled={!canSend}>
            Open in WhatsApp Web instead
          </button>{' '}
          (no ticks for that).
        </p>
      )}

      <footer className="modal-foot">
        {!isSms && doc.attachment ? (
          <button type="button" className="attachment" onClick={onOpenAttachment} title={doc.attachment}>
            <FileText size={15} className="pdf-icon" />
            <span>{doc.attachment}</span>
          </button>
        ) : (
          <span />
        )}
        <div className="foot-actions">
          <button type="button" className="btn-cancel" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn-primary" onClick={() => send()} disabled={!canSend}>
            {sending && <Loader2 size={14} className="spin" />} {isSms ? 'Send SMS' : 'Send WhatsApp'}
          </button>
        </div>
      </footer>
    </Modal>
  );
}

// ------------------------------------------- Contacts & reminder settings

const EMPTY_FORM = { email: '', phone: '', whatsapp: '', same: false };
/** "+91 98765 43210" / "919876543210" / "98765-43210" -> "9876543210" (at most 10 digits). */
const indianMobile = (v) => {
  const d = v.replace(/\D/g, '');
  return (d.length > 10 && d.startsWith('91') ? d.slice(2) : d).slice(0, 10);
};
const digitsOnly = (v) => v.replace(/\D/g, '').slice(0, 10);

/** The reminder-related fields of a customer profile. */
const settingsOf = (p) => ({
  autoReminder: p.autoReminder,
  reminderType: p.reminderType,
  reminderEvery: p.reminderEvery,
  reminderDays: p.reminderDays,
  paymentTermDays: p.paymentTermDays,
  manager: p.manager,
});

/** "Auto reminder is on, every 3 days." / "... on days 1, 20, 25 after the invoice date." */
function reminderLine(s) {
  if (!s.autoReminder) return 'Auto reminder is off.';
  if (s.reminderType === 'datewise') {
    return `Auto reminder is on, on ${s.reminderDays.length === 1 ? 'day' : 'days'} ${s.reminderDays.join(', ')} after the invoice date.`;
  }
  return `Auto reminder is on, every ${s.reminderEvery} day${s.reminderEvery === 1 ? '' : 's'}.`;
}

export function ContactsModal({ party, onClose, onSaved }) {
  const { profile, error } = useProfile(party);
  const [contacts, setContacts] = useState(null);
  const [settings, setSettings] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [editing, setEditing] = useState(null);
  const [formError, setFormError] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const [advancedSaved, setAdvancedSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');

  useEffect(() => {
    if (!profile) return;
    setContacts(profile.contacts);
    setSettings(settingsOf(profile));
  }, [profile]);

  /** "Save settings" in Advanced settings: stores the reminder settings now and returns to the contacts. */
  async function saveAdvanced(draft) {
    const next = await saveCustomerProfile(party, draft);
    setSettings(settingsOf(next));
    setAdvanced(false);
    const [note] = tallyOutcome(next.tally);
    setAdvancedSaved(next.tally?.state === 'none' || !note ? true : `Saved${note}.`);
    setTimeout(() => setAdvancedSaved(false), 6000);
  }

  function submitContact() {
    const email = form.email.trim();
    const phone = form.phone;
    const whatsapp = form.same ? form.phone : form.whatsapp;
    if (!email && !phone && !whatsapp) return setFormError('Enter an email, phone or WhatsApp number.');
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return setFormError('Enter a valid email address.');
    if ((phone && phone.length !== 10) || (whatsapp && whatsapp.length !== 10)) return setFormError('Mobile numbers need 10 digits.');
    const entry = { email: email || null, phone: phone || null, whatsapp: whatsapp || null };
    setContacts((list) =>
      editing
        ? list.map((c) => (c.id === editing ? { ...c, ...entry } : c))
        : [...list, { id: `ct-new-${Date.now().toString(36)}`, primary: list.length === 0, ...entry }],
    );
    setForm(EMPTY_FORM);
    setEditing(null);
    setFormError('');
  }

  function edit(c) {
    setEditing(c.id);
    setForm({ email: c.email ?? '', phone: c.phone ?? '', whatsapp: c.whatsapp ?? '', same: Boolean(c.phone && c.phone === c.whatsapp) });
    setFormError('');
  }

  function remove(c) {
    setContacts((list) => {
      const next = list.filter((x) => x.id !== c.id);
      if (c.primary && next.length) next[0] = { ...next[0], primary: true };
      return next;
    });
    if (editing === c.id) {
      setEditing(null);
      setForm(EMPTY_FORM);
    }
  }

  const makePrimary = (c) => setContacts((list) => list.map((x) => ({ ...x, primary: x.id === c.id })));

  async function save() {
    setSaving(true);
    setSaveError('');
    try {
      // Only the contacts: reminder settings are saved by "Save settings" in Advanced settings, so that
      // nothing is switched on just because a customer's contacts were saved.
      const saved = await saveCustomerProfile(party, { contacts });
      const [note, tone] = tallyOutcome(saved.tally);
      onSaved?.(`Contacts saved for ${party}${note}`, tone);
      onClose();
    } catch (err) {
      setSaveError(err.message);
      setSaving(false);
    }
  }

  if (advanced && settings && profile) {
    return (
      <Modal onClose={() => setAdvanced(false)} labelledBy="contacts-title" className="contacts-modal advanced-modal">
        <AdvancedSettings party={party} profile={profile} value={settings} onBack={() => setAdvanced(false)} onClose={onClose} onSave={saveAdvanced} />
      </Modal>
    );
  }

  return (
    <Modal onClose={onClose} labelledBy="contacts-title" className="contacts-modal">
      <ModalHeader id="contacts-title" title={party} subtitle="Contacts and reminder settings" onClose={onClose} />

      {error && <div className="form-error">{error.message}</div>}
      {!contacts || !settings ? (
        !error && (
          <div className="muted-row">
            <Loader2 size={13} className="spin" /> Loading contacts…
          </div>
        )
      ) : (
        <div className="contacts-body">
          <div className="contact-list">
            {contacts.length ? (
              contacts.map((c) => (
                <div className={`contact-row${editing === c.id ? ' editing' : ''}`} key={c.id}>
                  <span className={`ct-email${c.email ? '' : ' none'}`}>
                    <Mail size={14} /> {c.email ?? 'No email'}
                  </span>
                  <span className="ct-phone">
                    <Phone size={12} /> {c.phone ? `91${c.phone}` : '—'}
                  </span>
                  <span className="ct-wa" title="WhatsApp number">
                    {c.whatsapp ? `91${c.whatsapp}` : ''}
                  </span>
                  {c.primary ? (
                    <span className="primary-pill">Primary</span>
                  ) : (
                    <button type="button" className="make-primary" onClick={() => makePrimary(c)}>
                      Set primary
                    </button>
                  )}
                  <span className="ct-actions">
                    <button type="button" onClick={() => edit(c)} aria-label="Edit contact">
                      <Pencil size={14} />
                    </button>
                    <button type="button" onClick={() => remove(c)} aria-label="Delete contact">
                      <Trash2 size={14} />
                    </button>
                  </span>
                </div>
              ))
            ) : (
              <div className="contact-row empty">No saved contacts yet.</div>
            )}
          </div>

          <div className="add-contact">
            <h3>{editing ? 'Edit contact' : 'Add a contact'}</h3>
            <label className="input-label">
              Email
              <input
                type="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                placeholder="name@company.com"
              />
            </label>
            <div className="two-col">
              <label className="input-label">
                Phone number
                <span className="prefixed">
                  <span className="prefix">+91</span>
                  <input
                    inputMode="numeric"
                    value={form.phone}
                    onChange={(e) => setForm({ ...form, phone: digitsOnly(e.target.value) })}
                    placeholder="8989899899"
                  />
                </span>
              </label>
              <label className="input-label">
                WhatsApp number
                <span className={`prefixed${form.same ? ' disabled' : ''}`}>
                  <span className="prefix">+91</span>
                  <input
                    inputMode="numeric"
                    value={form.same ? form.phone : form.whatsapp}
                    disabled={form.same}
                    onChange={(e) => setForm({ ...form, whatsapp: digitsOnly(e.target.value) })}
                    placeholder="8989899899"
                  />
                </span>
              </label>
            </div>
            <label className="same-check">
              <input type="checkbox" checked={form.same} onChange={(e) => setForm({ ...form, same: e.target.checked })} />
              Use the same number for WhatsApp
            </label>
            {formError && <div className="form-error">{formError}</div>}
            <div className="add-actions">
              <button type="button" className="btn-cancel small" onClick={submitContact}>
                {editing ? 'Update contact' : 'Add contact'}
              </button>
              {editing && (
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => {
                    setEditing(null);
                    setForm(EMPTY_FORM);
                  }}
                >
                  Cancel edit
                </button>
              )}
            </div>
          </div>

          <div className="reminder-card">
            <div className="reminder-summary">
              <span className={`reminder-dot${settings.autoReminder ? ' on' : ''}`} />
              <div>
                <p>{reminderLine(settings)}</p>
                <small>
                  Payment term: {settings.paymentTermDays ? `${settings.paymentTermDays} days` : 'not set'}. Account manager: {settings.manager}.
                  {advancedSaved && <span className="reminder-saved"> {advancedSaved === true ? 'Saved.' : advancedSaved}</span>}
                </small>
              </div>
              <button type="button" className="btn-cancel small" onClick={() => setAdvanced(true)}>
                <Sun size={14} /> Advanced settings
              </button>
            </div>
          </div>
        </div>
      )}

      {saveError && <div className="form-error">{saveError}</div>}
      <footer className="modal-foot end">
        <div className="foot-actions">
          <button type="button" className="btn-cancel" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn-primary" onClick={save} disabled={saving || !contacts}>
            {saving && <Loader2 size={14} className="spin" />} Save
          </button>
        </div>
      </footer>
    </Modal>
  );
}

// ------------------------------------------------------ Tax invoice viewer

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dmy = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '');
const dMonY = (iso) => (iso ? `${String(Number(iso.slice(8, 10))).padStart(2, '0')}-${MON[Number(iso.slice(5, 7)) - 1]}-${iso.slice(0, 4)}` : '');

export function InvoiceViewer({ invoices, initial, onClose }) {
  const { can } = useAuth();
  const [current, setCurrent] = useState(initial);
  const [details, setDetails] = useState({});
  const listRef = useRef(null);

  useEffect(() => {
    if (details[current]) return;
    let alive = true;
    getInvoiceDetail(current)
      .then((data) => alive && setDetails((d) => ({ ...d, [current]: { data } })))
      .catch((error) => alive && setDetails((d) => ({ ...d, [current]: { error } })));
    return () => {
      alive = false;
    };
  }, [current, details]);

  useEffect(() => {
    listRef.current?.querySelector('.inv-card.on')?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  const entry = details[current];
  const list = invoices.some((i) => i.number === initial) ? invoices : [];
  const owing = entry?.data?.invoice?.balance > 0 ? entry.data.invoice : null;

  /** Opens the receipt screen with this customer and invoice already chosen: one more instalment. */
  function recordPayment() {
    onClose();
    navigate(`entries/receipts?party=${encodeURIComponent(owing.party)}&invoice=${encodeURIComponent(owing.number)}`);
  }

  return (
    <Modal onClose={onClose} labelledBy="viewer-title" className="viewer-modal">
      <div className={`viewer${list.length ? '' : ' single'}`}>
        {list.length > 0 && (
          <aside className="viewer-list" ref={listRef} aria-label="Invoices">
            {list.map((inv) => (
              <button
                type="button"
                key={inv.number}
                className={`inv-card${inv.number === current ? ' on' : ''}`}
                onClick={() => setCurrent(inv.number)}
                aria-current={inv.number === current ? 'true' : undefined}
              >
                <strong>{inv.party}</strong>
                <span>
                  {inv.number} · {dMonY(inv.date)}
                </span>
              </button>
            ))}
          </aside>
        )}
        <section className="viewer-doc">
          <div className="viewer-tools">
            <span id="viewer-title" className="sr-only">
              Invoice {current}
            </span>
            {owing && can('create.receipts') && (
              <button type="button" className="btn-cancel small" onClick={recordPayment} title="Record a payment received against this invoice">
                <Banknote size={14} /> Record payment
              </button>
            )}
            <button type="button" className="btn-cancel small" onClick={() => window.print()} disabled={!entry?.data}>
              <Printer size={14} /> Print
            </button>
            <button type="button" className="modal-close" onClick={onClose} aria-label="Close">
              <X size={16} />
            </button>
          </div>
          {!entry ? (
            <div className="muted-row center">
              <Loader2 size={15} className="spin" /> Loading invoice {current} from TallyPrime…
            </div>
          ) : entry.error ? (
            <div className="form-error">{entry.error.message}</div>
          ) : !entry.data.detail ? (
            <div className="form-error">TallyPrime did not return invoice {current}.</div>
          ) : (
            <TaxInvoice data={entry.data} />
          )}
        </section>
      </div>
    </Modal>
  );
}

function TaxInvoice({ data }) {
  const { company, detail: d, invoice } = data;
  const taxable = d.items.reduce((s, i) => s + i.amount, 0);
  const taxTotal = d.taxes.reduce((s, t) => s + t.amount, 0);
  const total = Math.round((taxable + taxTotal) * 100) / 100 || d.amount;
  const units = [...new Set(d.items.map((i) => i.unit))];
  const totalQty = units.length === 1 ? `${d.items.reduce((s, i) => s + i.qty, 0)} ${units[0]}` : '';
  const igst = d.taxes.some((t) => t.kind === 'IGST');
  const stateCode = (gstin) => (gstin ? gstin.slice(0, 2) : '');

  // HSN-wise summary; tax split in proportion to taxable value.
  const hsnRows = useMemo(() => {
    const groups = new Map();
    for (const it of d.items) groups.set(it.hsn || '—', (groups.get(it.hsn || '—') ?? 0) + it.amount);
    const entries = [...groups];
    const kinds = igst ? ['IGST'] : ['CGST', 'SGST'];
    const rows = entries.map(([hsn, value]) => ({ hsn, value, taxes: {} }));
    for (const kind of kinds) {
      const t = d.taxes.find((x) => x.kind === kind);
      if (!t) continue;
      let left = t.amount;
      rows.forEach((r, i) => {
        const share = i === rows.length - 1 ? left : Math.round(((t.amount * r.value) / (taxable || 1)) * 100) / 100;
        left = Math.round((left - share) * 100) / 100;
        r.taxes[kind] = { rate: t.rate ?? Math.round((t.amount / (taxable || 1)) * 1000) / 10, amount: share };
      });
    }
    return rows;
  }, [d, igst, taxable]);

  const kinds = igst ? [['IGST', 'Integrated Tax']] : [['CGST', 'Central Tax'], ['SGST', 'State Tax']];
  const initials = company.name.split(/\s+/).filter((w) => /^[A-Z]/i.test(w)).slice(0, 2).map((w) => w[0].toUpperCase()).join('');

  return (
    <article className="tax-invoice">
      <h1>Tax Invoice</h1>
      <table className="ti-head">
        <colgroup>
          <col style={{ width: '50%' }} />
          <col style={{ width: '25%' }} />
          <col style={{ width: '25%' }} />
        </colgroup>
        <tbody>
          <tr>
            <td rowSpan={3} className="party-block">
              <div className="seller">
                <span className="seller-logo">{initials}</span>
                <div>
                  <b>{company.name}</b>
                  {company.address.map((l) => (
                    <div key={l}>{l}</div>
                  ))}
                  {company.gstin && <div>GSTIN/UIN: {company.gstin}</div>}
                  <div>
                    State Name : {company.state}
                    {stateCode(company.gstin) && `, Code : ${stateCode(company.gstin)}`}
                    {company.pincode && ` · ${company.pincode}`}
                  </div>
                </div>
              </div>
            </td>
            <td>
              <div className="split">
                <span>
                  Invoice No.
                  <b>{d.number}</b>
                </span>
                <span>e-Way Bill No.</span>
              </div>
            </td>
            <td>
              Dated
              <b>{dmy(d.date)}</b>
            </td>
          </tr>
          <tr>
            <td>Delivery Note</td>
            <td>
              Mode/Terms of Payment
              <b>{d.terms}</b>
            </td>
          </tr>
          <tr>
            <td>Supplier&apos;s Ref.</td>
            <td>Other Reference(s)</td>
          </tr>
          <tr>
            <td rowSpan={3} className="party-block">
              Consignee (Ship to)
              <PartyLines party={d.buyer} />
            </td>
            <td>
              Buyer&apos;s Order No.
              <b>{d.orderRef}</b>
            </td>
            <td>Dated</td>
          </tr>
          <tr>
            <td>Dispatch Doc No.</td>
            <td>Delivery Note Date</td>
          </tr>
          <tr>
            <td>
              Despatched through
              <b>{d.shippedBy}</b>
            </td>
            <td>
              Destination
              <b>{d.destination}</b>
            </td>
          </tr>
          <tr>
            <td rowSpan={2} className="party-block">
              Buyer (Bill to)
              <PartyLines party={d.buyer} />
            </td>
            <td>Bill of Lading/LR-RR No.</td>
            <td>Motor Vehicle No.</td>
          </tr>
          <tr>
            <td colSpan={2} className="tall">
              Terms of Delivery
            </td>
          </tr>
        </tbody>
      </table>

      <table className="ti-items">
        <thead>
          <tr>
            <th className="c-sno">S.No.</th>
            <th>Description of Goods</th>
            <th>HSN/SAC</th>
            <th>Part No</th>
            <th className="r">Quantity</th>
            <th className="r">Rate</th>
            <th>Per</th>
            <th className="r">Disc. %</th>
            <th className="r">Amount</th>
          </tr>
        </thead>
        <tbody>
          {d.items.map((it, i) => (
            <tr key={`${it.name}-${i}`}>
              <td className="c-sno">{i + 1}.</td>
              <td>
                <b>{it.name}</b>
                {it.batch && <small>Batch : {it.batch}</small>}
              </td>
              <td>{it.hsn}</td>
              <td />
              <td className="r">
                <b>
                  {it.qty} {it.unit}
                </b>
              </td>
              <td className="r">{formatMoney2(it.rate)}</td>
              <td>{it.unit}</td>
              <td className="r">{it.discount ? it.discount : ''}</td>
              <td className="r">{formatMoney2(it.amount)}</td>
            </tr>
          ))}
          <tr>
            <td />
            <td />
            <td />
            <td />
            <td />
            <td />
            <td />
            <td />
            <td className="r subtotal">{formatMoney2(taxable)}</td>
          </tr>
          {d.taxes.map((t) => (
            <tr key={t.ledger}>
              <td />
              <td className="r">
                <b>{t.ledger}</b>
              </td>
              <td />
              <td />
              <td />
              <td className="r">{t.rate != null ? `${t.rate} %` : ''}</td>
              <td />
              <td />
              <td className="r">{formatMoney2(t.amount)}</td>
            </tr>
          ))}
          <tr className="filler">
            <td />
            <td />
            <td />
            <td />
            <td />
            <td />
            <td />
            <td />
            <td />
          </tr>
          <tr className="total">
            <td />
            <td className="r">Total</td>
            <td />
            <td />
            <td className="r">
              <b>{totalQty}</b>
            </td>
            <td />
            <td />
            <td />
            <td className="r">
              <b>₹ {formatMoney2(total)}</b>
            </td>
          </tr>
        </tbody>
      </table>

      <div className="ti-words">
        <div>
          Amount Chargeable (in words)
          <b>{amountInWords(total)}</b>
        </div>
        <i>E. &amp; O.E</i>
      </div>

      <table className="ti-hsn">
        <thead>
          <tr>
            <th rowSpan={2}>HSN/SAC</th>
            <th rowSpan={2} className="r">
              Taxable Value
            </th>
            {kinds.map(([, label]) => (
              <th colSpan={2} key={label}>
                {label}
              </th>
            ))}
            <th rowSpan={2} className="r">
              Total Tax Amount
            </th>
          </tr>
          <tr>
            {kinds.map(([kind]) => [
              <th key={`${kind}-r`}>Rate</th>,
              <th key={`${kind}-a`} className="r">
                Amount
              </th>,
            ])}
          </tr>
        </thead>
        <tbody>
          {hsnRows.map((r) => (
            <tr key={r.hsn}>
              <td>{r.hsn}</td>
              <td className="r">{formatMoney2(r.value)}</td>
              {kinds.map(([kind]) => [
                <td key={`${kind}-r`}>{r.taxes[kind] ? `${r.taxes[kind].rate}%` : ''}</td>,
                <td key={`${kind}-a`} className="r">
                  {formatMoney2(r.taxes[kind]?.amount ?? 0)}
                </td>,
              ])}
              <td className="r">{formatMoney2(Object.values(r.taxes).reduce((s, t) => s + t.amount, 0))}</td>
            </tr>
          ))}
          <tr className="total">
            <td className="r">Total</td>
            <td className="r">{formatMoney2(taxable)}</td>
            {kinds.map(([kind]) => [
              <td key={`${kind}-r`} />,
              <td key={`${kind}-a`} className="r">
                {formatMoney2(d.taxes.filter((t) => t.kind === kind).reduce((s, t) => s + t.amount, 0))}
              </td>,
            ])}
            <td className="r">{formatMoney2(taxTotal)}</td>
          </tr>
        </tbody>
      </table>

      <div className="ti-tax-words">
        Tax Amount (in words) : <b>{amountInWords(taxTotal)}</b>
      </div>

      <PaymentsReceived invoice={invoice} asOf={data.asOf} />

      <div className="ti-foot">
        <div className="declaration">
          <u>Declaration</u>
          <p>We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.</p>
          {invoice?.status === 'overdue' && (
            <p className="overdue-note">
              Payment overdue by {invoice.overdueDays} days. Balance due: ₹ {formatMoney2(invoice.balance)}
            </p>
          )}
        </div>
        <div className="signatory">
          <b>for {company.name}</b>
          <span>Authorised Signatory</span>
        </div>
      </div>
      <p className="computer-generated">This is a Computer Generated Invoice</p>
    </article>
  );
}

/** The local date of an ISO time, as dd/mm/yyyy. */
function dmyOf(iso) {
  const d = iso ? new Date(iso) : new Date();
  return dmy(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
}

/**
 * The instalments paid against this invoice so far, and what is still owed. It is part of the document, so every
 * copy printed or sent shows the latest balance. Nothing is shown while nothing has been paid.
 */
function PaymentsReceived({ invoice, asOf }) {
  if (!invoice || !(invoice.paid > 0)) return null;
  const owing = invoice.balance > 0;
  return (
    <div className="ti-pay">
      <b>Payments received</b>
      <table>
        <colgroup>
          <col style={{ width: '16%' }} />
          <col style={{ width: '38%' }} />
          <col style={{ width: '26%' }} />
          <col style={{ width: '20%' }} />
        </colgroup>
        <thead>
          <tr>
            <th>Date</th>
            <th>Against</th>
            <th>Mode</th>
            <th className="r">Amount</th>
          </tr>
        </thead>
        <tbody>
          {invoice.payments.map((p, i) => (
            <tr key={`${p.number}-${i}`}>
              <td>{dmy(p.date)}</td>
              <td>
                {p.kind} {p.number}
              </td>
              <td>{p.mode}</td>
              <td className="r">{formatMoney2(p.amount)}</td>
            </tr>
          ))}
          {invoice.earlier > 0 && (
            <tr>
              <td />
              <td>Received earlier</td>
              <td />
              <td className="r">{formatMoney2(invoice.earlier)}</td>
            </tr>
          )}
          <tr className="sum">
            <td colSpan={3} className="r">
              Total received
            </td>
            <td className="r">{formatMoney2(invoice.paid)}</td>
          </tr>
          <tr className="sum due">
            <td colSpan={3} className="r">
              {owing ? 'Balance due' : 'Paid in full'} as on {dmyOf(asOf)}
            </td>
            <td className="r">₹ {formatMoney2(Math.max(0, invoice.balance))}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function PartyLines({ party }) {
  return (
    <div className="party-lines">
      <b>{party.name}</b>
      {party.address.map((l) => (
        <div key={l}>{l}</div>
      ))}
      {party.gstin && <div>GSTIN/UIN : {party.gstin}</div>}
      {party.state && (
        <div>
          State Name : {party.state}
          {party.gstin && `, Code : ${party.gstin.slice(0, 2)}`}
        </div>
      )}
      {party.placeOfSupply && <div>Place of Supply : {party.placeOfSupply}</div>}
    </div>
  );
}

// ------------------------------------------------------------ modal host

/** File name for the PDF chip: "ACME_TRADERS_invoice_INV-26-27-0254.pdf" */
export const pdfName = (party, number) =>
  `${party.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '').toUpperCase()}_invoice_${number.replace(/[^A-Za-z0-9-]+/g, '-')}.pdf`;

/**
 * Renders whichever pop-up is open.
 * modal = { type: 'WhatsApp' | 'SMS', doc } | { type: 'contacts', party } | { type: 'viewer', number }
 * Each may carry `back`: the modal to return to when it closes.
 */
export function SendModalHost({ modal, setModal, notify, invoices = [], onViewerClose }) {
  if (!modal) return null;
  const close = () => {
    if (modal.type === 'viewer' && !modal.back) onViewerClose?.();
    setModal(modal.back ?? null);
  };

  if (modal.type === 'WhatsApp' || modal.type === 'SMS') {
    return (
      <SendMessageModal
        key={`${modal.type}-${modal.doc.ref}`}
        channel={modal.type}
        doc={modal.doc}
        onClose={close}
        onSent={notify}
        onOpenContacts={() => setModal({ type: 'contacts', party: modal.doc.party, back: modal })}
        onOpenAttachment={modal.doc.viewNumber ? () => setModal({ type: 'viewer', number: modal.doc.viewNumber, back: modal }) : undefined}
      />
    );
  }
  if (modal.type === 'contacts') {
    return <ContactsModal key={modal.party} party={modal.party} onClose={close} onSaved={notify} />;
  }
  if (modal.type === 'viewer') {
    const inView = invoices.some((i) => i.number === modal.number);
    return <InvoiceViewer key={modal.number} invoices={inView ? invoices : []} initial={modal.number} onClose={close} />;
  }
  return null;
}
