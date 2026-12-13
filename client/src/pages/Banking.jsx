import { useCallback, useMemo, useRef, useState } from 'react';
import { AtSign, ArrowUp, ChevronRight, Loader2, Plus } from 'lucide-react';
import { fromNow, uploadStatement, useToast } from '../lib.js';
import { Toast } from '../components/ui.jsx';
import Fab from '../components/Fab.jsx';
import StatementReview from '../components/StatementReview.jsx';
import { EmptyState, Loading, Row, SourceIcon, useEntryList } from './Entries.jsx';
import '../entries.css';

const TABS = [
  { id: 'review', label: 'To review' },
  { id: 'approved', label: 'Approved' },
  { id: 'posted', label: 'Posted' },
  { id: 'error', label: 'Error' },
];

// A statement that has not been looked at is simply "not synced": nothing of it is in TallyPrime.
const CHIP = {
  review: { tone: 'not_synced', text: 'NOT SYNCED' },
  approved: { tone: 'approved', text: 'APPROVED' },
  posted: { tone: 'posted', text: 'POSTED' },
  error: { tone: 'error', text: 'ERROR' },
};

const EMPTY = {
  review: 'Nothing to review. Upload a bank statement to start.',
  approved: 'Nothing is waiting. A statement shows here when TallyPrime could not be reached while it was being posted.',
  posted: 'No statement has been posted yet. Open one under “To review”, choose the ledgers and press Approve.',
  error: 'No statement has lines that TallyPrime refused.',
};

/**
 * Banking To Tally: bank statements arrive here (upload, and later WhatsApp or email) and wait to be reviewed.
 * An uploaded file (.xls, .xlsx or .csv) is read into its transactions. Reviewing a statement means choosing the
 * ledger of each line; approving it posts the lines to TallyPrime as Receipt, Payment and Contra vouchers.
 */
