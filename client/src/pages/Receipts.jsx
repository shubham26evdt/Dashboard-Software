import { useEffect, useMemo, useState } from 'react';
import { Loader2, Search } from 'lucide-react';
import { downloadCsv, formatAmount, formatDay, formatTallyDay, getReceipts, sortRows, useLiveData, useToast } from '../lib.js';
import { SelectBox, SortTh, Toast } from '../components/ui.jsx';
import { SendIcons } from './Invoices.jsx';
import { receiptMessage, SendModalHost } from '../components/SendModals.jsx';
import { useWhatsAppTicks } from '../components/Ticks.jsx';
import '../sales.css';

const PAGE = 50;

export default function Receipts({ params }) {
  const { data, error } = useLiveData(getReceipts);
  const [toast, showToast] = useToast();
  const ticksFor = useWhatsAppTicks();
  const [query, setQuery] = useState(params.get('q') ?? '');
  const [group, setGroup] = useState('');
  const [sort, setSort] = useState({ key: 'date', dir: 'desc' });
  const [limit, setLimit] = useState(PAGE);
  const [modal, setModal] = useState(null);

  const rows = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    const list = data.receipts.filter(
      (r) =>
        (!group || r.group === group) &&
        (!q ||
          r.party.toLowerCase().includes(q) ||
          r.number.toLowerCase().includes(q) ||
          r.refs.some((ref) => ref.toLowerCase().includes(q)) ||
          String(r.amount).includes(q.replace(/,/g, ''))),
    );
    const key = sort.key === 'number' ? (r) => Number(r.number) || r.number : sort.key;
    return sortRows(list, { key, dir: sort.dir });
  }, [data, query, group, sort]);

  useEffect(() => setLimit(PAGE), [query, group, sort]);

  function send(receipt, channel) {
    setModal({
      type: channel,
      doc: {
        kind: 'receipt',
        party: receipt.party,
        ref: `Receipt ${receipt.number}`,
        amount: receipt.amount,
        message: (ch) =>
          receiptMessage({
            number: receipt.number,
            amount: Number(receipt.amount).toLocaleString('en-IN'),
            date: formatDay(receipt.date),
            refs: receipt.refs,
            company: data.company,
            channel: ch,
          }),
      },
    });
  }

  function exportExcel() {
    if (!rows.length) return showToast('Nothing to export', 'red');
    downloadCsv('payments-received.csv', [
      ['Payment number', 'Invoice number', 'Date', 'Customer', 'Group', 'Payment mode', 'Amount'],
      ...rows.map((r) => [r.number, r.refs.join(', '), r.date, r.party, r.group, r.mode, r.amount]),
    ]);
  }

  return (
    <div className="page sales-page">
      <div className="sl-filters receipts">
        <label className="sl-search">
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search Customer or Payments" aria-label="Search customer or payments" />
          <Search size={18} strokeWidth={2.6} />
        </label>
        <div className="sl-field">
          <span>Filter via Tally Groups</span>
          <SelectBox
            className="sl-select"
            value={group}
            onChange={setGroup}
            placeholder="Select Tally Group"
            ariaLabel="Tally group"
            options={(data?.groups ?? []).map((g) => ({ value: g, label: g }))}
          />
        </div>
        <button type="button" className="sl-btn-light export-excel" onClick={exportExcel} disabled={!data}>
          Export Excel
        </button>
      </div>

      <h1 className="sl-title">PAYMENTS RECEIVED</h1>

      {!data ? (
        <div className="loading-card">{error ? error.message : <><Loader2 className="spin" size={16} /> Loading receipts from TallyPrime…</>}</div>
      ) : (
        <div className="sl-table-wrap">
          <table className="sl-table receipts">
            <thead>
              <tr>
                <SortTh label={<>PAYMENT<br />NUMBER</>} sortKey="number" sort={sort} onSort={setSort} />
                <th>INVOICE NUMBER</th>
                <SortTh label="DATE" sortKey="date" sort={sort} onSort={setSort} />
                <th>CUSTOMER NAME</th>
                <th>
                  PAYMENT
                  <br />
                  MODE
                </th>
                <SortTh label="AMOUNT" sortKey="amount" sort={sort} onSort={setSort} />
                <th>SEND RECEIPT</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, limit).map((r) => (
                <tr key={`${r.number}-${r.date}`}>
                  <td>{r.number}</td>
                  <td className="wrap refs">{r.refs.length ? (
                      r.refs.map((ref, i) => (
                        <span key={ref}>
                          <span className="ref">{ref}</span>
                          {i < r.refs.length - 1 ? ', ' : ''}
                        </span>
                      ))
                    ) : (
                      <span className="muted">On account</span>
                    )}</td>
                  <td>{formatTallyDay(r.date)}</td>
                  <td>
                    <a className="party-link" href={`#/collection?filter=all&q=${encodeURIComponent(r.party)}`}>
                      {r.party}
                    </a>
                  </td>
                  <td>{r.mode}</td>
                  <td>{formatAmount(r.amount)}</td>
                  <td>
                    <SendIcons label={`receipt ${r.number}`} onSend={(channel) => send(r, channel)} sent={ticksFor('receipt', r.party, `Receipt ${r.number}`)} />
                  </td>
                </tr>
              ))}
              {!rows.length && (
                <tr>
                  <td colSpan={7} className="empty">
                    No payments match these filters.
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

      <SendModalHost modal={modal} setModal={setModal} notify={showToast} />
      <Toast toast={toast} />
    </div>
  );
}
