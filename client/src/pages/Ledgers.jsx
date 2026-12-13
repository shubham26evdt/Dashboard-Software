import { useEffect, useMemo, useState } from 'react';
import { Loader2, Search } from 'lucide-react';
import { formatAmount, getLedgers, ledgerLink, navigate, useLiveData, useToast } from '../lib.js';
import { Caret, MenuItem, Popover, Toast, WhatsAppIcon } from '../components/ui.jsx';
import { downloadXlsx } from '../exportFiles.js';
import { ContactsModal, ledgerMessage, SendModalHost } from '../components/SendModals.jsx';
import DeliveryTicks, { useWhatsAppTicks } from '../components/Ticks.jsx';
import '../sales.css';

const PAGE = 50;

export default function Ledgers({ params }) {
  const { data, error, reload } = useLiveData(getLedgers);
  const [toast, showToast] = useToast();
  const [query, setQuery] = useState(params.get('q') ?? '');
  const [limit, setLimit] = useState(PAGE);
  const [contacts, setContacts] = useState(null);
  const [modal, setModal] = useState(null);
  const ticksFor = useWhatsAppTicks();

  const rows = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    return q ? data.ledgers.filter((l) => l.party.toLowerCase().includes(q)) : data.ledgers;
  }, [data, query]);

  useEffect(() => setLimit(PAGE), [query]);

  function openWhatsApp(row) {
    setModal({
      type: 'WhatsApp',
      doc: {
        kind: 'ledger',
        party: row.party,
        ref: row.party,
        amount: row.receivables,
        message: () => ledgerMessage({ company: data.company, link: ledgerLink(row.party) }),
      },
    });
  }

  // Contact details can be edited from inside the send dialog; refresh the table once that closes.
  function changeModal(next) {
    if (modal?.type === 'contacts' && next?.type !== 'contacts') reload();
    setModal(next);
  }

  /** Excel file of the companies in the current list (the search applies). */
  function exportRows() {
    if (!rows.length) return showToast('Nothing to export', 'red');
    downloadXlsx(
      'ledgers.xlsx',
      [
        ['Company name', 'Email', 'Workphone', 'Receivables', 'Account manager'],
        ...rows.map((r) => [r.party, r.email ?? '', r.phone ?? '', Number(r.receivables) || 0, r.manager]),
      ],
      'Ledgers',
    );
    showToast(`Exported ${rows.length} compan${rows.length === 1 ? 'y' : 'ies'} to Excel`);
  }

  return (
    <div className="page sales-page ledgers-page">
      <div className="lg-top">
        <label className="sl-search lg-search">
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search Company" aria-label="Search company" />
          <Search size={20} strokeWidth={2.8} />
        </label>
        <Popover
          className="export-pop"
          matchWidth
          trigger={({ toggle }) => (
            <button type="button" className="sl-btn-light sl-btn-export" onClick={toggle} disabled={!data} aria-haspopup="menu">
              Export
              <Caret />
            </button>
          )}
        >
          {(close) => (
            <MenuItem
              onClick={() => {
                close();
                exportRows();
              }}
            >
              Excel
            </MenuItem>
          )}
        </Popover>
      </div>

      {!data ? (
        <div className="loading-card">{error ? error.message : <><Loader2 className="spin" size={16} /> Loading ledgers from TallyPrime…</>}</div>
      ) : (
        <div className="sl-table-wrap">
          <table className="sl-table lg-table">
            <thead>
              <tr>
                <th className="lg-name">COMPANY NAME</th>
                <th>EMAIL</th>
                <th>WORKPHONE</th>
                <th>RECEIVABLES</th>
                <th>ACCOUNT MANAGER</th>
                <th aria-label="Send ledger on WhatsApp" />
                <th aria-label="Set autoreminder" />
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, limit).map((r) => (
                <tr key={r.party}>
                  <td className="lg-name">
                    <a className="party-link" href={`#/sales/invoices?q=${encodeURIComponent(r.party)}`} onClick={(e) => { e.preventDefault(); navigate(`sales/invoices?q=${encodeURIComponent(r.party)}`); }}>
                      {r.party}
                    </a>
                  </td>
                  <td className="lg-email">{r.email ?? '--'}</td>
                  <td>{r.phone ?? '--'}</td>
                  <td>{formatAmount(r.receivables)}</td>
                  <td className="lg-manager">{r.manager}</td>
                  <td className="lg-act">
                    <span className="wa-with-ticks">
                      <button
                        type="button"
                        className="lg-btn lg-btn-wa"
                        onClick={() => openWhatsApp(r)}
                        title="Send ledger on WhatsApp"
                        aria-label={`Send ledger to ${r.party} on WhatsApp`}
                      >
                        <WhatsAppIcon size={20} />
                        Ledger
                      </button>
                      <DeliveryTicks entry={ticksFor('ledger', r.party, r.party)} />
                    </span>
                  </td>
                  <td className="lg-act">
                    <button type="button" className="lg-btn" onClick={() => setContacts(r.party)}>
                      Set Autoreminder
                    </button>
                  </td>
                </tr>
              ))}
              {!rows.length && (
                <tr>
                  <td colSpan={7} className="empty">
                    No companies match “{query}”.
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

      {contacts && (
        <ContactsModal
          key={contacts}
          party={contacts}
          onClose={() => {
            setContacts(null);
            reload();
          }}
          onSaved={showToast}
        />
      )}
      <SendModalHost modal={modal} setModal={changeModal} notify={showToast} />
      <Toast toast={toast} />
    </div>
  );
}