export default function BankingToTally() {
  const [toast, notify] = useToast();
  const list = useEntryList('bank-statements', notify);
  const [tab, setTab] = useState('review');
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [reviewing, setReviewing] = useState(null);
  const fileInput = useRef(null);
  const { entries, error, edit, reload } = list;

  const closeReview = useCallback(() => setReviewing(null), []);
  const reviewDone = useCallback(
    (message) => {
      setReviewing(null);
      reload();
      notify(message);
    },
    [reload, notify],
  );
  /** A statement with transactions opens the review; an old one that is only a name opens the small form. */
  const open = (e) => (e.lines?.total > 0 ? setReviewing(e) : edit(e));

  const counts = useMemo(() => {
    const c = { review: 0, approved: 0, posted: 0, error: 0 };
    for (const e of entries ?? []) if (e.status in c) c[e.status] += 1;
    return c;
  }, [entries]);
  const rows = useMemo(() => (entries ?? []).filter((e) => e.status === tab).sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [entries, tab]);

  const browse = () => fileInput.current?.click();

  /** Each file is read into its transactions. One file opens straight into its review. */
  async function takeFiles(files) {
    const picked = [...files].slice(0, 20);
    if (!picked.length || uploading) return;
    setUploading(true);
    const made = [];
    const failed = [];
    for (const file of picked) {
      try {
        made.push(await uploadStatement(file));
      } catch (err) {
        failed.push(`${file.name}: ${err.message}`);
      }
    }
    setUploading(false);
    reload();
    const total = made.reduce((s, m) => s + m.lines.total, 0);
    if (made.length === 1 && !failed.length) {
      const [m] = made;
      setTab('review');
      if (m.lines.skipped === m.lines.total) notify(`All ${m.lines.total} transactions in ${m.party} are already in earlier statements`, 'red');
      else notify(`Read ${m.lines.total} transactions from ${m.party}`);
      setReviewing(m);
    } else if (made.length) {
      setTab('review');
      notify(`Read ${total} transactions from ${made.length} files${failed.length ? `. ${failed.length} could not be read: ${failed[0]}` : ''}`, failed.length ? 'red' : 'green');
    } else {
      notify(failed[0], 'red');
    }
  }

  return (
    <div className="en-page ap-page bk-page">
      <header className="en-head">
        <h1>
          Banking To Tally <span className="en-pill blue">{counts.review} to review</span>
        </h1>
        <button type="button" className="en-create" onClick={browse}>
          <Plus size={16} strokeWidth={2.6} /> Upload Statement
        </button>
      </header>

      <div className="en-body">
        <div className="ap-intake three">
          <div className="ap-card disabled" aria-disabled="true">
            <span className="ap-card-ico wa">WA</span>
            <div>
              <strong>WhatsApp forward</strong>
              <small>Not connected. Needs a WhatsApp Business number.</small>
            </div>
          </div>
          <div className="ap-card disabled" aria-disabled="true">
            <span className="ap-card-ico at">
              <AtSign size={17} strokeWidth={2.4} />
            </span>
            <div>
              <strong>Email inbox</strong>
              <small>Coming Soon</small>
            </div>
          </div>
          <div
            className={`ap-card upload${dragging ? ' drag' : ''}`}
            role="button"
            tabIndex={0}
            onClick={browse}
            onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), browse())}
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
              <strong>Upload Excel</strong>
              <small>{uploading ? 'Reading the statement…' : 'Drag & drop or browse'}</small>
            </div>
            {uploading && <Loader2 size={16} className="spin" />}
            <input
              ref={fileInput}
              type="file"
              multiple
              accept=".xls,.xlsx,.csv"
              hidden
              onChange={(e) => {
                takeFiles(e.target.files);
                e.target.value = '';
              }}
            />
          </div>
        </div>

        <div className="ap-tabs" role="tablist" aria-label="Statement status">
          {TABS.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)}>
              {t.label}
              {counts[t.id] > 0 && <> · {counts[t.id]}</>}
            </button>
          ))}
        </div>

        {!entries ? (
          <Loading error={error} what="statements" />
        ) : (
          <div className="en-card">
            <table className="en-ctable bk-table">
              <thead>
                <tr>
                  <th>SRC</th>
                  <th>FILENAME</th>
                  <th>CAPTURED</th>
                  <th>STATUS</th>
                  <th aria-label="Open" />
                </tr>
              </thead>
              <tbody>
                {rows.map((e) => {
                  const chip = CHIP[e.status] ?? CHIP.review;
                  return (
                    <Row key={e.id} onOpen={() => open(e)} label={`${e.status === 'review' ? 'Review' : 'Open'} statement ${e.party}`}>
                      <td>
                        <SourceIcon channel={e.channel} />
                      </td>
                      <td>
                        <strong className="bk-file">{e.party}</strong>
                        {e.lines?.total > 0 && (
                          <span className="bk-file-sub">
                            {e.lines.total} transactions
                            {e.lines.posted > 0 && ` · ${e.lines.posted} posted`}
                            {e.lines.error > 0 && ` · ${e.lines.error} refused`}
                          </span>
                        )}
                      </td>
                      <td className="bk-when" title={new Date(e.createdAt).toLocaleString('en-IN')}>
                        {fromNow(e.createdAt)}
                      </td>
                      <td>
                        <span className={`en-chip ${chip.tone}`}>{chip.text}</span>
                      </td>
                      <td className="ap-open">
                        <button type="button" onClick={() => open(e)}>
                          {e.status === 'review' ? 'Review' : 'View'} <ChevronRight size={14} />
                        </button>
                      </td>
                    </Row>
                  );
                })}
                {!rows.length && (
                  <tr>
                    <td colSpan={5} className="en-empty-cell">
                      <EmptyState text={EMPTY[tab]} />
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {list.host}
      {reviewing && <StatementReview key={reviewing.id} statement={reviewing} onClose={closeReview} onChanged={reload} onDone={reviewDone} />}
      <Fab />
      <Toast toast={toast} />
    </div>
  );
}
