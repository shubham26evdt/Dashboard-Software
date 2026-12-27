import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, ChevronRight, ClipboardPen, Inbox, Loader2, PencilLine, Plus, Search, Share2, Trash2 } from 'lucide-react';
import { confirmDeleteEntry, formatAmount, formatDay, formatMoney2, formatRupees, formatTallyDay, getEntries, getInvoices, navigate, sortRows, useLiveData, useToast } from '../lib.js';
import { ENTRY_KINDS, STATUS_LABEL } from '../entries/config.js';
import { SelectBox, SortTh, Toast, WhatsAppIcon } from '../components/ui.jsx';
import ShareMenu from '../components/ShareMenu.jsx';
import ShareInvoiceModal from '../components/ShareInvoiceModal.jsx';
import Instalments from '../components/Instalments.jsx';
import EntryForm from '../components/EntryForm.jsx';
import ReceiptForm from '../components/ReceiptForm.jsx';
import LedgerForm from '../components/LedgerForm.jsx';
import InvoicePage from '../entries/InvoicePage.jsx';
import Fab from '../components/Fab.jsx';
import '../sales.css';
import '../entries.css';

const PAGE = 10;

// ---------------------------------------------------------------- shared

/**
 * Loads the entries of one kind (and reloads when they change) and owns the create / edit dialog.
 * Put `host` somewhere in the page; call `create()` or `edit(entry)` to open it.
 */
export function useEntryList(kind, notify) {
  const { data, error, reload } = useLiveData(() => getEntries(kind));
  const [form, setForm] = useState(null);
  const queue = useRef([]);
  // Stable, so a refresh of the list behind the dialog does not make it grab the keyboard focus again.
  const dismiss = useCallback(() => {
    queue.current = [];
    setForm(null);
  }, []);

  const Form = kind === 'ledger' ? LedgerForm : kind === 'invoice' ? InvoicePage : EntryForm;
  const host = form ? (
    <Form
      key={form.key}
      kind={kind}
      entry={form.entry}
      preset={form.preset}
      onClose={dismiss}
      onChanged={reload}
      onSaved={(message, tone) => {
        reload();
        notify(message, tone);
        const next = queue.current.shift();
        setForm(next ? { key: `${next.note}-${Date.now()}`, preset: next } : null);
      }}
    />
  ) : null;

  return {
    entries: data?.entries ?? null,
    error,
    reload,
    host,
    create: (preset) => setForm({ key: `new-${Date.now()}`, preset }),
    edit: (entry) => setForm({ key: entry.id, entry }),
    /** Opens the form for the first preset and the next ones, one after another, as each is saved. */
    createEach: (presets) => {
      const [first, ...rest] = presets;
      queue.current = rest;
      setForm({ key: `new-${Date.now()}`, preset: first });
    },
  };
}

/** Not synced / To review / Posted / ... With `entry`, hovering shows what TallyPrime said. */
export function Chip({ status, entry }) {
  let title;
  if (entry?.tallyError && status === 'error') title = `TallyPrime refused: ${entry.tallyError}`;
  else if (entry?.tallyError && status !== 'posted') title = `Not in TallyPrime yet: ${entry.tallyError}`;
  else if (status === 'posted') title = 'In TallyPrime';
  return (
    <span className={`en-chip ${status}`} title={title}>
      {STATUS_LABEL[status] ?? status}
    </span>
  );
}

const shareText = (entry, cfg) =>
  [
    `${cfg.label}${entry.number ? ` ${entry.number}` : ''}`,
    entry.party,
    `Amount: ${formatRupees(entry.amount)}`,
    `Date: ${formatTallyDay(entry.date)}`,
    entry.narration,
  ]
    .filter(Boolean)
    .join('\n');

function ShareButton({ entry, kind, notify }) {
  const cfg = ENTRY_KINDS[kind];
  return <ShareMenu text={shareText(entry, cfg)} label={`Share ${cfg.label.toLowerCase()} for ${entry.party}`} notify={notify} />;
}

/** A row that opens its entry when clicked or when Enter is pressed. */
export function Row({ onOpen, label, children }) {
  return (
    <tr
      className="en-row"
      tabIndex={0}
      aria-label={label}
      onClick={(e) => !e.target.closest('button, a, input, label, [role="menu"]') && onOpen()}
      onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && onOpen()}
    >
      {children}
    </tr>
  );
}

