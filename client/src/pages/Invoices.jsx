import { useEffect, useMemo, useState } from 'react';
import { Filter, Loader2, Search } from 'lucide-react';
import {
  formatAmount,
  formatTallyDay,
  getInvoices,
  invoiceLink,
  navigate,
  sendBulk,
  sortRows,
  useLiveData,
  useToast,
} from '../lib.js';
import { Caret, DateRange, MenuItem, Popover, SelectBox, SortTh, Toast, WhatsAppIcon } from '../components/ui.jsx';
import DeliveryTicks, { useWhatsAppTicks } from '../components/Ticks.jsx';
import { invoiceMessage, pdfName, SendModalHost } from '../components/SendModals.jsx';
import { downloadXlsx, printPdf } from '../exportFiles.js';
import { InvoiceEntriesTable, useEntryList } from './Entries.jsx';
import Fab from '../components/Fab.jsx';
import Instalments from '../components/Instalments.jsx';
import { useAuth } from '../auth.jsx';
import '../sales.css';

const STATUSES = [
  { id: 'overdue', label: 'Overdue' },
  { id: 'due', label: 'Due' },
  { id: 'paid', label: 'Paid' },
];
const PAGE = 50;
const EXPORT_HEAD = ['Date', 'Invoice no.', 'Customer', 'Group', 'Amount', 'Paid', 'Due date', 'Balance due', 'Status'];
const NUMERIC_COLUMNS = [4, 5, 7];

