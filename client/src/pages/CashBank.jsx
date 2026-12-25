import { Landmark, Loader2 } from 'lucide-react';
import { formatAmount, getCashBank, useLiveData, useToast } from '../lib.js';
import { Toast } from '../components/ui.jsx';
import { downloadXlsx } from '../exportFiles.js';
import '../sales.css';
import '../cashbank.css';

/** ₹1,23,456, and -₹1,234 for an overdraft. */
const money = (n) => `${n < 0 ? '-' : ''}₹${formatAmount(Math.abs(n))}`;

const when = (iso) => (iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');

/** What one group shows: its accounts, then (if any) what is left over in a sub-group. Group total only when the accounts are not available. */
function linesOf(group, detail) {
  if (!detail) return [{ name: 'Group total', balance: group.balance, muted: true }];
  const rows = group.accounts.map((a) => ({ name: a.name, balance: a.balance }));
  if (group.other) rows.push({ name: 'Other (in a sub-group)', balance: group.other, muted: true });
  return rows;
}

export default function CashBank() {
  const { data, error } = useLiveData(getCashBank);
  const [toast, showToast] = useToast();

  function exportRows() {
    const rows = [['Group', 'Account', 'Balance']];
    for (const g of data.groups) for (const l of linesOf(g, data.detail)) rows.push([g.name, l.name, l.balance]);
    rows.push(['Total', '', data.total]);
    downloadXlsx('cash-and-bank.xlsx', rows, 'Cash & Bank');
    showToast('Exported to Excel');
  }

  if (!data) {
    return (
      <div className="page sales-page cb-page">
        <div className="loading-card">{error ? error.message : <><Loader2 className="spin" size={16} /> Loading cash and bank from TallyPrime…</>}</div>
      </div>
    );
  }

  const accounts = data.groups.reduce((n, g) => n + g.accounts.length, 0);

  return (
    <div className="page sales-page cb-page">
      <section className="cb-hero">
        <span className="cb-icon" aria-hidden="true">
          <Landmark size={22} strokeWidth={2.2} />
        </span>
        <div className="cb-hero-text">
          <div className="cb-label">Cash &amp; bank</div>
          <div className={`cb-total${data.total < 0 ? ' neg' : ''}`}>{money(data.total)}</div>
          <div className="cb-sub">
            {data.detail ? `${accounts} account${accounts === 1 ? '' : 's'} · ` : ''}
            {data.company} · read from TallyPrime {when(data.fetchedAt)}
          </div>
        </div>
        <button type="button" className="sl-btn-light cb-export" onClick={exportRows} disabled={!data.groups.length}>
          Export to Excel
        </button>
      </section>

      {data.groups.length === 0 && <div className="loading-card">TallyPrime has no cash or bank balance to show yet.</div>}

      {data.groups.map((g) => {
        const rows = linesOf(g, data.detail);
        return (
          <section className="cb-group" key={g.name}>
            <header className="cb-group-head">
              <h2>{g.name}</h2>
              <strong className={g.balance < 0 ? 'neg' : ''}>{money(g.balance)}</strong>
            </header>
            <div className="sl-table-wrap">
              <table className="sl-table cb-table">
                <thead>
                  <tr>
                    <th>ACCOUNT</th>
                    <th className="num">BALANCE</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.name} className={r.muted ? 'muted' : ''}>
                      <td>{r.name}</td>
                      <td className={`num${r.balance < 0 ? ' neg' : ''}`}>{money(r.balance)}</td>
                    </tr>
                  ))}
                  {!rows.length && (
                    <tr>
                      <td colSpan={2} className="empty">
                        No accounts in this group.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}

      <p className="cb-note">
        {data.detail
          ? 'The same figure as the Cash & bank card on the dashboard: the closing balance of every account under Bank Accounts, Cash-in-Hand and Bank OD A/c in TallyPrime.'
          : 'This TallyPrime did not list the individual accounts, so only the group totals are shown.'}{' '}
        A minus sign means the account is overdrawn.
      </p>
      <Toast toast={toast} />
    </div>
  );
}