export function Loading({ error, what }) {
  return <div className="loading-card">{error ? error.message : <><Loader2 className="spin" size={16} /> Loading {what}…</>}</div>;
}

function Pager({ page, pages, onPage }) {
  return (
    <div className="en-pager">
      <button type="button" onClick={() => onPage(page - 1)} disabled={page <= 1}>
        Previous
      </button>
      <button type="button" onClick={() => onPage(page + 1)} disabled={page >= pages}>
        Next
      </button>
    </div>
  );
}

function SearchBox({ value, onChange, placeholder, className = '' }) {
  return (
    <label className={`sl-search ${className}`}>
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder} />
      <Search size={18} strokeWidth={2.6} />
    </label>
  );
}

// -------------------------------------------------------------- invoices

/** "Created Invoice": invoices entered in the dashboard. Shown on Sales > Invoices and on Create Entries > Invoice. */
export function InvoiceEntriesTable({ list, filters, notify }) {
  const { entries, error, edit } = list;
  const [sharing, setSharing] = useState(null); // the invoice whose "Share Invoice" window is open
  const stopSharing = useCallback(() => setSharing(null), []);
  // What TallyPrime says about each one: what is still owed, and what has been paid in parts so far.
  const { data: tally } = useLiveData(getInvoices);
  const inTally = useMemo(() => new Map((tally?.invoices ?? []).map((i) => [i.number, i])), [tally]);
  const rows = useMemo(() => {
    if (!entries) return [];
    const q = filters.query.trim().toLowerCase();
    const within = (iso, { from, to }) => (!from || (iso && iso >= from)) && (!to || (iso && iso <= to));
    return entries.filter(
      (e) =>
        (!q || e.party.toLowerCase().includes(q)) &&
        within(e.date, filters.invoiceDate) &&
        within(e.details.dueDate, filters.dueDate) &&
        (!filters.group || e.details.group === filters.group),
    );
  }, [entries, filters]);

  if (!entries) return <Loading error={error} what="invoices" />;
  return (
    <div className="sl-table-wrap">
      <table className="sl-table en-table">
        <thead>
          <tr>
            <th>Date</th>
            <th>Inv. no.</th>
            <th>Customer name</th>
            <th>Amount</th>
            <th>Balance due</th>
            <th>Created by</th>
            <th>Status</th>
            <th>Share</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((e) => (
            <Row key={e.id} onOpen={() => edit(e)} label={`Edit invoice for ${e.party}`}>
              <td>{formatTallyDay(e.date)}</td>
              <td>{e.number}</td>
              <td className="wrap">
                <button type="button" className="en-link plain" onClick={() => edit(e)}>
                  {e.party}
                </button>
              </td>
              <td>{formatAmount(e.amount)}</td>
              <td>
                {inTally.get(e.number) ? (
                  <>
                    {formatAmount(inTally.get(e.number).balance)}
                    <Instalments invoice={inTally.get(e.number)} />
                  </>
                ) : (
                  <span className="muted">—</span>
                )}
              </td>
              <td>{e.createdBy}</td>
              <td>
                <Chip status={e.status} entry={e} />
              </td>
              <td>
                <button type="button" className="en-share" onClick={() => setSharing(e)} aria-haspopup="dialog" aria-label={`Share invoice for ${e.party}`}>
                  <Share2 size={15} /> Share
                </button>
              </td>
              <td>
                <button type="button" className="en-einvoice" onClick={() => notify('E-invoicing needs a GST portal login, which is not set up here yet.', 'red')}>
                  Create E-Invoice
                </button>
              </td>
            </Row>
          ))}
          {!rows.length && (
            <tr>
              <td colSpan={9} className="empty">
                {entries.length ? 'No invoices match these filters.' : 'No invoices have been created in the dashboard yet. Use “Create Invoice”.'}
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {sharing && <ShareInvoiceModal entry={sharing} onClose={stopSharing} notify={notify} />}
    </div>
  );
}

// ---------------------------------------------------------- sales orders

export function SalesOrders() {
  const [toast, notify] = useToast();
  const list = useEntryList('sales-order', notify);
  const [page, setPage] = useState(1);
  const { entries, error, edit } = list;
  const pages = Math.max(1, Math.ceil((entries?.length ?? 0) / PAGE));
  const shown = (entries ?? []).slice((page - 1) * PAGE, page * PAGE);

  useEffect(() => setPage((p) => Math.min(p, pages)), [pages]);

  return (
    <div className="page sales-page en-sales">
      <div className="sl-tabs-row">
        <div className="sl-tabs" role="tablist">
          <button type="button" role="tab" aria-selected="true" className="on">
            Created Sales Order
          </button>
        </div>
        <div className="sl-actions">
          <button type="button" className="sl-btn-navy" onClick={() => list.create()}>
            Create Sales Order
          </button>
        </div>
      </div>

      {!entries ? (
        <Loading error={error} what="sales orders" />
      ) : (
        <>
          <div className="sl-table-wrap">
            <table className="sl-table en-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Inv. no.</th>
                  <th>Customer name</th>
                  <th>Amount</th>
                  <th>Created by</th>
                  <th>Status</th>
                  <th>Share</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((e) => (
                  <Row key={e.id} onOpen={() => edit(e)} label={`Edit sales order for ${e.party}`}>
                    <td>{formatTallyDay(e.date)}</td>
                    <td>{e.number}</td>
                    <td className="wrap">
                      <button type="button" className="en-link plain" onClick={() => edit(e)}>
                        {e.party}
                      </button>
                    </td>
                    <td>{formatAmount(e.amount)}</td>
                    <td>{e.createdBy}</td>
                    <td>
                      <Chip status={e.status} entry={e} />
                    </td>
                    <td>
                      <ShareButton entry={e} kind="sales-order" notify={notify} />
                    </td>
                  </Row>
                ))}
                {!shown.length && (
                  <tr>
                    <td colSpan={7} className="empty">
                      No sales orders yet. Use “Create Sales Order”.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <Pager page={page} pages={pages} onPage={setPage} />
        </>
      )}
      {list.host}
      <Fab />
      <Toast toast={toast} />
    </div>
  );
}

// --------------------------------------------------------------- ledgers

export function EntryLedgers() {
  const [toast, notify] = useToast();
  const list = useEntryList('ledger', notify);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState({ key: 'date', dir: 'desc' });
  const { entries, error, edit } = list;

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = (entries ?? []).filter((e) => !q || e.party.toLowerCase().includes(q) || (e.details.group ?? '').toLowerCase().includes(q));
    return sortRows(filtered, sort);
  }, [entries, query, sort]);

  return (
    <div className="page sales-page en-ledgers">
      <div className="en-topbar">
        <SearchBox value={query} onChange={setQuery} placeholder="Search Customer or Ledger" className="en-search" />
        <button type="button" className="en-btn-blue" onClick={() => list.create()}>
          Create Ledger
        </button>
      </div>
      <h1 className="en-title-caps">LEDGER</h1>

      {!entries ? (
        <Loading error={error} what="ledgers" />
      ) : (
        <div className="sl-table-wrap">
          <table className="sl-table en-table roomy">
            <thead>
              <tr>
                <SortTh label="Date" sortKey="date" sort={sort} onSort={setSort} />
                <th>Name</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => (
                <Row key={e.id} onOpen={() => edit(e)} label={`Edit ledger ${e.party}`}>
                  <td>{formatTallyDay(e.date)}</td>
                  <td className="wrap">
                    <button type="button" className="en-link plain" onClick={() => edit(e)}>
                      {e.party}
                    </button>
                    {e.details.group && <small className="en-sub">{e.details.group}</small>}
                  </td>
                  <td>
                    <span className={`en-plain ${e.status}`}>{STATUS_LABEL[e.status]}</span>
                  </td>
                </Row>
              ))}
              {!rows.length && (
                <tr>
                  <td colSpan={3} className="empty">
                    {entries.length ? `No ledgers match “${query}”.` : 'No ledgers have been created yet. Use “Create Ledger”.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {list.host}
      <Fab />
      <Toast toast={toast} />
    </div>
  );
}

// -------------------------------------------------------------- receipts

/**
 * `params`: "#/entries/receipts?party=...&invoice=..." (from "Record payment" on an invoice) opens the receipt
 * screen with that customer and invoice already chosen, for the next instalment.
 */
export function EntryReceipts({ params }) {
  const [toast, notify] = useToast();
  const { entries, error, reload } = useEntryList('receipts', notify);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState({ key: 'date', dir: 'desc' });
  const invoice = params?.get('invoice') ?? '';
  // the receipt screen, in place of the list: {} new, { entry } to edit, { preset } for an invoice being paid
  const [form, setForm] = useState(() => (invoice ? { preset: { party: params.get('party') ?? '', invoice } } : null));
  const edit = (entry) => setForm({ entry });
  const leave = () => {
    setForm(null);
    if (invoice) navigate('entries/receipts'); // so a refresh does not open it again
  };

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sortRows((entries ?? []).filter((e) => !q || e.party.toLowerCase().includes(q)), sort);
  }, [entries, query, sort]);

  async function remove(entry) {
    try {
      if (!(await confirmDeleteEntry(entry, `receipt from ${entry.party}`))) return;
      reload();
      notify('Receipt deleted');
    } catch (err) {
      notify(`Could not delete: ${err.message}`, 'red');
    }
  }

  if (form) {
    return (
      <div className="page sales-page en-receipts">
        <ReceiptForm
          key={form.entry?.id ?? 'new'}
          entry={form.entry}
          preset={form.preset}
          onCancel={leave}
          onChanged={reload}
          onSaved={(message, tone) => {
            reload();
            notify(message, tone);
            leave();
          }}
        />
        <Fab />
        <Toast toast={toast} />
      </div>
    );
  }

  return (
    <div className="page sales-page en-receipts">
      <div className="en-receipts-head">
        <h1 className="en-title-light">Receipts</h1>
        <button type="button" className="en-btn-blue" onClick={() => setForm({})}>
          Create Receipt
        </button>
      </div>
      <div className="en-receipts-filters">
        <SearchBox value={query} onChange={setQuery} placeholder="Search Company" className="en-search" />
        <button type="button" className="en-btn-ghost" onClick={() => { setQuery(''); setSort({ key: 'date', dir: 'desc' }); }}>
          Clear Filters
        </button>
      </div>

      {!entries ? (
        <Loading error={error} what="receipts" />
      ) : (
        <div className="sl-table-wrap">
          <table className="sl-table en-table roomy">
            <thead>
              <tr>
                <SortTh label="Customer" sortKey="party" sort={sort} onSort={setSort} defaultDir="asc" className="en-first" />
                <th>Voucher number</th>
                <SortTh label="Date" sortKey="date" sort={sort} onSort={setSort} />
                <SortTh label="Amount" sortKey="amount" sort={sort} onSort={setSort} />
                <th>Invoices</th>
                <th>Status</th>
                <th>Action</th>
                <th>Share</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => (
                <Row key={e.id} onOpen={() => edit(e)} label={`Edit receipt from ${e.party}`}>
                  <td className="wrap en-first">
                    <button type="button" className="en-link" onClick={() => edit(e)}>
                      {e.party}
                    </button>
                  </td>
                  <td>{e.number}</td>
                  <td>{formatTallyDay(e.date)}</td>
                  <td>{formatAmount(e.amount)}</td>
                  <td>{(e.details.invoices ?? []).length}</td>
                  <td>
                    <Chip status={e.status} entry={e} />
                    {e.details.regular === false && <small className="en-sub">Optional voucher</small>}
                  </td>
                  <td>
                    <span className="en-actions">
                      <button type="button" onClick={() => edit(e)} aria-label={`Edit receipt from ${e.party}`} title="Edit">
                        <ClipboardPen size={20} />
                      </button>
                      <button type="button" onClick={() => remove(e)} aria-label={`Delete receipt from ${e.party}`} title="Delete">
                        <Trash2 size={18} />
                      </button>
                    </span>
                  </td>
                  <td>
                    <ShareButton entry={e} kind="receipts" notify={notify} />
                  </td>
                </Row>
              ))}
              {!rows.length && (
                <tr>
                  <td colSpan={8} className="empty">
                    {entries.length ? `No receipts match “${query}”.` : 'No receipts have been created yet. Use “Create Receipt”.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      <Fab />
      <Toast toast={toast} />
    </div>
  );
}

// ------------------------------------------------- purchase bills (AP inbox)

const AP_TABS = [
  { id: 'review', label: 'To review' },
  { id: 'approved', label: 'Approved' },
  { id: 'posted', label: 'Posted' },
  { id: 'error', label: 'Error' },
];
const CHANNEL_LABEL = { upload: 'Upload', whatsapp: 'WhatsApp', manual: 'Manual' };
const dmy = (iso) => (iso ? iso.split('-').reverse().join('-') : '—');

export function SourceIcon({ channel }) {
  const icon = channel === 'whatsapp' ? <WhatsAppIcon size={17} /> : channel === 'upload' ? <ArrowUp size={16} /> : <PencilLine size={16} />;
  return (
    <span className={`ap-src ${channel}`} title={CHANNEL_LABEL[channel]}>
      {icon}
    </span>
  );
}

export function PurchaseBillsInbox() {
  const [toast, notify] = useToast();
  const list = useEntryList('purchase-bills', notify);
  const [tab, setTab] = useState('review');
  const [channel, setChannel] = useState('');
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef(null);
  const { entries, error, edit } = list;

  const counts = useMemo(() => {
    const c = { review: 0, approved: 0, posted: 0, error: 0 };
    for (const e of entries ?? []) if (e.status in c) c[e.status] += 1;
    return c;
  }, [entries]);
  const rows = useMemo(() => (entries ?? []).filter((e) => e.status === tab && (!channel || e.channel === channel)), [entries, tab, channel]);

  /** The files are not stored or read: each name becomes a note on a new bill that you then fill in. */
  function takeFiles(files) {
    const names = [...files].map((f) => f.name).slice(0, 20);
    if (!names.length) return;
    list.createEach(
      names.map((name, i) => ({
        channel: 'upload',
        values: { narration: `Bill file: ${name}` },
        note: `File ${i + 1} of ${names.length}: ${name}. Only the file name is kept; type in the details from the bill.`,
      })),
    );
  }

  return (
    <div className="en-page ap-page">
      <header className="en-head">
        <h1>
          AP Inbox <span className="en-pill blue">{counts.review} to review</span>
        </h1>
        <button type="button" className="en-create" onClick={() => list.create()}>
          <Plus size={16} strokeWidth={2.6} /> Create Bill
        </button>
      </header>

      <div className="en-body">
        <div className="ap-intake">
          <div className="ap-card disabled" aria-disabled="true">
            <span className="ap-card-ico wa">WA</span>
            <div>
              <strong>WhatsApp forward</strong>
              <small>Not connected yet. It needs a WhatsApp Business number.</small>
            </div>
          </div>
          <div
            className={`ap-card upload${dragging ? ' drag' : ''}`}
            role="button"
            tabIndex={0}
            onClick={() => fileInput.current?.click()}
            onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), fileInput.current?.click())}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              takeFiles(e.dataTransfer.files);
            }}
          >
            <span className="ap-card-ico">
              <ArrowUp size={18} />
            </span>
            <div>
              <strong>Upload PDF / image</strong>
              <small>Drag &amp; drop or browse · multiple files</small>
            </div>
            <input
              ref={fileInput}
              type="file"
              multiple
              accept=".pdf,image/*"
              hidden
              onChange={(e) => {
                takeFiles(e.target.files);
                e.target.value = '';
              }}
            />
          </div>
        </div>

        <div className="ap-tabs">
          {AP_TABS.map((t) => (
            <button key={t.id} type="button" className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)}>
              {t.label} · {counts[t.id]}
            </button>
          ))}
          <SelectBox
            className="ap-channel"
            value={channel}
            onChange={setChannel}
            placeholder="All channels"
            ariaLabel="Channel"
            options={Object.entries(CHANNEL_LABEL).map(([value, label]) => ({ value, label }))}
          />
        </div>

        {!entries ? (
          <Loading error={error} what="bills" />
        ) : (
          <div className="en-card">
            <table className="en-ctable">
              <thead>
                <tr>
                  <th>Src</th>
                  <th>Vendor</th>
                  <th>Amount</th>
                  <th>Captured</th>
                  <th>Status</th>
                  <th>Share</th>
                  <th aria-label="Open" />
                </tr>
              </thead>
              <tbody>
                {rows.map((e) => (
                  <Row key={e.id} onOpen={() => edit(e)} label={`${e.status === 'review' ? 'Review' : 'Open'} bill from ${e.party}`}>
                    <td>
                      <SourceIcon channel={e.channel} />
                    </td>
                    <td>
                      <strong className="ap-vendor">{e.party}</strong>
                      {e.details.gstin && <small className="ap-gstin">{e.details.gstin}</small>}
                    </td>
                    <td className="ap-amount">{formatRupees(e.amount)}</td>
                    <td className="ap-date">{dmy(e.date)}</td>
                    <td>
                      <Chip status={e.status} entry={e} />
                    </td>
                    <td>{e.status === 'approved' ? <ShareButton entry={e} kind="purchase-bills" notify={notify} /> : <span className="muted">—</span>}</td>
                    <td className="ap-open">
                      <button type="button" onClick={() => edit(e)}>
                        {e.status === 'review' ? 'Review' : 'View'} <ChevronRight size={14} />
                      </button>
                    </td>
                  </Row>
                ))}
                {!rows.length && (
                  <tr>
                    <td colSpan={7} className="en-empty-cell">
                      <EmptyState
                        text={
                          tab === 'review'
                            ? 'Nothing to review.'
                            : tab === 'approved'
                              ? 'No approved bills yet. Open a bill under “To review” and press Approve.'
                              : tab === 'posted'
                                ? 'No bills have been sent to TallyPrime yet. Approving a bill sends it.'
                                : 'No bills have failed.'
                        }
                      />
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {list.host}
      <Fab />
      <Toast toast={toast} />
    </div>
  );
}

// ------------------------------------------------------ card-style lists

export function EmptyState({ text }) {
  return (
    <div className="en-empty">
      <Inbox size={46} strokeWidth={1.4} />
      <span>{text}</span>
    </div>
  );
}

const money = (e) => formatRupees(e.amount);
const day = (e) => formatDay(e.date);
const status = (e) => <Chip status={e.status} entry={e} />;

/** Column sets for the pages that are a header, a "Create ..." button and a card with a table. */
const CARD_PAGES = {
  'purchase-order': {
    title: 'Purchase Orders',
    create: 'Create New Purchase Order',
    empty: 'No purchase orders yet',
    columns: [
      { label: 'VENDOR', cell: (e) => <strong className="en-name">{e.party}</strong> },
      { label: 'AMOUNT', cell: money },
      { label: 'CAPTURED', cell: day },
      { label: 'STATUS', cell: status },
    ],
  },
  'debit-note': {
    title: 'Debit Notes',
    create: 'Create New Debit Note',
    empty: 'No debit notes yet',
    columns: [
      { label: 'VENDOR', cell: (e) => <strong className="en-name">{e.party}</strong> },
      { label: 'AMOUNT', cell: money },
      { label: 'CAPTURED', cell: day },
      { label: 'STATUS', cell: status },
      { label: 'SHARE', share: true },
    ],
  },
  'credit-note': {
    title: 'Credit Notes',
    create: 'Create New Credit Note',
    empty: 'No credit notes yet',
    columns: [
      { label: 'CUSTOMER', cell: (e) => <strong className="en-name">{e.party}</strong> },
      { label: 'AMOUNT', cell: money },
      { label: 'CAPTURED', cell: day },
      { label: 'STATUS', cell: status },
      { label: 'SHARE', share: true },
    ],
  },
  'delivery-note': {
    title: 'Delivery Notes',
    create: 'Create Delivery Note',
    empty: 'No delivery notes yet',
    columns: [
      { label: 'PARTY', cell: (e) => <strong className="en-name">{e.party}</strong> },
      { label: 'AMOUNT', cell: money },
      { label: 'DATE', cell: day },
      { label: 'STATUS', cell: status },
    ],
  },
  'receipt-note': {
    title: 'Receipt Notes',
    create: 'Create Receipt Note',
    empty: 'No receipt notes yet',
    columns: [
      { label: 'PARTY', cell: (e) => <strong className="en-name">{e.party}</strong> },
      { label: 'AMOUNT', cell: money },
      { label: 'DATE', cell: day },
      { label: 'STATUS', cell: status },
    ],
  },
  'stock-item': {
    title: 'Stock Items',
    create: 'Add Stock Item',
    empty: 'No stock items yet',
    pill: (entries) => {
      const n = entries.filter((e) => e.status === 'not_synced').length;
      return n ? `${n} not synced` : null;
    },
    columns: [
      {
        label: 'ITEM',
        cell: (e) => (
          <>
            <strong className="en-name">{e.party}</strong>
            <small className="en-mono">Qty</small>
          </>
        ),
      },
      {
        label: 'GROUP / CATEGORY',
        cell: (e) => (
          <>
            <span className="en-big">{e.details.group || '—'}</span>
            <small>{e.details.unit}</small>
          </>
        ),
      },
      { label: 'GST', cell: (e) => <span className="en-big">{e.details.gst ?? 0}%</span> },
      {
        label: 'OPENING STOCK',
        cell: (e) => (
          <>
            <strong className="en-name">{formatRupees(e.amount)}</strong>
            <small>{e.details.openingQty ?? 0} Qty</small>
          </>
        ),
      },
      { label: 'STATUS', cell: status },
    ],
  },
  contra: {
    title: 'Contra Entries',
    create: 'Create Contra Entry',
    empty: 'No contra entries yet',
    columns: [
      { label: 'MOVEMENT', cell: (e) => <strong className="en-name">{e.party}</strong> },
      { label: 'INSTRUMENT', cell: (e) => e.details.instrument || '—' },
      { label: 'AMOUNT', cell: money },
      { label: 'DATE', cell: day },
      { label: 'STATUS', cell: status },
    ],
  },
  'stock-journal': {
    title: 'Stock Journals',
    create: 'Create Stock Journal',
    empty: 'No stock journals yet',
    columns: [
      {
        label: 'SOURCE (CONSUMPTION)',
        cell: (e) => (
          <>
            <strong className="en-name">{e.details.source}</strong>
            {e.details.sourceQty ? <small>{e.details.sourceQty} Qty</small> : null}
          </>
        ),
      },
      {
        label: 'DESTINATION (PRODUCTION)',
        cell: (e) => (
          <>
            <strong className="en-name">{e.details.destination}</strong>
            {e.details.destQty ? <small>{e.details.destQty} Qty</small> : null}
          </>
        ),
      },
      { label: 'SOURCE / DESTINATION VALUE', cell: money },
      { label: 'DATE', cell: day },
      { label: 'STATUS', cell: status },
    ],
  },
  journals: {
    title: 'Journals',
    create: 'Create Journal',
    empty: 'No journals yet',
    columns: [
      { label: 'DATE', cell: day, muted: true },
      { label: 'VOUCHER TYPE', cell: () => 'Journal' },
      { label: 'DR LEDGER', cell: (e) => <strong className="en-name">{e.details.dr}</strong> },
      { label: 'CR LEDGER', cell: (e) => <strong className="en-name">{e.details.cr}</strong> },
      { label: 'AMOUNT', cell: (e) => `₹${formatMoney2(e.amount)}` },
      { label: 'STATUS', cell: status },
    ],
  },
};

export function CardEntries({ kind }) {
  const page = CARD_PAGES[kind];
  const [toast, notify] = useToast();
  const list = useEntryList(kind, notify);
  const { entries, error, edit } = list;
  const pill = entries && page.pill?.(entries);

  return (
    <div className="en-page">
      <header className="en-head">
        <h1>
          {page.title} {pill && <span className="en-pill amber">{pill}</span>}
        </h1>
        <button type="button" className="en-create" onClick={() => list.create()}>
          <Plus size={16} strokeWidth={2.6} /> {page.create}
        </button>
      </header>

      <div className="en-body">
        {!entries ? (
          <Loading error={error} what={page.title.toLowerCase()} />
        ) : (
          <div className="en-card">
            <table className="en-ctable">
              <thead>
                <tr>
                  {page.columns.map((c) => (
                    <th key={c.label}>{c.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {entries.map((e) => (
                  <Row key={e.id} onOpen={() => edit(e)} label={`Open ${ENTRY_KINDS[kind].label.toLowerCase()} ${e.party}`}>
                    {page.columns.map((c) => (
                      <td key={c.label} className={c.muted ? 'muted-cell' : undefined}>
                        {c.share ? <ShareButton entry={e} kind={kind} notify={notify} /> : c.cell(e)}
                      </td>
                    ))}
                  </Row>
                ))}
                {!entries.length && (
                  <tr>
                    <td colSpan={page.columns.length} className="en-empty-cell">
                      <EmptyState text={page.empty} />
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {list.host}
      <Fab />
      <Toast toast={toast} />
    </div>
  );
}