/** `initialTab`: Create Entries > Invoice opens on "Created Invoice"; Sales > Invoices opens on the Tally invoices. */
export default function Invoices({ params, initialTab = 'invoices' }) {
  const { data, error } = useLiveData(getInvoices);
  const [toast, showToast] = useToast();
  const ticksFor = useWhatsAppTicks();
  const created = useEntryList('invoice', showToast);
  const { can } = useAuth();
  const [tab, setTab] = useState(initialTab);
  const [query, setQuery] = useState(params.get('q') ?? '');
  const [invoiceDate, setInvoiceDate] = useState({ from: '', to: '' });
  const [dueDate, setDueDate] = useState({ from: '', to: '' });
  const [group, setGroup] = useState('');
  const [statuses, setStatuses] = useState(['overdue', 'due', 'paid']);
  const [sort, setSort] = useState({ key: 'date', dir: 'desc' });
  const [selected, setSelected] = useState(() => new Set());
  const [limit, setLimit] = useState(PAGE);
  const [sending, setSending] = useState(false);
  const [modal, setModal] = useState(null);
  const viewParam = params.get('view');

  // "#/sales/invoices?view=INV/26-27/0254" (the link sent in messages) opens the invoice viewer.
  useEffect(() => {
    if (viewParam && data?.invoices.some((i) => i.number === viewParam)) setModal({ type: 'viewer', number: viewParam });
  }, [viewParam, data]);

  const rows = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    const inRange = (iso, { from, to }) => (!from || (iso && iso >= from)) && (!to || (iso && iso <= to));
    const list = data.invoices.filter(
      (inv) =>
        (!q || inv.party.toLowerCase().includes(q)) &&
        inRange(inv.date, invoiceDate) &&
        inRange(inv.dueDate, dueDate) &&
        (!group || inv.group === group) &&
        statuses.includes(inv.status),
    );
    return sortRows(list, sort);
  }, [data, query, invoiceDate, dueDate, group, statuses, sort]);

  useEffect(() => setLimit(PAGE), [query, invoiceDate, dueDate, group, statuses, sort]);

  const shown = rows.slice(0, limit);
  const allSelected = shown.length > 0 && shown.every((r) => selected.has(r.number));

  function toggleAll() {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const r of shown) {
        if (allSelected) next.delete(r.number);
        else next.add(r.number);
      }
      return next;
    });
  }

  function toggleOne(number) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(number)) next.delete(number);
      else next.add(number);
      return next;
    });
  }

  function openSend(inv, channel) {
    setModal({
      type: channel,
      doc: {
        kind: 'invoice',
        party: inv.party,
        ref: inv.number,
        amount: inv.balance || inv.amount,
        attachment: pdfName(inv.party, inv.number),
        viewNumber: inv.number,
        message: (ch) => invoiceMessage({ number: inv.number, link: invoiceLink(inv.number), company: data.company, channel: ch }),
      },
    });
  }

  async function sendSelected() {
    let targets = rows.filter((r) => selected.has(r.number));
    if (!targets.length) {
      targets = rows.filter((r) => r.status !== 'paid');
      if (!targets.length) return showToast('Select the invoices to send first', 'red');
      if (!window.confirm(`No invoices are selected. Send all ${targets.length} unpaid invoices in this view on WhatsApp?`)) return;
    }
    setSending(true);
    try {
      const { sent } = await sendBulk({
        kind: 'invoice',
        items: targets.map((r) => ({ party: r.party, billRef: r.number, amount: r.balance || r.amount })),
      });
      showToast(`Sent ${sent} invoices on WhatsApp`);
      setSelected(new Set());
    } catch (err) {
      showToast(`Could not send invoices: ${err.message}`, 'red');
    } finally {
      setSending(false);
    }
  }

  /**
   * Export menu. Excel and PDF take the ticked invoices, or the whole current view (filters applied)
   * when none are ticked. "Export all invoices" takes every invoice, whatever the filters.
   */
  function exportInvoices(kind) {
    const ticked = rows.filter((r) => selected.has(r.number));
    const list = kind === 'all' ? sortRows(data.invoices, sort) : ticked.length ? ticked : rows;
    if (!list.length) return showToast('Nothing to export', 'red');
    const table = list.map((r) => [formatTallyDay(r.date), r.number, r.party, r.group, Number(r.amount) || 0, Number(r.paid) || 0, formatTallyDay(r.dueDate), Number(r.balance) || 0, statusText(r)]);
    const count = `${list.length} invoice${list.length === 1 ? '' : 's'}`;

    if (kind === 'pdf') {
      const total = (i) => formatAmount(table.reduce((n, r) => n + r[i], 0));
      const ok = printPdf({
        title: `Invoices - ${data.company}`,
        subtitle: `${count}  |  Amount ${total(4)}  |  Paid ${total(5)}  |  Balance due ${total(7)}`,
        head: EXPORT_HEAD,
        rows: table.map((r) => r.map((c, i) => (NUMERIC_COLUMNS.includes(i) ? formatAmount(c) : c))),
        numeric: NUMERIC_COLUMNS,
      });
      return showToast(ok ? `${count} ready: choose "Save as PDF" in the print window` : 'The browser blocked the PDF window. Allow pop-ups for this site and try again.', ok ? 'green' : 'red');
    }
    downloadXlsx(kind === 'all' ? 'all-invoices.xlsx' : 'invoices.xlsx', [EXPORT_HEAD, ...table], 'Invoices');
    showToast(`Exported ${count} to Excel`);
  }

  return (
    <div className="page sales-page">
      <div className="sl-filters">
        <label className="sl-search">
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by Debtor Name" aria-label="Search by debtor name" />
          <Search size={18} strokeWidth={2.6} />
        </label>
        <div className="sl-field">
          <span>Filter via Invoice Date:</span>
          <DateRange from={invoiceDate.from} to={invoiceDate.to} onChange={setInvoiceDate} label="Invoice date" />
        </div>
        <div className="sl-field">
          <span>Filter via Invoice Due Date:</span>
          <DateRange from={dueDate.from} to={dueDate.to} onChange={setDueDate} label="Invoice due date" />
        </div>
        <div className="sl-field">
          <span>Filter via Tally Groups</span>
          <SelectBox
            className="sl-select"
            value={group}
            onChange={setGroup}
            placeholder="Please select"
            ariaLabel="Tally group"
            options={(data?.groups ?? []).map((g) => ({ value: g, label: g }))}
          />
        </div>
      </div>

      <div className="sl-tabs-row">
        <div className="sl-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'invoices'} className={tab === 'invoices' ? 'on' : ''} onClick={() => setTab('invoices')}>
            Invoices
          </button>
          <button type="button" role="tab" aria-selected={tab === 'created'} className={`created${tab === 'created' ? ' on' : ''}`} onClick={() => setTab('created')}>
            Created Invoice <Filter size={16} />
          </button>
        </div>
        <div className="sl-actions">
          {tab === 'created' && can('create.invoice') && (
            <button type="button" className="sl-btn-navy" onClick={() => created.create()}>
              Create Invoice
            </button>
          )}
          {tab === 'invoices' && (
          <button type="button" className="sl-btn-navy" onClick={sendSelected} disabled={!data || sending}>
            {sending && <Loader2 size={15} className="spin" />} Send Bulk Invoices{selected.size ? ` (${selected.size})` : ''}
          </button>
          )}
          {tab === 'invoices' && (
          <Popover
            className="export-pop"
            trigger={({ toggle }) => (
              <button type="button" className="sl-btn-light sl-btn-export" onClick={toggle} disabled={!data} aria-haspopup="menu">
                Export
                <Caret />
              </button>
            )}
          >
            {(close) => (
              <>
                <MenuItem onClick={() => { close(); exportInvoices('excel'); }}>Excel</MenuItem>
                <MenuItem onClick={() => { close(); exportInvoices('pdf'); }}>PDF</MenuItem>
                <MenuItem onClick={() => { close(); exportInvoices('all'); }}>Export all invoices</MenuItem>
              </>
            )}
          </Popover>
          )}
        </div>
      </div>

      {tab === 'created' ? (
        <InvoiceEntriesTable list={created} filters={{ query, invoiceDate, dueDate, group }} notify={showToast} />
      ) : !data ? (
        <div className="loading-card">{error ? error.message : <><Loader2 className="spin" size={16} /> Loading invoices from TallyPrime…</>}</div>
      ) : (
        <div className="sl-table-wrap">
          <table className="sl-table">
            <thead>
              <tr>
                <th className="col-check">
                  <input type="checkbox" checked={allSelected} onChange={toggleAll} aria-label="Select all invoices" />
                </th>
                <SortTh label="Date" sortKey="date" sort={sort} onSort={setSort} />
                <th>Inv. no.</th>
                <th>Customer name</th>
                <SortTh label="Amount" sortKey="amount" sort={sort} onSort={setSort} />
                <SortTh label="Due date" sortKey="dueDate" sort={sort} onSort={setSort} />
                <SortTh label="Balance due" sortKey="balance" sort={sort} onSort={setSort} />
                <th>
                  <span className="th-filter">
                    Status
                    <Popover
                      align="left"
                      trigger={({ toggle }) => (
                        <button
                          type="button"
                          className={`funnel${statuses.length < STATUSES.length ? ' active' : ''}`}
                          onClick={toggle}
                          aria-label="Filter by status"
                        >
                          <FunnelIcon />
                        </button>
                      )}
                    >
                      {() =>
                        STATUSES.map((s) => (
                          <MenuItem
                            key={s.id}
                            checked={statuses.includes(s.id)}
                            onClick={() => setStatuses((prev) => (prev.includes(s.id) ? prev.filter((x) => x !== s.id) : [...prev, s.id]))}
                          >
                            {s.label}
                          </MenuItem>
                        ))
                      }
                    </Popover>
                  </span>
                </th>
                <th>Send invoice</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((inv) => (
                <tr key={inv.number} className={selected.has(inv.number) ? 'selected' : ''}>
                  <td className="col-check">
                    <input type="checkbox" checked={selected.has(inv.number)} onChange={() => toggleOne(inv.number)} aria-label={`Select invoice ${inv.number}`} />
                  </td>
                  <td>{formatTallyDay(inv.date)}</td>
                  <td>{inv.number}</td>
                  <td className="wrap">{inv.party}</td>
                  <td>{formatAmount(inv.amount)}</td>
                  <td>{formatTallyDay(inv.dueDate)}</td>
                  <td>
                    {formatAmount(inv.balance)}
                    <Instalments invoice={inv} />
                  </td>
                  <td>
                    <StatusBox invoice={inv} onOpen={() => setModal({ type: 'viewer', number: inv.number })} />
                  </td>
                  <td>
                    <SendIcons label={`invoice ${inv.number}`} onSend={(channel) => openSend(inv, channel)} sent={ticksFor('invoice', inv.party, inv.number)} />
                  </td>
                </tr>
              ))}
              {!shown.length && (
                <tr>
                  <td colSpan={9} className="empty">
                    No invoices match these filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          {rows.length > limit && (
            <button type="button" className="sl-more" onClick={() => setLimit((l) => l + PAGE)}>
              Show more ({rows.length - limit} remaining)
            </button>
          )}
        </div>
      )}

      <SendModalHost
        modal={modal}
        setModal={setModal}
        notify={showToast}
        invoices={rows}
        onViewerClose={() => viewParam && navigate('sales/invoices')}
      />
      {created.host}
      {tab === 'created' && <Fab />}
      <Toast toast={toast} />
    </div>
  );
}

