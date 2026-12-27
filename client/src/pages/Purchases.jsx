import { useEffect, useMemo, useState } from 'react';
import { CircleHelp, FileSpreadsheet, FileText, Loader2, Search } from 'lucide-react';
import {
  formatAmount,
  formatRupees,
  formatTallyDay,
  getDebitNotes,
  getPayments,
  getPurchases,
  navigate,
  sortRows,
  useLiveData,
  useToast,
} from '../lib.js';
import { ColumnChart, Legend, SERIES } from '../components/charts.jsx';
import { DateRange, SelectBox, SortTh, Toast } from '../components/ui.jsx';
import ShareMenu from '../components/ShareMenu.jsx';
import Fab from '../components/Fab.jsx';
import { addDaysIso, isoToday } from '../entries/config.js';
import { downloadXlsx, printPdf } from '../exportFiles.js';
import '../sales.css';
import '../insights.css';
import '../purchases.css';

const PAGE = 50;
const PAGE_SMALL = 10;

const loading = (error, what) => (
  <div className="loading-card">{error ? error.message : <><Loader2 className="spin" size={16} /> Loading {what} from TallyPrime…</>}</div>
);

const within = (iso, { from, to }) => (!from || (iso && iso >= from)) && (!to || (iso && iso <= to));

// ------------------------------------------------------------------ Payables

const RANGES = [
  { value: '12', label: 'Past 12 months' },
  { value: '6', label: 'Past 6 months' },
  { value: '3', label: 'Past 3 months' },
];
const TIMELINE_COLORS = { overdue: '#dc4a2b', week: '#ee8a4c', month: '#f0b64a', later: '#3a9bb0' };

function Stat({ tone, label, value, children }) {
  return (
    <div className={`pay-stat ${tone}`}>
      <span className="pay-stat-label">{label}</span>
      <strong>{value}</strong>
      <small>{children}</small>
    </div>
  );
}

