// The blue sections of the Create Sales Invoice screen: Stock Items, Service, Other Ledger and Additional Information.
// E-Invoice and E-Way Bill are left out: TallyPrime generates them itself, they cannot be entered into it.

import { useId, useState } from 'react';
import { Check, ChevronDown, X } from 'lucide-react';
import SearchSelect from '../components/SearchSelect.jsx';
import { formatAmount, formatMoney2 } from '../lib.js';
import { draftTotals, emptyTaxRow } from './invoiceState.js';

const decimal = (v) => v.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1').slice(0, 12);
const signedDecimal = (v) => (v.trimStart().startsWith('-') ? '-' : '') + decimal(v);
const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** True when something was typed that is not one of the names TallyPrime has. */
const unknown = (value, names) => Boolean(value.trim()) && names.length > 0 && !names.some((n) => same(n, value));

export function Panel({ title, children }) {
  const [open, setOpen] = useState(true);
  const id = useId();
  return (
    <section className="ci-panel">
      <h2>
        <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
          <span className={`ci-tri${open ? '' : ' shut'}`} aria-hidden="true" /> {title}
        </button>
      </h2>
      <div className="ci-panel-body" id={id} hidden={!open}>
        {children}
      </div>
    </section>
  );
}

export function Switch({ checked, onChange, label, small, disabled }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={`ci-switch${small ? ' small' : ''}`}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <i />
    </button>
  );
}

export function Field({ id, label, required, note, warn, className = '', children }) {
  return (
    <div className={`ci-field ${className}`}>
      <label htmlFor={id}>
        {label}
        {required && <b className="ci-req">*</b>}
        {note && <small>{note}</small>}
      </label>
      {children}
      {warn && <span className="ci-warn">{warn}</span>}
    </div>
  );
}

function Summary({ grossLabel, totals, discount = true }) {
  return (
    <dl className="ci-summary">
      <div>
        <dt>{grossLabel}</dt>
        <dd>₹ {formatMoney2(totals.gross)}</dd>
      </div>
      {discount && (
        <div>
          <dt>TOTAL DISCOUNT</dt>
          <dd>₹ {formatAmount(totals.discount)}</dd>
        </div>
      )}
      {totals.taxes.map((t, i) => (
        <div key={`${t.ledger}-${i}`} className="tax">
          <dt>
            {t.ledger}
            {t.pct > 0 && ` (${t.pct}%)`}
          </dt>
          <dd>₹ {formatMoney2(t.amount)}</dd>
        </div>
      ))}
      <div className="total">
        <dt>Total</dt>
        <dd>₹ {formatMoney2(totals.total)}</dd>
      </div>
    </dl>
  );
}

function Actions({ ready, dirty, editing, onClear, onAdd }) {
  return (
    <div className="ci-actions">
      <button type="button" className="ci-btn" onClick={onClear} disabled={!dirty && !editing}>
        Clear
      </button>
      <button type="button" className="ci-btn primary" onClick={onAdd} disabled={!ready} title={ready ? undefined : 'Fill in the fields marked * first'}>
        {editing ? 'Update' : 'Add'}
      </button>
    </div>
  );
}

/** A tax ledger often says its rate ("Output CGST @9%"); then the box does not have to be typed. */
const rateInName = (name) => /(\d+(?:\.\d+)?)\s*%/.exec(name)?.[1] ?? '';

