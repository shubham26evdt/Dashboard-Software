import { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Plus, X } from 'lucide-react';
import { formatDay, getStock, sortRows, useLiveData, useToast } from '../lib.js';
import { DateRange, SelectBox, SortTh, Toast } from '../components/ui.jsx';
import { downloadXlsx } from '../exportFiles.js';
import Fab from '../components/Fab.jsx';
import { useEntryList } from './Entries.jsx';
import { useAuth } from '../auth.jsx';
import '../sales.css';
import '../stock.css';

const PAGE = 50;

// ---------------------------------------------------------------- numbers

/** 205919.35 -> "2,05,919.35" (Indian grouping, paise only when there are some). */
const qtyText = (n) => (Number(n) || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });

/** Whole rupees with Indian grouping; a negative keeps its minus sign. */
function wholeText(n) {
  const v = Math.round(Number(n) || 0);
  return (v === 0 ? 0 : v).toLocaleString('en-IN');
}

/** "2,05,919.35 Gms", or a plain 0 when there is none. */
const withUnit = (n, unit) => (Number(n) ? `${qtyText(n)} ${unit}`.trim() : '0');

/** "1,766/Qty", or a plain 0 when there is no price. */
const perUnit = (n, unit) => (Math.round(Number(n) || 0) ? `${wholeText(n)}/${unit}`.replace(/\/$/, '') : '0');

const INVENTORY = [
  { value: 'in', label: 'In stock', test: (i) => i.qty > 0 },
  { value: 'out', label: 'Out of stock', test: (i) => i.qty === 0 },
  { value: 'negative', label: 'Negative stock', test: (i) => i.qty < 0 },
  { value: 'unsold', label: 'Not sold in this period', test: (i) => i.qtySold === 0, needsSales: true },
];

// ----------------------------------------------------------------- filters

/** A field that opens a list of checkboxes; empty means "everything". */
function MultiFilter({ label, options, value, onChange }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => !box.current?.contains(e.target) && setOpen(false);
    const onKey = (e) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const shown = value.length === 0 ? '' : value.length <= 2 ? value.join(', ') : `${value.length} selected`;
  const toggle = (name) => onChange(value.includes(name) ? value.filter((v) => v !== name) : [...value, name]);

  return (
    <div className="stk-multi" ref={box}>
      <button type="button" className={`stk-field${shown ? ' has' : ''}`} aria-haspopup="true" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span>{shown || label}</span>
      </button>
      {value.length > 0 && (
        <button type="button" className="stk-clear" aria-label={`Clear ${label}`} onClick={() => onChange([])}>
          <X size={14} />
        </button>
      )}
      {open && (
        <div className="stk-menu" role="group" aria-label={label}>
          {options.length ? (
            options.map((name) => (
              <label key={name}>
                <input type="checkbox" checked={value.includes(name)} onChange={() => toggle(name)} />
                <span>{name}</span>
              </label>
            ))
          ) : (
            <p>Nothing to choose from.</p>
          )}
        </div>
      )}
    </div>
  );
}

// -------------------------------------------------------------------- page

/**
 * Stock Items: every item with what was sold (in the chosen period) and what is in stock now, from
 * TallyPrime. Items added here with "Add Stock Item" are kept in the dashboard only and listed too.
 */