function statusText(inv) {
  if (inv.status === 'paid') return 'Paid';
  if (inv.status === 'overdue') return `Overdue by ${inv.overdueDays} days`;
  return inv.overdueDays === 0 ? 'Due today' : `Due in ${-inv.overdueDays} days`;
}

function StatusBox({ invoice, onOpen }) {
  const [title, sub] =
    invoice.status === 'paid'
      ? ['Paid', 'in full']
      : invoice.status === 'overdue'
        ? ['Overdue', `by ${invoice.overdueDays} days`]
        : ['Due', invoice.overdueDays === 0 ? 'today' : `in ${-invoice.overdueDays} days`];
  return (
    <button type="button" className={`status-box ${invoice.status}`} onClick={onOpen} title={`View invoice ${invoice.number}`}>
      {title}
      <small>{sub}</small>
    </button>
  );
}

/** `sent`: the newest WhatsApp message sent from this row, shown as ticks next to the icon. */
export function SendIcons({ label, onSend, sent }) {
  return (
    <span className="send-icons">
      <button type="button" onClick={() => onSend('WhatsApp')} title="Send on WhatsApp" aria-label={`Send ${label} on WhatsApp`}>
        <WhatsAppIcon size={20} />
      </button>
      <DeliveryTicks entry={sent} />
    </span>
  );
}

function FunnelIcon() {
  return (
    <svg width="16" height="14" viewBox="0 0 16 14" aria-hidden="true">
      <path d="M1 1h14L9.5 7.5V13l-3-1.6V7.5z" fill="currentColor" />
    </svg>
  );
}