/** Discount, taxes and description: the same for a stock item and a service. */
function Pricing({ draft, set, taxLedgers, disabled }) {
  const uid = useId();
  const totals = draftTotals(draft.item !== undefined ? 'stock' : 'service', draft);
  const row = draft.taxRow;
  const setRow = (patch) => set({ taxRow: { ...row, ...patch } });
  const pct = Number(row.pct) > 0;
  // What the tax in the boxes comes to, before it is added.
  const computed = pct ? draftTotals(draft.item !== undefined ? 'stock' : 'service', { ...draft, taxes: [], taxRow: { ...row, ledger: row.ledger || 'Tax' } }).tax : 0;
  const canAdd = !disabled && row.ledger.trim() && (pct || Number(row.amount) > 0);
  const addTax = () => set({ taxes: [...draft.taxes, row], taxRow: emptyTaxRow() });

  return (
    <>
      <div className="ci-discount">
        <Field label="Give Discount">
          <Switch small label="Give discount" checked={draft.discountOn} disabled={disabled} onChange={(on) => set({ discountOn: on, disc: on ? draft.disc : '' })} />
        </Field>
        <Field id={`${uid}-disc`} label="Discount">
          <span className="ci-addon">
            <input
              id={`${uid}-disc`}
              inputMode="decimal"
              value={draft.disc}
              placeholder="0"
              disabled={disabled || !draft.discountOn}
              onChange={(e) => set({ disc: decimal(e.target.value) })}
            />
            <select aria-label="Discount in percent or rupees" value={draft.discMode} disabled={disabled || !draft.discountOn} onChange={(e) => set({ discMode: e.target.value })}>
              <option value="pct">%</option>
              <option value="amt">₹</option>
            </select>
          </span>
        </Field>
        <Field id={`${uid}-total-disc`} label="Total Discount">
          <input id={`${uid}-total-disc`} value={formatAmount(totals.discount)} readOnly tabIndex={-1} className="ci-readonly" />
        </Field>
        <Field label="Calculate Tax After Discount">
          <Switch small label="Calculate tax after discount" checked={draft.taxAfterDiscount} disabled={disabled} onChange={(on) => set({ taxAfterDiscount: on })} />
        </Field>
      </div>

      <div className="ci-tax">
        <Field id={`${uid}-tax`} label="Tax Ledger" warn={unknown(row.ledger, taxLedgers) ? 'Not a tax ledger in TallyPrime' : ''}>
          <SearchSelect
            id={`${uid}-tax`}
            value={row.ledger}
            options={taxLedgers}
            placeholder="Search tax ledger"
            disabled={disabled}
            onChange={(ledger) => setRow({ ledger, pct: rateInName(ledger) || row.pct })}
          />
        </Field>
        <Field id={`${uid}-pct`} label="Tax %">
          <input id={`${uid}-pct`} inputMode="decimal" value={row.pct} placeholder="0" disabled={disabled} onChange={(e) => setRow({ pct: decimal(e.target.value), amount: '' })} />
        </Field>
        <Field id={`${uid}-amt`} label="Tax Amount">
          <input
            id={`${uid}-amt`}
            inputMode="decimal"
            value={pct ? formatMoney2(computed) : row.amount}
            placeholder="0.00"
            disabled={disabled}
            readOnly={pct}
            className={pct ? 'ci-readonly' : undefined}
            onChange={(e) => setRow({ amount: decimal(e.target.value) })}
          />
        </Field>
        <button type="button" className="ci-btn ci-addtax" onClick={addTax} disabled={!canAdd}>
          Add Tax
        </button>
      </div>

      {draft.taxes.length > 0 && (
        <ul className="ci-chips" aria-label="Taxes added">
          {draft.taxes.map((t, i) => (
            <li key={`${t.ledger}-${i}`}>
              {t.ledger} {Number(t.pct) > 0 ? `${t.pct}%` : `₹${formatAmount(t.amount)}`}
              <button type="button" aria-label={`Remove ${t.ledger}`} onClick={() => set({ taxes: draft.taxes.filter((_, j) => j !== i) })}>
                <X size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}

      <Field id={`${uid}-desc`} label="Description (optional)">
        <textarea id={`${uid}-desc`} rows={2} maxLength={300} value={draft.description} placeholder="Description (optional)" disabled={disabled} onChange={(e) => set({ description: e.target.value })} />
      </Field>
    </>
  );
}

export function StockSection({ draft, set, disabled, options, editing, dirty, onClear, onAdd }) {
  const uid = useId();
  const items = (options.stockItems ?? []).map((s) => s.name);
  const godowns = options.godowns ?? [];
  const ready = !disabled && draft.item.trim() && draft.godown.trim() && Number(draft.qty) > 0 && Number(draft.rate) > 0 && draft.hsn.trim();

  // Choosing an item brings its unit, and the price, HSN code and taxes of the last invoice it was on.
  function setItem(name) {
    const item = options.stockItems?.find((s) => same(s.name, name));
    const past = item && options.memory?.items?.[item.name];
    set({
      item: name,
      unit: item?.unit ?? '',
      ...(past && !draft.rate ? { rate: String(past.rate ?? '') } : {}),
      ...(past && !draft.hsn ? { hsn: past.hsn } : {}),
      ...(past && !draft.taxes.length ? { taxes: past.taxes.filter((t) => Number(t.pct) > 0).map((t) => ({ ledger: t.ledger, pct: t.pct, amount: '' })) } : {}),
    });
  }

  return (
    <Panel title="Stock Items">
      <div className="ci-row ci-stock-row">
        <Field id={`${uid}-item`} label="Search Stock Item" required warn={unknown(draft.item, items) ? 'Not a stock item in TallyPrime. Create it first.' : ''}>
          <SearchSelect id={`${uid}-item`} value={draft.item} options={items} placeholder="Search stock item..." disabled={disabled} onChange={setItem} />
        </Field>
        <Field id={`${uid}-godown`} label="Godown" required warn={unknown(draft.godown, godowns) ? 'Not a godown in TallyPrime' : ''}>
          <SearchSelect id={`${uid}-godown`} value={draft.godown} options={godowns} placeholder="Main Location" disabled={disabled} onChange={(godown) => set({ godown })} />
        </Field>
        <Field id={`${uid}-qty`} label="Quantity" required>
          <span className="ci-suffix">
            <input id={`${uid}-qty`} inputMode="decimal" value={draft.qty} placeholder="1" disabled={disabled} onChange={(e) => set({ qty: decimal(e.target.value) })} />
            {draft.unit && <em>{draft.unit}</em>}
          </span>
        </Field>
        <Field id={`${uid}-rate`} label="Price Per Unit" required>
          <input id={`${uid}-rate`} inputMode="decimal" value={draft.rate} placeholder="0.00" disabled={disabled} onChange={(e) => set({ rate: decimal(e.target.value) })} />
        </Field>
        <Field id={`${uid}-hsn`} label="HSN Code" required>
          <input id={`${uid}-hsn`} maxLength={20} value={draft.hsn} placeholder="HSN Code" disabled={disabled} onChange={(e) => set({ hsn: e.target.value })} />
        </Field>
      </div>
      <div className="ci-split">
        <div>
          <Pricing draft={draft} set={set} taxLedgers={options.taxLedgers ?? []} disabled={disabled} />
        </div>
        <Summary grossLabel="GROSS PRICE * QTY" totals={draftTotals('stock', draft)} />
      </div>
      <Actions ready={ready} dirty={dirty} editing={editing} onClear={onClear} onAdd={onAdd} />
    </Panel>
  );
}

export function ServiceSection({ draft, set, disabled, options, editing, dirty, onClear, onAdd }) {
  const uid = useId();
  const ledgers = options.ledgers ?? [];
  const ready = !disabled && draft.ledger.trim() && Number(draft.price) > 0 && draft.hsn.trim();

  function setLedger(name) {
    const past = options.memory?.services?.[name];
    set({
      ledger: name,
      ...(past && !draft.price ? { price: String(past.price ?? '') } : {}),
      ...(past && !draft.hsn ? { hsn: past.hsn } : {}),
      ...(past && !draft.taxes.length ? { taxes: past.taxes.filter((t) => Number(t.pct) > 0).map((t) => ({ ledger: t.ledger, pct: t.pct, amount: '' })) } : {}),
    });
  }

  return (
    <Panel title="Service">
      <div className="ci-row ci-service-row">
        <Field id={`${uid}-ledger`} label="Search Ledger" required warn={unknown(draft.ledger, ledgers) ? 'Not a ledger in TallyPrime. Create it first.' : ''}>
          <SearchSelect id={`${uid}-ledger`} value={draft.ledger} options={ledgers} placeholder="Search ledger" disabled={disabled} onChange={setLedger} />
        </Field>
        <Field id={`${uid}-price`} label="Price" required>
          <input id={`${uid}-price`} inputMode="decimal" value={draft.price} placeholder="0.00" disabled={disabled} onChange={(e) => set({ price: decimal(e.target.value) })} />
        </Field>
        <Field id={`${uid}-hsn`} label="HSN Code" required>
          <input id={`${uid}-hsn`} maxLength={20} value={draft.hsn} placeholder="HSN Code" disabled={disabled} onChange={(e) => set({ hsn: e.target.value })} />
        </Field>
      </div>
      <div className="ci-split">
        <div>
          <Pricing draft={draft} set={set} taxLedgers={options.taxLedgers ?? []} disabled={disabled} />
        </div>
        <Summary grossLabel="GROSS PRICE" totals={draftTotals('service', draft)} />
      </div>
      <Actions ready={ready} dirty={dirty} editing={editing} onClear={onClear} onAdd={onAdd} />
    </Panel>
  );
}

export function OtherSection({ draft, set, disabled, options, editing, dirty, onClear, onAdd }) {
  const uid = useId();
  const ledgers = options.ledgers ?? [];
  const ready = !disabled && draft.ledger.trim() && Number(draft.amount) !== 0 && !Number.isNaN(Number(draft.amount));

  return (
    <Panel title="Other Ledger">
      <div className="ci-other">
        <Field id={`${uid}-ledger`} label="Ledger Name" warn={unknown(draft.ledger, ledgers) ? 'Not a ledger in TallyPrime. Create it first.' : ''}>
          <SearchSelect id={`${uid}-ledger`} value={draft.ledger} options={ledgers} placeholder="Search ledger" disabled={disabled} onChange={(ledger) => set({ ledger })} />
        </Field>
        <Field id={`${uid}-amount`} label="Amount">
          <input
            id={`${uid}-amount`}
            inputMode="decimal"
            value={draft.amount}
            placeholder="0.00"
            title="Use a minus sign for a ledger that reduces the total, such as a discount"
            disabled={disabled}
            onChange={(e) => set({ amount: signedDecimal(e.target.value) })}
          />
        </Field>
        <div>
          <Summary grossLabel="GROSS PRICE" totals={draftTotals('other', draft)} discount={false} />
          <Actions ready={ready} dirty={dirty} editing={editing} onClear={onClear} onAdd={onAdd} />
        </div>
      </div>
    </Panel>
  );
}

// ------------------------------------------------------ additional information

const STATES = [
  'Andaman & Nicobar Islands', 'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chandigarh', 'Chhattisgarh',
  'Dadra & Nagar Haveli and Daman & Diu', 'Delhi', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jammu & Kashmir', 'Jharkhand',
  'Karnataka', 'Kerala', 'Ladakh', 'Lakshadweep', 'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland',
  'Odisha', 'Puducherry', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal',
];

const f = (key, label, extra = {}) => ({ key, label, ...extra });
const date = (key, label) => f(key, label, { type: 'date' });
const state = (key, label) => f(key, label, { options: ['', ...STATES], blank: 'Select state' });

const TABS = [
  {
    group: 'order',
    title: 'Order Details',
    fields: [
      f('number', 'Order Number', { placeholder: 'Buyer’s order number' }),
      date('date', 'Order Date'),
      f('terms', 'Mode/Terms of Payment', { placeholder: 'For example, 30 days' }),
      f('reference', 'Other References'),
      f('deliveryTerms', 'Terms of Delivery', { type: 'textarea' }),
    ],
  },
  {
    group: 'dispatch',
    title: 'Dispatch Details',
    fields: [
      f('noteNo', 'Delivery Note No.'),
      date('noteDate', 'Delivery Note Date'),
      f('docNo', 'Dispatch Doc. No.'),
      f('through', 'Dispatched Through'),
      f('destination', 'Destination'),
      f('carrier', 'Carrier Name/Agent'),
      f('billNo', 'Bill of Lading/LR-RR No.'),
      date('billDate', 'LR-RR Date'),
      f('vehicle', 'Motor Vehicle No.'),
    ],
  },
  {
    group: 'ship',
    title: 'Ship Details',
    fields: [
      f('name', 'Consignee Name'),
      f('mailingName', 'Mailing Name'),
      f('gstin', 'GSTIN'),
      f('address', 'Address', { type: 'textarea' }),
      state('state', 'State'),
      f('pincode', 'Pincode'),
    ],
  },
  {
    group: 'buyer',
    title: 'Buyer Details',
    fields: [
      f('name', 'Buyer Name'),
      f('mailingName', 'Mailing Name'),
      f('gstin', 'GSTIN'),
      f('address', 'Address', { type: 'textarea' }),
      state('state', 'State'),
      f('pincode', 'Pincode'),
      f('country', 'Country'),
      f('registrationType', 'GST Registration Type', { options: ['', 'Regular', 'Composition', 'Consumer', 'Unregistered/Consumer'], blank: 'Select type' }),
      state('placeOfSupply', 'Place of Supply'),
    ],
  },
];

/** Whether a block holds anything beyond its starting values. */
const hasDetails = (group, values) => Object.entries(values).some(([k, v]) => String(v).trim() && !(group === 'buyer' && k === 'country' && v === 'India'));

export function AdditionalInfo({ inv, update }) {
  const uid = useId();
  const [tab, setTab] = useState('order');
  const current = TABS.find((t) => t.group === tab);
  const values = inv[tab];
  const off = tab === 'ship' && inv.shipSame;
  const [added, setAdded] = useState({});

  const set = (key, value) => {
    update({ [tab]: { ...values, [key]: value } });
    setAdded((a) => ({ ...a, [tab]: false }));
  };
  const clear = () => {
    const empty = Object.fromEntries(Object.keys(values).map((k) => [k, tab === 'buyer' && k === 'country' ? 'India' : '']));
    update({ [tab]: empty });
    setAdded((a) => ({ ...a, [tab]: false }));
  };
  return (
    <Panel title="Additional Information">
      <div className="ci-tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.group} type="button" role="tab" id={`${uid}-tab-${t.group}`} aria-selected={tab === t.group} aria-controls={`${uid}-panel`} onClick={() => setTab(t.group)}>
            {t.title}
            {added[t.group] && <Check size={13} aria-label="added" />}
          </button>
        ))}
      </div>

      <div role="tabpanel" id={`${uid}-panel`} aria-labelledby={`${uid}-tab-${tab}`}>
        {tab === 'ship' && (
          <label className="ci-check">
            <input type="checkbox" checked={inv.shipSame} onChange={(e) => update({ shipSame: e.target.checked })} /> Ship to the buyer’s address
          </label>
        )}
        <div className="ci-info">
          {current.fields.map((field, i) => {
            if (field.divider) return <hr key={`d${i}`} />;
            const id = `${uid}-${tab}-${field.key}`;
            const value = values[field.key];
            return (
              <Field key={field.key} id={id} label={field.label} note={field.note} className={field.type === 'textarea' ? 'wide' : ''}>
                {field.options ? (
                  <span className="ci-select">
                    <select id={id} value={value} disabled={off} onChange={(e) => set(field.key, e.target.value)}>
                      {field.options.map((o) => (
                        <option key={o} value={o}>
                          {o || field.blank}
                        </option>
                      ))}
                    </select>
                    <ChevronDown size={15} aria-hidden="true" />
                  </span>
                ) : field.type === 'textarea' ? (
                  <textarea id={id} rows={2} maxLength={300} value={value} disabled={off} onChange={(e) => set(field.key, e.target.value)} />
                ) : (
                  <input
                    id={id}
                    type={field.type === 'date' ? 'date' : 'text'}
                    inputMode={field.type === 'number' ? 'numeric' : undefined}
                    maxLength={field.type === 'date' ? undefined : 120}
                    value={value}
                    placeholder={field.placeholder || field.label}
                    disabled={off}
                    onChange={(e) => set(field.key, field.type === 'number' ? e.target.value.replace(/\D/g, '').slice(0, 5) : e.target.value)}
                  />
                )}
              </Field>
            );
          })}
        </div>
        <div className="ci-actions">
          <button type="button" className="ci-btn" onClick={clear} disabled={off || !hasDetails(tab, values)}>
            Clear
          </button>
          <button type="button" className="ci-btn primary" onClick={() => setAdded((a) => ({ ...a, [tab]: true }))} disabled={off || !hasDetails(tab, values)}>
            Add
          </button>
        </div>
      </div>
    </Panel>
  );
}
