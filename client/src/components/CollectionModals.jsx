import { useEffect, useMemo, useState } from 'react';
import { CalendarDays, Loader2, Mail, Phone } from 'lucide-react';
import { addFollowUp, formatAmount, formatRupees, getCustomerHistory, useWhatsAppEvents } from '../lib.js';
import DeliveryTicks, { hasDelivery } from './Ticks.jsx';
import { Pagination, SmsIcon, WhatsAppIcon } from './ui.jsx';
import { Modal, ModalHeader } from './SendModals.jsx';
import '../modals.css';

const isoToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// -------------------------------------------------------------- Add task

const TASK_BUCKETS = [
  { label: 'Current', test: (d) => d <= 0 },
  { label: '0-15 days', test: (d) => d >= 1 && d <= 15 },
  { label: '16-30 days', test: (d) => d >= 16 && d <= 30 },
  { label: '31-45 days', test: (d) => d >= 31 && d <= 45 },
  { label: '>45 days', test: (d) => d > 45 },
];

export function AddTaskModal({ customer, onClose, onAdded }) {
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState('');
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const ageing = useMemo(
    () => TASK_BUCKETS.map((b) => customer.bills.filter((bill) => b.test(bill.overdueDays)).reduce((s, bill) => s + bill.amount, 0)),
    [customer],
  );

  async function submit(e) {
    e.preventDefault();
    setTried(true);
    setError('');
    if (!date || !note.trim()) return;
    setSaving(true);
    try {
      await addFollowUp({ party: customer.party, dueDate: date, note: note.trim(), ptpAmount: amount ? Number(amount) : null });
      onAdded(`Task added for ${customer.party}`);
      onClose();
    } catch (err) {
      setError(err.message);
      setSaving(false);
    }
  }

  return (
    <Modal onClose={onClose} labelledBy="task-title" className="task-modal">
      <ModalHeader id="task-title" title="Add task" onClose={onClose} />
      <form onSubmit={submit} noValidate>
        <div className="soft-card task-summary">
          <div>
            <span>Company</span>
            <strong>{customer.party}</strong>
          </div>
          <div>
            <span>Total outstanding</span>
            <strong>{formatRupees(customer.totalDue)}</strong>
          </div>
          <div>
            <span>Overdue</span>
            <strong className="red">{formatRupees(customer.totalOverdue)}</strong>
          </div>
        </div>

        <div className="soft-card task-form">
          <div className="two-col first">
            <label className="input-label strong">
              Promise to pay (optional)
              <span className="prefixed">
                <span className="prefix">₹</span>
                <input
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, '').slice(0, 12))}
                  placeholder="Amount"
                />
              </span>
            </label>
            <div className="input-label strong">
              <span id="task-date-label">
                Date <b className="req">*</b>
              </span>
              <span className={`date-field${tried && !date ? ' invalid' : ''}`}>
                <input
                  type="date"
                  className={date ? 'has' : ''}
                  value={date}
                  min={isoToday()}
                  onChange={(e) => setDate(e.target.value)}
                  aria-labelledby="task-date-label"
                  aria-required="true"
                />
                {!date && <span className="date-ph">Select date</span>}
                <CalendarDays size={15} className="date-ico" />
              </span>
            </div>
          </div>

          <label className="input-label strong task-details">
            <span>
              Task details <b className="req">*</b>
            </span>
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="What needs to happen, e.g. collect the cheque from the owner"
              rows={3}
              maxLength={500}
              aria-required="true"
              aria-invalid={tried && !note.trim() ? 'true' : undefined}
            />
          </label>
          {tried && !note.trim() && <p className="task-error">Enter the task details</p>}
          {!date && <p className="task-error">Select date to send reminder and acknowledgement</p>}
          {error && <p className="task-error">{error}</p>}
        </div>

        <h3 className="section-title">Ageing Summary</h3>
        <div className="age-table">
          <table>
            <thead>
              <tr>
                {TASK_BUCKETS.map((b) => (
                  <th key={b.label}>{b.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr>
                {ageing.map((v, i) => (
                  <td key={TASK_BUCKETS[i].label}>{formatAmount(v)}</td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>

        <footer className="modal-foot end tight">
          <div className="foot-actions">
            <button type="button" className="btn-cancel" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn-primary" disabled={saving}>
              {saving && <Loader2 size={14} className="spin" />} Add task
            </button>
          </div>
        </footer>
      </form>
    </Modal>
  );
}

// ------------------------------------------------- Communication history

const TABS = [
  { id: 'all', label: 'All', test: () => true },
  { id: 'Email', label: 'Email', test: (e) => e.channel === 'Email' },
  { id: 'WhatsApp', label: 'WhatsApp', test: (e) => e.channel === 'WhatsApp' },
  { id: 'SMS', label: 'SMS', test: (e) => e.channel === 'SMS' },
  { id: 'Call', label: 'Calls', test: (e) => e.channel === 'Call' },
];
const PAGE_SIZE = 20;
const KIND_TITLE = { reminder: 'Reminder', invoice: 'Invoice', receipt: 'Receipt', ledger: 'Ledger' };
const KIND_KEY = { reminder: 'paymentReminder', invoice: 'invoice', receipt: 'receipt', ledger: 'ledger' };
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function describe(e) {
  const phones = (e.to ?? []).map((t) => t.replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '')).join(', ');
  if (e.channel === 'Call') {
    const type = e.ai ? 'Manual AI Call' : 'Manual call';
    return { type, text: `${e.ai ? 'Manual AI Call' : 'Manual Call'} ${phones ? `sent to ${phones}` : 'logged'}` };
  }
  const kind = e.kind ?? 'reminder';
  return {
    type: `${e.channel} ${KIND_TITLE[kind] ?? 'Reminder'}`,
    text: `${e.source === 'auto' ? 'Auto' : 'Manual'} ${e.channel} ${KIND_KEY[kind] ?? 'paymentReminder'} sent${phones ? ` to ${phones}` : ''}`,
  };
}

function ChannelBadge({ channel }) {
  if (channel === 'WhatsApp')
    return (
      <span className="ch-badge wa">
        <WhatsAppIcon size={18} />
      </span>
    );
  if (channel === 'Call')
    return (
      <span className="ch-badge call">
        <Phone size={16} />
      </span>
    );
  if (channel === 'Email')
    return (
      <span className="ch-badge mail">
        <Mail size={16} />
      </span>
    );
  return (
    <span className="ch-badge sms">
      <SmsIcon size={20} />
    </span>
  );
}

function formatClock(d) {
  const h = d.getHours();
  const pad = (n) => String(n).padStart(2, '0');
  return `${h % 12 || 12}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${h < 12 ? 'am' : 'pm'}`;
}

export function HistoryModal({ party, onClose }) {
  const [state, setState] = useState({ data: null, error: null });
  const [tab, setTab] = useState('all');
  const [page, setPage] = useState(1);

  const [version, setVersion] = useState(0);
  useWhatsAppEvents((e) => e.party === party && setVersion((v) => v + 1)); // ticks move on while it is open

  useEffect(() => {
    let alive = true;
    getCustomerHistory(party)
      .then((data) => alive && setState({ data, error: null }))
      .catch((error) => alive && setState((s) => (s.data ? s : { data: null, error })));
    return () => {
      alive = false;
    };
  }, [party, version]);

  const entries = state.data?.entries ?? [];
  const counts = useMemo(() => Object.fromEntries(TABS.map((t) => [t.id, entries.filter(t.test).length])), [entries]);
  const rows = useMemo(() => entries.filter(TABS.find((t) => t.id === tab).test), [entries, tab]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const current = Math.min(page, pages);
  const shown = rows.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);

  useEffect(() => setPage(1), [tab]);

  return (
    <Modal onClose={onClose} labelledBy="history-title" className="history-modal">
      <ModalHeader id="history-title" title="Communication history" onClose={onClose} />
      <p className="sr-only">{party}</p>

      <div className="history-tabs" role="tablist" aria-label={`Communication history of ${party}`}>
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)}>
            {t.label} <span>{counts[t.id]}</span>
          </button>
        ))}
      </div>

      {state.error && <div className="form-error">{state.error.message}</div>}
      {!state.data && !state.error && (
        <div className="muted-row center">
          <Loader2 size={15} className="spin" /> Loading history…
        </div>
      )}
      {state.data && (
        <div className="history-card">
          <div className="history-scroll">
            <table>
              <thead>
                <tr>
                  <th>Type</th>
                  <th>Message</th>
                  <th>Time</th>
                  <th>Account manager</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((e) => {
                  const { type, text } = describe(e);
                  const at = new Date(e.sentAt);
                  return (
                    <tr key={e.id}>
                      <td>
                        <span className="type-cell">
                          <ChannelBadge channel={e.channel} />
                          {type}
                        </span>
                      </td>
                      <td className="msg">{text}</td>
                      <td>
                        <strong>{formatClock(at)}</strong>
                        <small>
                          {DAYS[at.getDay()]}, {at.getDate()} {MONTHS[at.getMonth()]} {at.getFullYear()}
                        </small>
                      </td>
                      <td className="mgr">{state.data.manager}</td>
                      <td>
                        {hasDelivery(e) ? <DeliveryTicks entry={e} /> : <span className="status-pill">{String(e.status || 'sent').toLowerCase()}</span>}
                      </td>
                    </tr>
                  );
                })}
                {!shown.length && (
                  <tr>
                    <td colSpan={5} className="no-rows">
                      Nothing in this category yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="history-foot">
            <span>{rows.length ? `Showing ${(current - 1) * PAGE_SIZE + 1}–${Math.min(current * PAGE_SIZE, rows.length)} of ${rows.length}` : 'Showing 0 of 0'}</span>
            {pages > 1 && <Pagination page={current} pages={pages} onPage={(p) => setPage(Math.min(pages, Math.max(1, p)))} span={Math.min(pages, 8)} />}
          </div>
        </div>
      )}
    </Modal>
  );
}