export default function StockItems({ params }) {
  const [toast, notify] = useToast();
  const list = useEntryList('stock-item', notify);
  const { can } = useAuth();
  const costs = can('stock.cost'); // values and cost prices
  const [range, setRange] = useState({ from: '', to: '' });
  const { data, error, reload } = useLiveData(() => getStock(range));
  const [query, setQuery] = useState(params.get('q') ?? '');
  const [inventory, setInventory] = useState('');
  const [groups, setGroups] = useState([]);
  const [categories, setCategories] = useState([]);
  const [sort, setSort] = useState({ key: 'name', dir: 'asc' });
  const [limit, setLimit] = useState(PAGE);

  // The sold figures depend on the period, so a new period is asked of the server.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    reload();
  }, [range.from, range.to]); // eslint-disable-line react-hooks/exhaustive-deps

  const salesAvailable = Boolean(data?.salesAvailable);

  /** The items TallyPrime returned, plus the ones added here that it does not have (yet). */
  const items = useMemo(() => {
    if (!data) return [];
    const known = new Set(data.items.map((i) => i.name.toLowerCase()));
    const added = (list.entries ?? [])
      .filter((e) => !known.has(e.party.toLowerCase()))
      .map((e) => ({
        name: e.party,
        group: e.details.group ?? '',
        category: '',
        unit: e.details.unit ?? '',
        qty: Number(e.details.openingQty) || 0,
        value: e.amount,
        qtySold: 0,
        salesValue: 0,
        avgSalesPrice: 0,
        avgCostPrice: Number(e.details.openingRate) || 0,
        lastSaleDate: null,
        entry: e,
      }));
    return [...data.items, ...added];
  }, [data, list.entries]);

  const groupOptions = useMemo(() => [...new Set(items.map((i) => i.group).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [items]);
  const categoryOptions = data?.categories ?? [];

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const inventoryTest = INVENTORY.find((o) => o.value === inventory)?.test;
    const kept = items.filter(
      (i) =>
        (!q || i.name.toLowerCase().includes(q)) &&
        (!groups.length || groups.includes(i.group)) &&
        (!categories.length || categories.includes(i.category)) &&
        (!inventoryTest || inventoryTest(i)),
    );
    return sortRows(kept, sort);
  }, [items, query, inventory, groups, categories, sort]);

  useEffect(() => setLimit(PAGE), [query, inventory, groups, categories, sort, range.from, range.to]);

  function exportExcel() {
    if (!rows.length) return notify('Nothing to export', 'red');
    const sold = (value) => (salesAvailable ? value : '');
    downloadXlsx(
      'stock-items.xlsx',
      [
        ['Item name', 'Group', 'Category', 'Unit', 'Qty sold', 'Qty in stock', 'Sales by value', 'Inventory value', 'Avg sales price', 'Avg cost price', 'Last sale date'],
        ...rows.map((r) => [r.name, r.group, r.category, r.unit, sold(r.qtySold), r.qty, sold(r.salesValue), r.value, sold(r.avgSalesPrice), r.avgCostPrice, r.lastSaleDate ?? '']),
      ],
      'Stock items',
    );
    notify(`Exported ${rows.length} item${rows.length === 1 ? '' : 's'} to Excel`);
  }

  const dash = (text) => (salesAvailable ? text : '—');

  return (
    <div className="page sales-page stk-page">
      <div className="stk-top">
        <label className="sl-search">
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search Items" aria-label="Search items" />
        </label>
        <DateRange from={range.from} to={range.to} onChange={setRange} label="Sales period" />
        <div className="stk-actions">
          {can('create.stock-item') && (
            <button type="button" className="stk-add" onClick={() => list.create()}>
              <Plus size={19} strokeWidth={2.6} /> Add Stock Item
            </button>
          )}
          <button type="button" className="sl-btn-light export-excel" onClick={exportExcel} disabled={!rows.length}>
            Export Excel
          </button>
        </div>
      </div>

      <div className="stk-filters">
        <SelectBox
          className={`stk-select${inventory ? '' : ' empty'}`}
          value={inventory}
          onChange={setInventory}
          placeholder="Filter Via Inventory"
          ariaLabel="Filter via inventory"
          options={INVENTORY.filter((o) => salesAvailable || !o.needsSales).map(({ value, label }) => ({ value, label }))}
        />
        <MultiFilter label="Filter Via Group" options={groupOptions} value={groups} onChange={setGroups} />
        <MultiFilter label="Filter Via Category" options={categoryOptions} value={categories} onChange={setCategories} />
      </div>

      {!data ? (
        <div className="loading-card">{error ? error.message : <><Loader2 className="spin" size={16} /> Loading stock items from TallyPrime…</>}</div>
      ) : !data.available && !items.length ? (
        <div className="sl-empty">
          <strong>TallyPrime did not return any stock items</strong>
          <p>Stock items come from the inventory of the company. If this company keeps no inventory, or the request was refused, there is nothing to show here. “Add Stock Item” keeps an item in the dashboard.</p>
        </div>
      ) : (
        <>
          <div className="sl-table-wrap">
            <table className="sl-table stk-table">
              <thead>
                <tr>
                  <SortTh label="ITEM NAME" sortKey="name" sort={sort} onSort={setSort} defaultDir="asc" />
                  <SortTh label="QTY SOLD" sortKey="qtySold" sort={sort} onSort={setSort} />
                  <SortTh label="QTY IN STOCK" sortKey="qty" sort={sort} onSort={setSort} />
                  <SortTh label="SALES BY VALUE" sortKey="salesValue" sort={sort} onSort={setSort} />
                  {costs && <SortTh label="INVENTORY VALUE" sortKey="value" sort={sort} onSort={setSort} />}
                  <SortTh label="AVG SALES PRICE" sortKey="avgSalesPrice" sort={sort} onSort={setSort} />
                  {costs && <SortTh label="AVG COST PRICE" sortKey="avgCostPrice" sort={sort} onSort={setSort} />}
                  <SortTh label="LAST SALE DATE" sortKey="lastSaleDate" sort={sort} onSort={setSort} />
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, limit).map((r) => (
                  <tr
                    key={r.entry ? r.entry.id : r.name}
                    className={r.entry ? 'stk-own' : undefined}
                    tabIndex={r.entry ? 0 : undefined}
                    aria-label={r.entry ? `Edit ${r.name}` : undefined}
                    onClick={r.entry ? () => list.edit(r.entry) : undefined}
                    onKeyDown={r.entry ? (e) => e.key === 'Enter' && list.edit(r.entry) : undefined}
                  >
                    <td className="wrap">
                      {r.name}
                      {r.entry && (
                        <span
                          className="stk-tag"
                          title={r.entry.tallyError ? `Added in the dashboard, not in TallyPrime yet: ${r.entry.tallyError}` : 'Added in the dashboard. It is not in TallyPrime.'}
                        >
                          {r.entry.status === 'error' ? 'Refused' : 'Not synced'}
                        </span>
                      )}
                    </td>
                    <td>{dash(withUnit(r.qtySold, r.unit))}</td>
                    <td className={r.qty < 0 ? 'neg' : undefined}>{withUnit(r.qty, r.unit)}</td>
                    <td>{dash(wholeText(r.salesValue))}</td>
                    {costs && <td className={r.value < 0 ? 'neg' : undefined}>{wholeText(r.value)}</td>}
                    <td>{dash(perUnit(r.avgSalesPrice, r.unit))}</td>
                    {costs && <td>{perUnit(r.avgCostPrice, r.unit)}</td>}
                    <td>{r.lastSaleDate ?? (salesAvailable ? '' : '—')}</td>
                  </tr>
                ))}
                {!rows.length && (
                  <tr>
                    <td colSpan={costs ? 8 : 6} className="empty">
                      No stock items match these filters.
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
          <p className="stk-note">
            {!salesAvailable
              ? 'TallyPrime did not return the sales lines, so the sold figures are not available.'
              : range.from || range.to
                ? 'Sold figures count the sales dated in the period chosen above. Stock and inventory value are as of now.'
                : `Sold figures count sales from ${formatDay(data.salesSince)} until today; pick a period above to narrow them. Stock and inventory value are as of now.`}
          </p>
        </>
      )}
      {list.host}
      <Fab />
      <Toast toast={toast} />
    </div>
  );
}
