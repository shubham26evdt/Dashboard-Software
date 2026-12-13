import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, Loader2, TriangleAlert, Wand2 } from 'lucide-react';
import { deleteEntry, formatAmount, formatTallyDay, getStatement, postStatement, saveStatement } from '../lib.js';
import { Modal, ModalHeader } from './SendModals.jsx';
import '../modals.css';
import '../entries.css';
import '../bank.css';

const PAGE = 25;

/** How much a suggestion can be trusted, in words. */
const CONFIDENCE = { rule: 'Remembered', invoice: 'Invoice', name: 'Name', keyword: 'Looks like', amount: 'Amount only' };

const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'needs', label: 'Need a ledger' },
  { id: 'ready', label: 'Ready to post' },
  { id: 'skipped', label: 'Skipped' },
  { id: 'posted', label: 'Posted' },
  { id: 'refused', label: 'Refused' },
];

const day = (iso) => (iso ? formatTallyDay(iso) : '');

/**
 * Review of one bank statement: every transaction read from the file with the ledger it probably belongs to. Pick or
 * change the ledger of each line (or skip it), choose the bank ledger, then approve: the lines go to TallyPrime as
 * Receipt, Payment and Contra vouchers. `onClose` must stay the same function between renders.
 */
export default function StatementReview({ statement, onClose, onChanged, onDone }) {
  const uid = useId();
  const [view, setView] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [edits, setEdits] = useState({}); // line id -> { ledger?, invoices?, skip? }, not saved yet
  const [bank, setBank] = useState('');
  const [suspense, setSuspense] = useState(false);
  const [filter, setFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const first = useRef(null);

  const adopt = useCallback((next) => {
    setView(next);
    setEdits({});
    setBank(next.statement.details?.bank ?? '');
    setSuspense(next.statement.details?.suspense === true);
    first.current = { bank: next.statement.details?.bank ?? '', suspense: next.statement.details?.suspense === true };
  }, []);

  useEffect(() => {
    let alive = true;
    getStatement(statement.id)
      .then((v) => alive && adopt(v))
      .catch((err) => alive && setLoadError(err.message));
    return () => {
      alive = false;
    };
  }, [statement.id, adopt]);

  const dirty = Boolean(view) && (Object.keys(edits).length > 0 || bank !== first.current?.bank || suspense !== first.current?.suspense);
  const guard = useRef(() => {});
  guard.current = () => {
    if (!dirty || window.confirm('Close without saving what you changed on this statement?')) onClose();
  };
  const close = useCallback(() => guard.current(), []);

  // ---- what each line is now: what is saved, with what was changed on top
  const lines = useMemo(() => {
    if (!view) return [];
    return view.lines.map((l) => {
      const e = edits[l.id] ?? {};
      const ledger = 'ledger' in e ? e.ledger : l.ledger;
      const invoices = 'invoices' in e ? e.invoices : l.invoices;
      const skipped = 'skip' in e ? e.skip : l.status === 'skipped';
      const posted = l.status === 'posted';
      const open = !posted && !skipped;
      return { ...l, ledger, invoices, skipped, posted, open, ready: open && Boolean(ledger.trim()), needs: open && !ledger.trim(), refused: l.status === 'error' };
    });
  }, [view, edits]);

  const counts = useMemo(() => {
    const c = { all: lines.length, needs: 0, ready: 0, skipped: 0, posted: 0, refused: 0 };
    for (const l of lines) {
      if (l.needs) c.needs += 1;
      if (l.ready) c.ready += 1;
      if (l.skipped) c.skipped += 1;
      if (l.posted) c.posted += 1;
      if (l.refused && l.open) c.refused += 1;
    }
    return c;
  }, [lines]);

  const toPost = lines.filter((l) => l.open && (l.ledger.trim() || suspense)).length;
  const shown = useMemo(() => lines.filter((l) => filter === 'all' || (filter === 'refused' ? l.refused && l.open : l[filter])), [lines, filter]);
  const pages = Math.max(1, Math.ceil(shown.length / PAGE));
  const current = Math.min(page, pages);
  const rows = shown.slice((current - 1) * PAGE, current * PAGE);
  const usable = lines.filter((l) => l.open && !l.ledger.trim() && l.suggestion && l.suggestion.confidence !== 'amount');
  const lookAlikes = lines.filter((l) => l.open && l.hint);
  const totals = useMemo(() => ({ out: lines.reduce((s, l) => s + l.debit, 0), in: lines.reduce((s, l) => s + l.credit, 0) }), [lines]);

  const change = (id, patch) => setEdits((all) => ({ ...all, [id]: { ...all[id], ...patch } }));
  const useSuggestion = (l) => change(l.id, { ledger: l.suggestion.ledger, invoices: l.suggestion.invoices });
  const setLedger = (l, value) => change(l.id, { ledger: value, invoices: l.suggestion && l.suggestion.ledger === value ? l.suggestion.invoices : [] });

  const body = () => ({ bank, suspense, lines: Object.entries(edits).map(([id, e]) => ({ id, ...e })) });

  async function save() {
    setBusy('save');
    setError('');
    try {
      adopt(await saveStatement(statement.id, body()));
      onChanged?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  async function post() {
    setBusy('post');
    setError('');
    try {
      const result = await postStatement(statement.id, body());
      onChanged?.();
      const s = result.statement;
      if (s.status === 'posted') return onDone(`${s.lines.posted} ${s.lines.posted === 1 ? 'line' : 'lines'} posted to TallyPrime`);
      adopt(result.view);
      setError(
        s.status === 'error'
          ? `${s.tallyError} Fix the lines marked in red, then post again.`
          : `TallyPrime could not be reached, so nothing more was sent. The rest goes by itself when it is back. ${s.tallyError}`,
      );
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  async function remove() {
    const posted = counts.posted;
    const text = posted
      ? `Delete this statement from the dashboard? ${posted} ${posted === 1 ? 'line was' : 'lines were'} posted to TallyPrime and stay there.`
      : `Delete this statement and its ${lines.length} transactions? Nothing from it has been posted to TallyPrime.`;
    if (!window.confirm(text)) return;
    setBusy('delete');
    try {
      await deleteEntry(statement.id);
      onDone('Statement deleted');
    } catch (err) {
      setError(err.message);
      setBusy('');
    }
  }

  const allDone = Boolean(view) && view.statement.status === 'posted';
  const details = view?.statement.details ?? {};
  const banks = view ? (view.bankLedgers.length ? view.bankLedgers : view.ledgers) : [];

  return (
    <Modal onClose={close} labelledBy={`${uid}-title`} className="sr-modal">
      <ModalHeader
        id={`${uid}-title`}
        title="Review statement"
        subtitle={view ? `${statement.party}${details.periodFrom ? ` · ${day(details.periodFrom)} to ${day(details.periodTo)}` : ''}` : statement.party}
        onClose={close}
      />

      {!view ? (
        <div className="sr-loading">{loadError ? <span className="en-error">{loadError}</span> : <><Loader2 size={16} className="spin" /> Reading the statement…</>}</div>
      ) : (
        <>
          <div className="sr-top">
            <div className="en-field">
              <label htmlFor={`${uid}-bank`}>
                Bank ledger in TallyPrime <b className="req">*</b>
              </label>
              <input
                id={`${uid}-bank`}
                list={`${uid}-banks`}
                value={bank}
                disabled={allDone}
                placeholder="The ledger of this bank account"
                autoComplete="off"
                onChange={(e) => setBank(e.target.value)}
              />
              <datalist id={`${uid}-banks`}>
                {banks.slice(0, 500).map((n) => (
                  <option key={n} value={n} />
                ))}
              </datalist>
            </div>
            <label className="sr-check">
              <input type="checkbox" checked={suspense} disabled={allDone} onChange={(e) => setSuspense(e.target.checked)} />
              <span>
                Post lines without a ledger to <b>{view.suspenseLedger}</b>
              </span>
            </label>
            <p className="sr-stats">
              <b>{lines.length}</b> transactions · withdrawals <b>₹{formatAmount(totals.out)}</b> · deposits <b>₹{formatAmount(totals.in)}</b>
            </p>
          </div>

          {statement.narration && (
            <p className="sr-note warn">
              <TriangleAlert size={14} /> {statement.narration}
            </p>
          )}
          {!view.tallyOnline && (
            <p className="sr-note warn">
              <TriangleAlert size={14} /> TallyPrime is not reachable, so the ledgers shown are the dashboard's last copy and posting will wait.
            </p>
          )}
          {!view.writeEnabled && (
            <p className="sr-note warn">
              <TriangleAlert size={14} /> Sending to TallyPrime is switched off (TALLY_WRITE=off). You can review and save, but not post.
            </p>
          )}

          <div className="sr-bar">
            <div className="sr-tabs" role="tablist" aria-label="Show">
              {FILTERS.map((f) => (
                <button key={f.id} type="button" role="tab" aria-selected={filter === f.id} className={filter === f.id ? 'on' : ''} onClick={() => (setFilter(f.id), setPage(1))}>
                  {f.label}
                  {f.id !== 'all' && counts[f.id] > 0 && <> · {counts[f.id]}</>}
                </button>
              ))}
            </div>
            {!allDone && (
              <div className="sr-tools">
                {usable.length > 0 && (
                  <button type="button" className="sr-tool" onClick={() => usable.forEach(useSuggestion)}>
                    <Wand2 size={13} /> Use {usable.length} {usable.length === 1 ? 'suggestion' : 'suggestions'}
                  </button>
                )}
                {lookAlikes.length > 0 && (
                  <button type="button" className="sr-tool" onClick={() => lookAlikes.forEach((l) => change(l.id, { skip: true }))}>
                    Skip {lookAlikes.length} that look already entered
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="sr-wrap">
            <table className="sr-table">
              <colgroup>
                <col className="k" />
                <col className="d" />
                <col />
                <col className="m" />
                <col className="m" />
                <col className="l" />
              </colgroup>
              <thead>
                <tr>
                  <th className="c" aria-label="Post this line" />
                  <th>DATE</th>
                  <th>NARRATION</th>
                  <th className="r">WITHDRAWAL</th>
                  <th className="r">DEPOSIT</th>
                  <th>LEDGER</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((l) => (
                  <tr key={l.id} className={`${l.skipped ? 'skipped' : ''}${l.posted ? ' posted' : ''}${l.refused && l.open ? ' refused' : ''}`}>
                    <td className="c">
                      {l.posted ? (
                        <Check size={15} className="sr-ok" aria-label="Posted" />
                      ) : (
                        <input
                          type="checkbox"
                          checked={!l.skipped}
                          disabled={allDone}
                          aria-label={`Post line ${l.lineNo}`}
                          onChange={(e) => change(l.id, { skip: !e.target.checked })}
                        />
                      )}
                    </td>
                    <td className="nw">{day(l.date)}</td>
                    <td className="narr">
                      <span title={l.narration}>{l.narration}</span>
                      {l.ref && <small>Ref {l.ref}</small>}
                      {l.skipped && l.skipReason && <small className="muted">{l.skipReason}</small>}
                      {l.hint && l.open && <small className="hint">{l.hint}</small>}
                      {l.refused && l.open && l.tallyError && <small className="bad">{l.tallyError}</small>}
                    </td>
                    <td className="r nw">{l.debit ? formatAmount(l.debit) : ''}</td>
                    <td className="r nw">{l.credit ? formatAmount(l.credit) : ''}</td>
                    <td className="led">
                      {l.posted ? (
                        <span className="sr-done">
                          {l.ledger || view.suspenseLedger}
                          {l.number && <small>{l.number}</small>}
                        </span>
                      ) : (
                        <div className="led-box">
                          <input
                            list={`${uid}-ledgers`}
                            value={l.ledger}
                            disabled={allDone || l.skipped}
                            placeholder={l.skipped ? '' : suspense ? `${view.suspenseLedger} (no ledger chosen)` : 'Choose a ledger'}
                            autoComplete="off"
                            aria-label={`Ledger for line ${l.lineNo}`}
                            onChange={(e) => setLedger(l, e.target.value)}
                          />
                          {l.open && !l.ledger.trim() && l.suggestion && (
                            <button type="button" className={`sr-suggest ${l.suggestion.confidence}`} title={l.suggestion.reason} onClick={() => useSuggestion(l)}>
                              <Wand2 size={12} /> {l.suggestion.ledger} <em>{CONFIDENCE[l.suggestion.confidence]}</em>
                            </button>
                          )}
                          {l.open && l.invoices.length > 0 && <small className="sr-inv">Settles {l.invoices.join(', ')}</small>}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
                {!rows.length && (
                  <tr>
                    <td colSpan={6} className="sr-empty">
                      Nothing here.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
            <datalist id={`${uid}-ledgers`}>
              {view.ledgers.slice(0, 2500).map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
          </div>

          <div className="sr-pager">
            <span>
              {shown.length ? `${(current - 1) * PAGE + 1}–${Math.min(current * PAGE, shown.length)} of ${shown.length}` : '0 lines'}
            </span>
            <span>
              <button type="button" onClick={() => setPage(current - 1)} disabled={current <= 1}>
                Previous
              </button>
              <button type="button" onClick={() => setPage(current + 1)} disabled={current >= pages}>
                Next
              </button>
            </span>
          </div>

          {error && (
            <p className="en-tally refused" role="alert">
              {error}
            </p>
          )}
          <p className="en-note">
            {allDone
              ? 'Every line of this statement is in TallyPrime.'
              : 'Approving sends each ticked line to TallyPrime: money in as a Receipt, money out as a Payment, and a Contra when the other ledger is cash or a bank account. Parties and ledgers must already exist in TallyPrime.'}
          </p>

          <footer className="modal-foot tight en-foot">
            <button type="button" className="btn-danger" onClick={remove} disabled={Boolean(busy)}>
              Delete
            </button>
            <div className="foot-actions">
              <button type="button" className="btn-cancel" onClick={close} disabled={busy === 'post'}>
                {allDone ? 'Close' : 'Cancel'}
              </button>
              {!allDone && (
                <button type="button" className="btn-cancel" onClick={save} disabled={Boolean(busy) || !dirty}>
                  {busy === 'save' && <Loader2 size={14} className="spin" />} Save
                </button>
              )}
              {!allDone && view.writeEnabled && (
                <button type="button" className="btn-primary" onClick={post} disabled={Boolean(busy) || !bank.trim() || toPost === 0}>
                  {busy === 'post' && <Loader2 size={14} className="spin" />} Approve &amp; post {toPost} {toPost === 1 ? 'line' : 'lines'}
                </button>
              )}
            </div>
          </footer>
        </>
      )}
    </Modal>
  );
}