/** What is owed to suppliers: the headline numbers, AR vs AP by month, when bills fall due, and each supplier. */
export function Payables({ params }) {
  const { data, error } = useLiveData(getPurchases);
  const [toast, showToast] = useToast();
  const [range, setRange] = useState('6');
  const [query, setQuery] = useState(params.get('q') ?? '');
  const [sort, setSort] = useState({ key: 'payable', dir: 'desc' });
  const [limit, setLimit] = useState(PAGE);

  const rows = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    return sortRows(q ? data.vendors.filter((v) => v.party.toLowerCase().includes(q)) : data.vendors, sort);
  }, [data, query, sort]);

  useEffect(() => setLimit(PAGE), [query, sort]);

  function exportExcel() {
    if (!rows.length) return showToast('Nothing to export', 'red');
    downloadXlsx('payables.xlsx', [['Supplier', 'Open bills', 'Payable', 'Overdue', 'Oldest due date'], ...rows.map((v) => [v.party, v.bills, v.payable, v.overdue, formatTallyDay(v.oldestDue)])], 'Payables');
    showToast(`Exported ${rows.length} supplier${rows.length === 1 ? '' : 's'} to Excel`);
  }

  if (!data) {
    return (
      <div className="page pay-page">
        <h1 className="pay-title">Payables</h1>
        {loading(error, 'payables')}
      </div>
    );
  }

  const { totals, position, timeline } = data;
  const months = data.months.slice(-Number(range));
  const positive = position?.net >= 0; // no position: this person may not see receivables
  const max = Math.max(1, ...timeline.map((t) => t.amount));

  return (
    <div className="page pay-page">
      <h1 className="pay-title">Payables</h1>

      <div className="pay-stats">
        <Stat tone="blue" label="Total payables" value={formatRupees(totals.payable)}>
          <a href="#vendors" onClick={(e) => { e.preventDefault(); document.getElementById('vendors')?.scrollIntoView({ behavior: 'smooth' }); }}>
            Across {totals.vendors} vendor{totals.vendors === 1 ? '' : 's'}
          </a>
        </Stat>
        <Stat tone="green" label="Paid" value={formatRupees(totals.paid)}>
          {totals.settledBills ? `${totals.settledBills} bill${totals.settledBills === 1 ? '' : 's'} settled` : `${totals.payments} payment${totals.payments === 1 ? '' : 's'} made`}
        </Stat>
        <Stat tone="amber" label="Overdue" value={formatRupees(totals.overdue)}>
          {totals.overdueBills} bill{totals.overdueBills === 1 ? '' : 's'} overdue
        </Stat>
      </div>

      <div className="ix-grid analytics">
        {position && (
        <div className="ix-card ix-chart-card">
          <div className="ix-card-head">
            <h3>
              Cash-flow position · AR vs AP{' '}
              <span className="pay-help" title="Month-end balances, worked back from today's balances using your sales, receipts, purchases and payments.">
                <CircleHelp size={15} />
              </span>
            </h3>
            <SelectBox className="pay-range" value={range} onChange={setRange} ariaLabel="Period" options={RANGES} />
          </div>
          <Legend
            items={[
              { label: 'Receivables (AR)', color: SERIES.primary, value: formatRupees(position.receivables) },
              { label: 'Payables (AP)', color: SERIES.second, value: formatRupees(position.payables) },
            ]}
          />
          <ColumnChart
            data={months}
            series={[
              { key: 'receivables', label: 'Receivables (AR)', color: SERIES.primary },
              { key: 'payables', label: 'Payables (AP)', color: SERIES.second },
            ]}
            height={250}
            valueFormat={(v) => formatRupees(Math.round(v))}
            caption="Receivables and payables at each month end"
          />
          <p className={`ix-mint${positive ? '' : ' neg'}`}>
            {positive ? '↑ Net position positive' : '↓ Net position negative'} · {positive ? '+' : '-'}
            {formatRupees(Math.abs(position.net))} {positive ? 'inflow over outflow' : 'outflow over inflow'}
          </p>
        </div>
        )}

        <div className="ix-card">
          <div className="ix-card-head">
            <h3>Payables due timeline &amp; ageing</h3>
          </div>
          <ul className="ix-timeline pay-timeline">
            {timeline.map((t) => (
              <li key={t.key} title={`${t.count} bill${t.count === 1 ? '' : 's'}`}>
                <span className="ix-timeline-row">
                  <span>
                    <i style={{ background: TIMELINE_COLORS[t.key] }} />
                    {t.label}
                  </span>
                  <strong>{formatRupees(t.amount)}</strong>
                </span>
                <span className="ix-track">
                  <span style={{ width: `${(t.amount / max) * 100}%`, background: TIMELINE_COLORS[t.key] }} />
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>

      <section className="pay-vendors" id="vendors" aria-label="Payables by supplier">
        <div className="pay-vendors-head">
          <h2>By supplier</h2>
          <div className="pay-tools">
            <label className="sl-search">
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search supplier" aria-label="Search supplier" />
              <Search size={18} strokeWidth={2.6} />
            </label>
            <button type="button" className="sl-btn-light" onClick={exportExcel} disabled={!rows.length}>
              Export Excel
            </button>
          </div>
        </div>
        <div className="sl-table-wrap">
          <table className="sl-table">
            <thead>
              <tr>
                <SortTh label="Supplier" sortKey="party" sort={sort} onSort={setSort} defaultDir="asc" />
                <SortTh label="Open bills" sortKey="bills" sort={sort} onSort={setSort} className="num" />
                <SortTh label="Payable" sortKey="payable" sort={sort} onSort={setSort} className="num" />
                <SortTh label="Overdue" sortKey="overdue" sort={sort} onSort={setSort} className="num" />
                <SortTh label="Oldest due date" sortKey="oldestDue" sort={sort} onSort={setSort} defaultDir="asc" />
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, limit).map((v) => (
                <tr key={v.party}>
                  <td className="wrap">
                    <a className="party-link" href={`#/purchases/bills?q=${encodeURIComponent(v.party)}`} onClick={(e) => { e.preventDefault(); navigate(`purchases/bills?q=${encodeURIComponent(v.party)}`); }}>
                      {v.party}
                    </a>
                  </td>
                  <td className="num">{v.bills}</td>
                  <td className="num">{formatAmount(v.payable)}</td>
                  <td className={`num${v.overdue ? ' neg' : ''}`}>{v.overdue ? formatAmount(v.overdue) : '—'}</td>
                  <td>{formatTallyDay(v.oldestDue)}</td>
                </tr>
              ))}
              {!rows.length && (
                <tr>
                  <td colSpan={5} className="empty">
                    {query ? `No suppliers match “${query}”.` : 'You owe no supplier anything right now.'}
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
      </section>
      <Fab />
      <Toast toast={toast} />
    </div>
  );
}

// ------------------------------------------------------------- Bills

const STATUS_TEXT = { paid: 'Paid', overdue: 'Overdue', due: 'Due' };
const statusNote = (b) => (b.status === 'overdue' ? `by ${b.overdueDays} days` : b.status === 'due' ? (b.overdueDays === 0 ? 'today' : `in ${-b.overdueDays} days`) : '');
const billStatusText = (b) => [STATUS_TEXT[b.status], statusNote(b)].filter(Boolean).join(' ');
const BILL_HEAD = ['Bill no.', 'Bill date', 'Payment no.', 'Vendor', 'Due date', 'Amount', 'Balance', 'Status'];
const billCells = (b) => [b.ref, formatTallyDay(b.date), b.payments.join(', ') || '-', b.party, formatTallyDay(b.dueDate), b.amount, b.balance, billStatusText(b)];

/** Purchase bills, open and paid, with the payments that settled them. */
export function PurchaseBills({ params }) {
  const { data, error } = useLiveData(getPurchases);
  const [toast, showToast] = useToast();
  const [tab, setTab] = useState('all');
  const [query, setQuery] = useState(params.get('q') ?? '');
  const [dates, setDates] = useState({ from: '', to: '' });
  const [sort, setSort] = useState({ key: 'date', dir: 'desc' });
  const [limit, setLimit] = useState(PAGE);

  const inTab = (b) => tab === 'all' || (tab === 'paid' ? b.status === 'paid' : b.status !== 'paid');
  const matches = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    return data.bills.filter((b) => (!q || b.party.toLowerCase().includes(q) || b.ref.toLowerCase().includes(q)) && within(b.date, dates));
  }, [data, query, dates]);
  const counts = useMemo(() => ({ all: matches.length, pending: matches.filter((b) => b.status !== 'paid').length, paid: matches.filter((b) => b.status === 'paid').length }), [matches]);
  const rows = useMemo(() => sortRows(matches.filter(inTab), sort), [matches, tab, sort]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => setLimit(PAGE), [tab, query, dates, sort]);

  function exportBills(kind) {
    if (!rows.length) return showToast('Nothing to export', 'red');
    const table = rows.map(billCells);
    if (kind === 'pdf') {
      const ok = printPdf({
        title: `Purchase bills - ${data.company}`,
        subtitle: `${rows.length} bill${rows.length === 1 ? '' : 's'}  |  Balance ${formatAmount(rows.reduce((s, b) => s + b.balance, 0))}`,
        head: BILL_HEAD,
        rows: table.map((r) => r.map((c, i) => (i === 5 || i === 6 ? formatAmount(c) : c))),
        numeric: [5, 6],
      });
      return showToast(ok ? 'Choose "Save as PDF" in the print window' : 'The browser blocked the PDF window. Allow pop-ups for this site and try again.', ok ? 'green' : 'red');
    }
    downloadXlsx('purchase-bills.xlsx', [BILL_HEAD, ...table], 'Purchase bills');
    showToast(`Exported ${rows.length} bill${rows.length === 1 ? '' : 's'} to Excel`);
  }

  const setOff = data?.setOff ?? [];

  return (
    <div className="page pay-page">
      <div className="bl-bar">
        <span className="bl-count">{data ? `${rows.length} bill${rows.length === 1 ? '' : 's'}` : ''}</span>
        {[
          ['all', 'All Bills'],
          ['pending', 'Pending Bills'],
          ['paid', 'Paid Bills'],
        ].map(([id, label]) => (
          <button key={id} type="button" className={`bl-pill${tab === id ? ' on' : ''}`} onClick={() => setTab(id)} aria-pressed={tab === id}>
            {label} <b>{counts[id]}</b>
          </button>
        ))}
        <div className="bl-tools">
          <label className="bl-search">
            <Search size={16} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search Vendor or bill no." aria-label="Search vendor or bill number" />
          </label>
          <DateRange from={dates.from} to={dates.to} onChange={setDates} label="Bill date" />
          <button type="button" className="bl-btn" onClick={() => exportBills('pdf')} disabled={!data}>
            <FileText size={16} /> PDF
          </button>
          <button type="button" className="bl-btn" onClick={() => exportBills('excel')} disabled={!data}>
            <FileSpreadsheet size={16} /> Excel
          </button>
        </div>
      </div>

      {setOff.length > 0 && (
        <p className="bl-banner" role="status">
          You owe <strong>{setOff[0].party}</strong> {formatRupees(setOff[0].owe)}. You could settle it against their dues ({formatRupees(setOff[0].due)} owed to you).
          {setOff.length > 1 && ` ${setOff.length - 1} more supplier${setOff.length === 2 ? ' is' : 's are'} also your customer${setOff.length === 2 ? '' : 's'}.`}
        </p>
      )}

      {!data ? (
        loading(error, 'purchase bills')
      ) : (
        <div className="sl-table-wrap bl-wrap">
          <table className="sl-table bl-table">
            <thead>
              <tr>
                <SortTh label="Bill" sortKey="date" sort={sort} onSort={setSort} />
                <th>Payment no#</th>
                <SortTh label="Vendor name" sortKey="party" sort={sort} onSort={setSort} defaultDir="asc" />
                <SortTh label="Due" sortKey="dueDate" sort={sort} onSort={setSort} />
                <SortTh label="Amount" sortKey="amount" sort={sort} onSort={setSort} className="num" />
                <SortTh label="Balance" sortKey="balance" sort={sort} onSort={setSort} className="num" />
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, limit).map((b) => (
                <tr key={`${b.ref}-${b.party}`}>
                  <td className="bl-bill">
                    <strong>{b.ref}</strong>
                    <small>{formatTallyDay(b.date)}</small>
                  </td>
                  <td>{b.payments.length ? b.payments.join(', ') : '-'}</td>
                  <td className="wrap">{b.party}</td>
                  <td>{formatTallyDay(b.dueDate)}</td>
                  <td className="num">{formatAmount(b.amount)}</td>
                  <td className="num bl-balance">{formatAmount(b.balance)}</td>
                  <td>
                    <span className={`bl-status ${b.status}`}>{STATUS_TEXT[b.status]}</span>
                    {statusNote(b) && <small className="bl-note">{statusNote(b)}</small>}
                  </td>
                </tr>
              ))}
              {!rows.length && (
                <tr>
                  <td colSpan={7} className="empty">
                    {data.bills.length ? 'No bills match these filters.' : 'There are no purchase bills to display.'}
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
      <Fab />
      <Toast toast={toast} />
    </div>
  );
}

// ------------------------------------------------------------- Payment Done

/** Payments made to suppliers, with the bills each one settled. */
export function PaymentsMade({ params }) {
  const { data, error } = useLiveData(getPayments);
  const [toast, showToast] = useToast();
  const [tab, setTab] = useState('all');
  const [query, setQuery] = useState(params.get('q') ?? '');
  const [dates, setDates] = useState(() => ({ from: addDaysIso(isoToday(), -365), to: isoToday() }));
  const [limit, setLimit] = useState(PAGE);

  const rows = useMemo(() => {
    if (!data || tab !== 'all') return [];
    const q = query.trim().toLowerCase();
    return data.vouchers.filter((v) => (!q || v.party.toLowerCase().includes(q) || String(v.number).toLowerCase().includes(q)) && within(v.date, dates));
  }, [data, tab, query, dates]);

  useEffect(() => setLimit(PAGE), [tab, query, dates]);

  function exportExcel() {
    if (!rows.length) return showToast('Nothing to export', 'red');
    downloadXlsx('payments-made.xlsx', [['Date', 'Payment no.', 'Bill no.', 'Vendor', 'Amount'], ...rows.map((v) => [formatTallyDay(v.date), v.number, v.refs.join(', '), v.party, v.amount])], 'Payments');
    showToast(`Exported ${rows.length} payment${rows.length === 1 ? '' : 's'} to Excel`);
  }

  return (
    <div className="page pay-page pd-page">
      <div className="pd-top">
        <label className="pd-field pd-search">
          <span>Search by Vendor Name / Payment Number</span>
          <span className="pd-input">
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" aria-label="Search by vendor name or payment number" />
            <Search size={20} strokeWidth={2.8} />
          </span>
        </label>
        <div className="pd-field">
          <span>Filter via Date Range:</span>
          <DateRange from={dates.from} to={dates.to} onChange={setDates} label="Payment date" />
        </div>
        <button type="button" className="sl-btn-light export-excel" onClick={exportExcel} disabled={!rows.length}>
          Export Excel
        </button>
      </div>

      <div className="pd-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'app'} className={tab === 'app' ? 'on' : ''} onClick={() => setTab('app')}>
          Pay from Dashboard
        </button>
        <span className="pd-help" title="Payments made to suppliers from this dashboard. Paying from the dashboard is not available yet.">
          <CircleHelp size={17} />
        </span>
        <button type="button" role="tab" aria-selected={tab === 'all'} className={tab === 'all' ? 'on' : ''} onClick={() => setTab('all')}>
          All Payments
        </button>
        <span className="pd-help" title="Every payment voucher entered in TallyPrime, whoever made it.">
          <CircleHelp size={17} />
        </span>
      </div>

      {!data ? (
        loading(error, 'payments')
      ) : (
        <div className="sl-table-wrap pd-wrap">
          <table className="sl-table pd-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Payment no</th>
                <th>Bill no</th>
                <th>Vendor name</th>
                <th>Amount</th>
                <th>Share</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, limit).map((v) => (
                <tr key={`${v.number}-${v.date}-${v.party}`}>
                  <td>{formatTallyDay(v.date)}</td>
                  <td>{v.number}</td>
                  <td className="wrap">{v.refs.length ? v.refs.join(', ') : <span className="muted">On account</span>}</td>
                  <td className="wrap">{v.party}</td>
                  <td>{formatAmount(v.amount)}</td>
                  <td>
                    <ShareMenu
                      text={`Payment ${v.number}\n${v.party}\nAmount: ${formatRupees(v.amount)}\nDate: ${formatTallyDay(v.date)}${v.refs.length ? `\nBills: ${v.refs.join(', ')}` : ''}`}
                      label={`Share payment ${v.number} to ${v.party}`}
                      notify={showToast}
                    />
                  </td>
                </tr>
              ))}
              {!rows.length && (
                <tr>
                  <td colSpan={6} className="pd-empty">
                    There are no records to display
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
      <Fab />
      <Toast toast={toast} />
    </div>
  );
}

// -------------------------------------------------------------- Debit Notes

/** Debit notes raised to suppliers, with what is still to be adjusted. */
export function DebitNotes({ params }) {
  const { data, error } = useLiveData(getDebitNotes);
  const [toast, showToast] = useToast();
  const [query, setQuery] = useState(params.get('q') ?? '');
  const [sort, setSort] = useState({ key: 'date', dir: 'desc' });
  const [page, setPage] = useState(1);

  const rows = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    return sortRows(data.notes.filter((n) => !q || n.party.toLowerCase().includes(q) || String(n.number).toLowerCase().includes(q) || n.reference.toLowerCase().includes(q)), sort);
  }, [data, query, sort]);

  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SMALL));
  useEffect(() => setPage(1), [query, sort]);
  const shown = rows.slice((page - 1) * PAGE_SMALL, page * PAGE_SMALL);

  function exportExcel() {
    if (!rows.length) return showToast('Nothing to export', 'red');
    downloadXlsx('debit-notes.xlsx', [['Date', 'Debit note no.', 'Vendor', 'Total', 'Balance', 'Status', 'Reference no.'], ...rows.map((n) => [formatTallyDay(n.date), n.number, n.party, n.amount, n.balance, n.status === 'open' ? 'Open' : 'Closed', n.reference])], 'Debit notes');
    showToast(`Exported ${rows.length} debit note${rows.length === 1 ? '' : 's'} to Excel`);
  }

  return (
    <div className="page pay-page dn-page">
      <div className="dn-top">
        <label className="dn-search">
          <Search size={20} strokeWidth={2.8} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search Vendor or debit note" aria-label="Search vendor or debit note" />
        </label>
        <button type="button" className="sl-btn-light export-excel" onClick={exportExcel} disabled={!rows.length}>
          Export Excel
        </button>
      </div>

      {!data ? (
        loading(error, 'debit notes')
      ) : (
        <>
          <div className="dn-band">DEBIT NOTES</div>
          <div className="sl-table-wrap dn-wrap">
            <table className="sl-table dn-table">
              <thead>
                <tr>
                  <SortTh label="Date" sortKey="date" sort={sort} onSort={setSort} />
                  <th>Debit note#</th>
                  <th>Vendor name</th>
                  <th>Total</th>
                  <SortTh label="Balance" sortKey="balance" sort={sort} onSort={setSort} />
                  <th>Status</th>
                  <th>Reference no.</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((n) => (
                  <tr key={`${n.number}-${n.date}-${n.party}`}>
                    <td>{formatTallyDay(n.date)}</td>
                    <td>{n.number}</td>
                    <td className="wrap" title={n.against.length ? `Adjusted against ${n.against.join(', ')}` : undefined}>
                      {n.party}
                    </td>
                    <td>{formatAmount(n.amount)}</td>
                    <td>{formatAmount(n.balance)}</td>
                    <td>
                      <span className={`dn-chip ${n.status}`}>{n.status === 'open' ? 'OPEN' : 'CLOSED'}</span>
                    </td>
                    <td>{n.reference || '-'}</td>
                  </tr>
                ))}
                {!shown.length && (
                  <tr>
                    <td colSpan={7} className="empty">
                      {data.notes.length ? `No debit notes match “${query}”.` : 'There are no debit notes in the last 12 months.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="en-pager">
            <button type="button" onClick={() => setPage((p) => p - 1)} disabled={page <= 1}>
              Previous
            </button>
            <button type="button" onClick={() => setPage((p) => p + 1)} disabled={page >= pages}>
              Next
            </button>
          </div>
        </>
      )}
      <Fab />
      <Toast toast={toast} />
    </div>
  );
}
