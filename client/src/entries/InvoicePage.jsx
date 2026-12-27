// "Create Sales Invoice": the full-page form behind every "Create Invoice" button.

import { useEffect, useId, useRef, useState } from 'react';
import { ArrowLeft, ChevronDown, Loader2, Pencil, Settings, Trash2, X } from 'lucide-react';
import { amountInWords, computeInvoice } from '../../../server/shared/invoice.js';
import { confirmDeleteEntry, createEntry, formatMoney2, getCompanyProfile, getEntryOptions, getInvoicePayments, saveCompanyProfile, updateEntry, workspaceId } from '../lib.js';
import SearchSelect from '../components/SearchSelect.jsx';
import { BusinessDetails } from './InvoiceFields.jsx';
import { openInvoiceWindow, showInvoice } from './invoicePrint.js';
import { draftToRow, emptyDraft, GODOWN, initialInvoice, invoiceErrors, invoicePayload, isDirtyDraft, rowToDraft } from './invoiceState.js';
import { AdditionalInfo, Field, OtherSection, ServiceSection, StockSection } from './invoiceSections.jsx';
import '@fontsource/lato/400.css';
import '@fontsource/lato/700.css';
import '../entries.css';
import './invoice.css';

/** Which list of the invoice each section adds to. */
const LIST = { stock: 'lines', service: 'services', other: 'others' };
const DRAFT_NAME = { stock: 'stock item', service: 'service', other: 'other ledger' };

// Kept apart for each client the administrator looks at: a remembered ledger must not travel to other books.
const scoped = (key) => (workspaceId() ? `${key}@${workspaceId()}` : key);
const remember = (key, value) => {
  try {
    localStorage.setItem(scoped(key), value);
  } catch {
    // A browser with storage switched off only loses the convenience.
  }
};
const recall = (key) => {
  try {
    return localStorage.getItem(scoped(key)) ?? '';
  } catch {
    return '';
  }
};

/** An amount in rupees, with the minus sign in front of the ₹. */
const rupees = (value) => `${value < 0 ? '-' : ''}₹${formatMoney2(Math.abs(value))}`;

/** The added rows of all three sections, as the panel on the right and the review list show them. */
function addedRows(inv) {
  const t = computeInvoice(inv);
  return [
    ...t.stock.map((r, index) => ({ kind: 'stock', index, name: r.item, detail: `${r.qty} ${r.unit} × ₹${formatMoney2(r.rate)}`.replace('  ', ' '), hsn: r.hsn, net: r.net, discount: r.discount, taxes: r.taxes })),
    ...t.services.map((r, index) => ({ kind: 'service', index, name: r.ledger, detail: 'Service', hsn: r.hsn, net: r.net, discount: r.discount, taxes: r.taxes })),
    ...t.others.map((r, index) => ({ kind: 'other', index, name: r.ledger, detail: 'Other ledger', hsn: '', net: r.amount, discount: 0, taxes: [] })),
  ];
}

function TotalsList({ totals }) {
  const rows = [
    ['Taxable value', totals.taxable],
    ...totals.taxes.map((t) => [t.ledger, t.amount]),
    ...(totals.other ? [['Other ledgers', totals.other]] : []),
    ...(totals.roundOff ? [['Round off', totals.roundOff]] : []),
  ];
  return (
    <dl className="ci-totals">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{rupees(value)}</dd>
        </div>
      ))}
      <div className="total">
        <dt>Total</dt>
        <dd>{rupees(totals.total)}</dd>
      </div>
    </dl>
  );
}

export default function InvoicePage({ entry, preset, onClose, onSaved, onChanged }) {
  const uid = useId();
  const [current, setCurrent] = useState(entry ?? null); // the saved entry, once there is one
  const [options, setOptions] = useState(null);
  const [inv, setInv] = useState(() => initialInvoice({ entry, preset: preset?.values, salesLedger: recall('ci.salesLedger') }));
  const [drafts, setDrafts] = useState(() => ({ stock: emptyDraft.stock(), service: emptyDraft.service(), other: emptyDraft.other() }));
  const [editing, setEditing] = useState(null); // { kind, index } of the added row being changed
  const [review, setReview] = useState(false);
  const [settings, setSettings] = useState(false);
  const [manualNumber, setManualNumber] = useState(() => recall('ci.manualNumber') === '1');
  const [business, setBusiness] = useState({});
  const [errors, setErrors] = useState([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [dirty, setDirty] = useState(false);
  const page = useRef(null);
  const customerInput = useRef(null);
  const sections = useRef(null);

  useEffect(() => {
    let alive = true;
    getEntryOptions()
      .then((o) => alive && setOptions(o))
      .catch(() => alive && setOptions({}));
    getCompanyProfile()
      .then((p) => alive && setBusiness((typed) => ({ ...p, ...typed })))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  // The page covers the dashboard: keep the one underneath still, and give the focus back on the way out.
  useEffect(() => {
    const before = document.activeElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    if (entry) page.current?.focus();
    else customerInput.current?.focus();
    return () => {
      document.body.style.overflow = overflow;
      before?.focus?.();
    };
  }, [entry]);

  const update = (patch) => {
    setInv((v) => ({ ...v, ...patch }));
    setDirty(true);
    setErrors([]);
  };
  const setDraft = (kind) => (patch) => {
    setDrafts((d) => ({ ...d, [kind]: { ...d[kind], ...patch } }));
    setDirty(true);
    setErrors([]);
  };

  const totals = computeInvoice(inv);
  const rows = addedRows(inv);
  const ready = Boolean(inv.party.trim() && inv.salesLedger.trim());
  const customers = (options?.customers ?? []).map((c) => c.name);
  const unknown = (value, names) => Boolean(value.trim()) && names.length > 0 && !names.some((n) => n.toLowerCase() === value.trim().toLowerCase());

  // Choosing a customer brings back the buyer and consignee typed on their last invoice.
  function setParty(party) {
    const past = options?.memory?.parties?.[party];
    update({
      party,
      ...(past ? { buyer: { ...inv.buyer, ...past.buyer }, ...(past.ship ? { ship: { ...inv.ship, ...past.ship }, shipSame: false } : {}) } : {}),
    });
  }

  function clearDraft(kind) {
    setDrafts((d) => ({ ...d, [kind]: emptyDraft[kind](GODOWN) }));
    if (editing?.kind === kind) setEditing(null);
    setErrors([]);
  }

  function add(kind) {
    const row = draftToRow(kind, drafts[kind]);
    const list = [...inv[LIST[kind]]];
    if (editing?.kind === kind) list[editing.index] = row;
    else list.push(row);
    update({ [LIST[kind]]: list });
    clearDraft(kind);
  }

  function editRow(kind, index) {
    setDrafts((d) => ({ ...d, [kind]: rowToDraft(kind, inv[LIST[kind]][index], GODOWN) }));
    setEditing({ kind, index });
    setReview(false);
    requestAnimationFrame(() => sections.current?.querySelector(`[data-section="${kind}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }

  function removeRow(kind, index) {
    update({ [LIST[kind]]: inv[LIST[kind]].filter((_, i) => i !== index) });
    if (editing?.kind === kind) clearDraft(kind); // the positions have moved
  }

  function next() {
    const found = invoiceErrors(inv);
    for (const kind of Object.keys(LIST)) {
      if (isDirtyDraft(kind, drafts[kind], GODOWN)) found.push(`The ${DRAFT_NAME[kind]} you typed is not added yet. Press Add, or Clear.`);
    }
    setErrors(found);
    if (!found.length) {
      setReview(true);
      page.current?.scrollTo({ top: 0 });
    }
  }

  function close() {
    if (saving) return;
    if (dirty && !window.confirm('Close without saving? What you have entered will be lost.')) return;
    onClose();
  }

  async function save(print) {
    setError('');
    setSaving(true);
    const win = print ? openInvoiceWindow() : null; // opened inside the click, or the browser blocks it
    try {
      const typed = manualNumber ? inv.number.trim() : '';
      const number = typed || current?.number || '';
      const group = options?.customers?.find((c) => c.name === inv.party.trim())?.group;
      const payload = invoicePayload(inv, { number, group });
      if (Object.values(business).some(Boolean)) await saveCompanyProfile(business);
      const channel = current ? undefined : preset?.channel;
      const saved = current ? await updateEntry(current.id, payload) : await createEntry('invoice', { ...payload, ...(channel ? { channel } : {}) });
      remember('ci.salesLedger', payload.details.salesLedger);
      // An invoice that is already in TallyPrime may have been paid in part: the copy shows the instalments and the balance now.
      if (print) showInvoice(win, saved, business, current ? await getInvoicePayments(saved.number) : null);
      if (saved.status === 'error') {
        // Saved, but TallyPrime refused it: stay here so the reason can be read and fixed.
        setCurrent(saved);
        setInv((v) => ({ ...v, number: saved.number }));
        setSaving(false);
        setDirty(false);
        setReview(false);
        page.current?.scrollTo({ top: 0 });
        onChanged?.();
        return;
      }
      const verb = current ? 'updated' : 'created';
      if (saved.status === 'posted') onSaved(`Invoice ${saved.number} ${verb} and sent to TallyPrime`, 'green');
      else if (saved.tallyError) onSaved(`Invoice ${verb}. TallyPrime could not be reached, so it will be sent when it is back.`, 'red');
      else onSaved(`Invoice ${verb}`, 'green');
    } catch (err) {
      win?.close();
      setError(err.message);
      setSaving(false);
    }
  }

  async function remove() {
    setSaving(true);
    try {
      if (await confirmDeleteEntry(current, 'invoice')) onSaved('Invoice deleted');
      else setSaving(false);
    } catch (err) {
      setError(err.message);
      setSaving(false);
    }
  }

  function onKeyDown(e) {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    e.preventDefault();
    if (settings) setSettings(false);
    else if (review) setReview(false);
    else close();
  }

  const title = review ? 'Review Sales Invoice' : current ? 'Edit Sales Invoice' : 'Create Sales Invoice';
  const shownNumber = current?.number || options?.nextInvoiceNumber || '';
  const sectionProps = (kind) => ({
    draft: drafts[kind],
    set: setDraft(kind),
    disabled: !ready,
    options: options ?? {},
    editing: editing?.kind === kind,
    dirty: isDirtyDraft(kind, drafts[kind], GODOWN),
    onClear: () => clearDraft(kind),
    onAdd: () => add(kind),
  });

  return (
    <div className="ci-page" role="dialog" aria-modal="true" aria-labelledby={`${uid}-title`} ref={page} tabIndex={-1} onKeyDown={onKeyDown}>
      <header className="ci-header">
        <button type="button" className="ci-close" onClick={close} aria-label="Close">
          <X size={24} strokeWidth={1.8} />
        </button>
        <h1 id={`${uid}-title`}>{title}</h1>
        <div className="ci-header-fields">
          <label className="ci-float">
            <span>
              Date<b className="ci-req">*</b>
            </span>
            <input type="date" value={inv.date} onChange={(e) => update({ date: e.target.value })} />
          </label>
          <label className="ci-float">
            <span>
              Voucher No<b className="ci-req">*</b>
            </span>
            <input
              value={manualNumber ? inv.number : shownNumber}
              placeholder={shownNumber || 'Auto'}
              readOnly={!manualNumber}
              maxLength={40}
              title={manualNumber ? undefined : 'Numbered automatically. Change this under the settings button.'}
              onChange={(e) => update({ number: e.target.value })}
            />
          </label>
          <button type="button" className="ci-gear" aria-label="Invoice settings" aria-expanded={settings} onClick={() => setSettings((s) => !s)}>
            <Settings size={25} strokeWidth={1.5} />
          </button>
          {current && (
            <button type="button" className="ci-gear danger" aria-label="Delete invoice" onClick={remove} disabled={saving}>
              <Trash2 size={21} strokeWidth={1.7} />
            </button>
          )}
        </div>
        {settings && (
          <div className="ci-settings">
            <label className="ci-check">
              <input
                type="checkbox"
                checked={manualNumber}
                onChange={(e) => {
                  setManualNumber(e.target.checked);
                  remember('ci.manualNumber', e.target.checked ? '1' : '');
                  if (e.target.checked && !inv.number) setInv((v) => ({ ...v, number: current?.number ?? '' }));
                }}
              />{' '}
              Type the voucher number myself
            </label>
            <BusinessDetails value={business} onChange={setBusiness} />
            <p className="ci-hint">Business details are saved with the next invoice and printed on every bill.</p>
          </div>
        )}
      </header>

      {current?.status === 'error' && (
        <div className="ci-alert" role="alert">
          <span>
            <b>TallyPrime did not accept this.</b> {current.tallyError} Fix it here and save again.
          </span>
        </div>
      )}
      {current && current.status !== 'error' && current.status !== 'posted' && current.tallyError && (
        <div className="ci-alert soft">
          <span>
            <b>Not in TallyPrime yet.</b> {current.tallyError}
          </span>
        </div>
      )}
      {options?.tallyWrite === false && (
        <div className="ci-alert soft">
          <span>Sending to TallyPrime is switched off, so this invoice stays in the dashboard only.</span>
        </div>
      )}
      {review ? (
        <main className="ci-card ci-review">
          <button type="button" className="ci-back" onClick={() => setReview(false)}>
            <ArrowLeft size={16} /> Back to the invoice
          </button>
          <div className="ci-review-head">
            <div>
              <h2>{inv.party}</h2>
              <p>
                {inv.voucherType} · {inv.salesLedger} · {inv.date.split('-').reverse().join('-')} · {manualNumber && inv.number ? inv.number : shownNumber || 'numbered when saved'}
              </p>
            </div>
          </div>
          <div className="ci-scroll">
            <table>
              <thead>
                <tr>
                  <th>Particulars</th>
                  <th>HSN</th>
                  <th className="n">Discount</th>
                  <th className="n">Taxes</th>
                  <th className="n">Amount</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={`${r.kind}-${r.index}`}>
                    <td>
                      {r.name}
                      <small>{r.detail}</small>
                    </td>
                    <td>{r.hsn}</td>
                    <td className="n">{r.discount ? formatMoney2(r.discount) : '—'}</td>
                    <td className="n">{r.taxes.length ? r.taxes.map((t) => <span key={t.ledger}>{`${t.ledger}: ${formatMoney2(t.amount)}`}</span>) : '—'}</td>
                    <td className="n">{formatMoney2(r.net)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="ci-review-foot">
            <div>
              <Field id={`${uid}-due`} label="Due date">
                <input id={`${uid}-due`} type="date" value={inv.dueDate} min={inv.date} onChange={(e) => update({ dueDate: e.target.value })} />
              </Field>
              <Field id={`${uid}-narration`} label="Narration (optional)">
                <textarea id={`${uid}-narration`} rows={3} maxLength={500} value={inv.narration} onChange={(e) => update({ narration: e.target.value })} />
              </Field>
              <p className="ci-words">{amountInWords(totals.total)}</p>
            </div>
            <TotalsList totals={totals} />
          </div>
          {error && <p className="ci-error">{error}</p>}
          <div className="ci-actions">
            <button type="button" className="ci-btn" onClick={() => setReview(false)} disabled={saving}>
              Back
            </button>
            <button type="button" className="ci-btn" onClick={() => save(true)} disabled={saving}>
              {current ? 'Save & print' : 'Create & print'}
            </button>
            <button type="button" className="ci-btn primary" onClick={() => save(false)} disabled={saving}>
              {saving && <Loader2 size={14} className="spin" />} {current ? 'Save changes' : 'Create invoice'}
            </button>
          </div>
        </main>
      ) : (
        <main className="ci-card">
          <div className="ci-pickers">
            <Field id={`${uid}-party`} label="Select Customer" warn={unknown(inv.party, customers) ? 'Not a customer in TallyPrime. Create the ledger first.' : ''}>
              <SearchSelect id={`${uid}-party`} inputRef={customerInput} icon value={inv.party} options={customers} placeholder="Search Customer Name" onChange={setParty} />
            </Field>
            <Field id={`${uid}-ledger`} label="Select Ledger" warn={unknown(inv.salesLedger, options?.salesLedgers ?? []) ? 'Not a sales ledger in TallyPrime' : ''}>
              <SearchSelect id={`${uid}-ledger`} icon value={inv.salesLedger} options={options?.salesLedgers ?? []} placeholder="Search Sales Ledger" onChange={(salesLedger) => update({ salesLedger })} />
            </Field>
            <Field id={`${uid}-type`} label="Select Voucher Type">
              <span className="ci-select">
                <select id={`${uid}-type`} value={inv.voucherType} disabled={Boolean(current?.tallyId)} onChange={(e) => update({ voucherType: e.target.value })}>
                  {[...new Set([...(options?.voucherTypes ?? ['Sales']), inv.voucherType])].map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
                <ChevronDown size={16} aria-hidden="true" />
              </span>
            </Field>
          </div>

          <div className="ci-grid">
            <div className="ci-main" ref={sections} title={ready ? undefined : 'Select the customer and the sales ledger to start adding items'}>
              <div data-section="stock">
                <StockSection {...sectionProps('stock')} />
              </div>
              <div data-section="service">
                <ServiceSection {...sectionProps('service')} />
              </div>
              <div data-section="other">
                <OtherSection {...sectionProps('other')} />
              </div>
              <AdditionalInfo inv={inv} update={update} />
            </div>

            <aside className="ci-side">
              <section className="ci-box">
                <header>
                  <h2>Added Items</h2>
                  <strong aria-live="polite">: ₹{formatMoney2(totals.total)}</strong>
                </header>
                {rows.length ? (
                  <>
                    <ul className="ci-added">
                      {rows.map((r) => (
                        <li key={`${r.kind}-${r.index}`} className={editing?.kind === r.kind && editing.index === r.index ? 'editing' : undefined}>
                          <div>
                            <b>{r.name}</b>
                            <small>{r.detail}</small>
                          </div>
                          <span>{rupees(r.net)}</span>
                          <button type="button" aria-label={`Change ${r.name}`} onClick={() => editRow(r.kind, r.index)}>
                            <Pencil size={14} />
                          </button>
                          <button type="button" aria-label={`Remove ${r.name}`} onClick={() => removeRow(r.kind, r.index)}>
                            <Trash2 size={14} />
                          </button>
                        </li>
                      ))}
                    </ul>
                    <TotalsList totals={totals} />
                  </>
                ) : (
                  <p className="ci-empty">No items added yet</p>
                )}
                {errors.length > 0 && (
                  <ul className="ci-errors" role="alert">
                    {errors.map((message) => (
                      <li key={message}>{message}</li>
                    ))}
                  </ul>
                )}
                <button type="button" className="ci-next" onClick={next} disabled={!rows.length}>
                  Next
                </button>
              </section>
            </aside>
          </div>
        </main>
      )}
    </div>
  );
}
