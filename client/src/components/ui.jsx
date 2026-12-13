import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, X } from 'lucide-react';
import '../datepicker.css';

// ------------------------------------------------------------ channel icons

export function WhatsAppIcon({ size = 18, color = '#25D366' }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="none"
        stroke={color}
        strokeWidth="1.7"
        strokeLinejoin="round"
        d="M12 2.6a9.4 9.4 0 0 0-8.1 14.2L2.7 21.3l4.6-1.2A9.4 9.4 0 1 0 12 2.6z"
      />
      <path
        fill={color}
        d="M8.7 7.1c.2-.4.4-.4.6-.4h.5c.2 0 .4 0 .6.5l.8 1.9c.1.2.1.4 0 .6l-.4.6-.4.4c-.1.2-.2.3 0 .6.2.3.8 1.3 1.7 2.1 1.1 1 2 1.3 2.3 1.4.3.1.5.1.6-.1l.8-1c.2-.2.3-.2.6-.1l1.8.9c.3.1.4.2.5.3 0 .1 0 .8-.3 1.5s-1.5 1.3-2.1 1.3c-.5.1-1.2.1-1.9-.1-.4-.1-1-.3-1.7-.6-3-1.3-4.9-4.3-5-4.5-.2-.2-1.2-1.6-1.2-3s.7-2.1 1-2.4z"
      />
    </svg>
  );
}

export function SmsIcon({ size = 20 }) {
  return (
    <svg width={size} height={(size * 22) / 26} viewBox="0 0 26 22" aria-hidden="true">
      <path
        d="M4 1.5h18A2.5 2.5 0 0 1 24.5 4v10.5A2.5 2.5 0 0 1 22 17H11.5l-5 3.8V17H4a2.5 2.5 0 0 1-2.5-2.5V4A2.5 2.5 0 0 1 4 1.5z"
        fill="#fff8dc"
        stroke="#f0b400"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <text x="13" y="12" textAnchor="middle" fontSize="7.2" fontWeight="700" fill="#e2a500" fontFamily="Arial, sans-serif">
        sms
      </text>
    </svg>
  );
}

// ------------------------------------------------------------ sortable th

export function SortCarets({ dir }) {
  return (
    <span className={`carets${dir ? ` ${dir}` : ''}`} aria-hidden="true">
      <i />
      <i />
    </span>
  );
}

/** Header cell that toggles sorting on `sortKey`. */
export function SortTh({ label, sortKey, sort, onSort, className = '', defaultDir = 'desc' }) {
  const active = sort.key === sortKey;
  const next = () => onSort({ key: sortKey, dir: active ? (sort.dir === 'asc' ? 'desc' : 'asc') : defaultDir });
  return (
    <th className={className} aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className="sort-th" onClick={next}>
        {label} <SortCarets dir={active ? sort.dir : null} />
      </button>
    </th>
  );
}

// ------------------------------------------------------------- pagination

export function Pagination({ page, pages, onPage, span = 3 }) {
  const total = Math.max(1, pages);
  const start = Math.max(1, Math.min(page - Math.floor(span / 2), total - span + 1));
  const numbers = [];
  for (let n = start; n <= Math.min(total, start + span - 1); n++) numbers.push(n);
  return (
    <nav className="pager" aria-label="Pages">
      <button type="button" className="pager-btn" onClick={() => onPage(page - 1)} disabled={page <= 1} aria-label="Previous page">
        <ChevronLeft size={15} />
      </button>
      {numbers.map((n) => (
        <button
          type="button"
          key={n}
          className={`pager-num${n === page ? ' on' : ''}`}
          onClick={() => onPage(n)}
          aria-current={n === page ? 'page' : undefined}
        >
          {n}
        </button>
      ))}
      <button type="button" className="pager-btn" onClick={() => onPage(page + 1)} disabled={page >= total} aria-label="Next page">
        <ChevronRight size={15} />
      </button>
    </nav>
  );
}

// ---------------------------------------------------------------- selects

/** Native select with the app's look (keeps keyboard and screen-reader support). */
export function SelectBox({ value, onChange, options, className = '', ariaLabel, placeholder }) {
  return (
    <span className={`select-box ${className}`}>
      <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={ariaLabel}>
        {placeholder != null && <option value="">{placeholder}</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <ChevronDown size={14} className="select-chev" />
    </span>
  );
}

// -------------------------------------------------------------- date range
//
// "Start date ~ End date" field. Clicking it opens a calendar over the field, two months side by side:
// click a start date, then an end date (an earlier second click swaps them). Dates are "YYYY-MM-DD".
// Typing a date in the top row works too (Enter applies). Arrow keys move around the days.

const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad2 = (n) => String(n).padStart(2, '0');
const toIso = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const firstOfMonth = (d, add = 0) => new Date(d.getFullYear(), d.getMonth() + add, 1);

/** "2026-12-11" -> Date, or null when it is not a real date. */
function parseIso(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text ?? '');
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return toIso(d) === text ? d : null;
}

/** The 42 days (six weeks, Sunday first) that make up a month's grid. */
const monthGrid = (first) => Array.from({ length: 42 }, (_, i) => addDays(first, i - first.getDay()));

function Month({ first, sel, hover, picking, today, focusIso, onPick, onHover, onKeyDown }) {
  const lo = sel.from && (picking === 'end' && hover && !sel.to ? (hover < sel.from ? hover : sel.from) : sel.from);
  const hi = sel.to || (picking === 'end' && hover && sel.from ? (hover < sel.from ? sel.from : hover) : null);
  return (
    <div className="dr-month" role="grid" aria-label={`${MONTHS_SHORT[first.getMonth()]} ${first.getFullYear()}`} onKeyDown={onKeyDown}>
      <div className="dr-week" role="row">
        {WEEKDAYS.map((d) => (
          <span key={d} role="columnheader">
            {d}
          </span>
        ))}
      </div>
      <div className="dr-days">
        {monthGrid(first).map((d) => {
          const iso = toIso(d);
          if (d.getMonth() !== first.getMonth()) {
            return (
              <span key={iso} className="dr-day out" aria-hidden="true">
                {d.getDate()}
              </span>
            );
          }
          const isStart = iso === sel.from;
          const isEnd = iso === sel.to || (!sel.to && picking === 'end' && hover && iso === hover && hover >= sel.from);
          const inside = lo && hi && iso > lo && iso < hi;
          const cls = ['dr-day', iso === today && 'today', (isStart || isEnd) && 'edge', inside && 'inside', isStart && hi && lo === iso && 'first', isEnd && lo && 'last'].filter(Boolean).join(' ');
          return (
            <button
              key={iso}
              type="button"
              className={cls}
              data-iso={iso}
              tabIndex={iso === focusIso ? 0 : -1}
              aria-label={d.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
              aria-pressed={isStart || iso === sel.to}
              aria-current={iso === today ? 'date' : undefined}
              onClick={() => onPick(iso)}
              onMouseEnter={() => onHover(iso)}
            >
              <span>{d.getDate()}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function RangePanel({ anchor, value, onApply, onClose, startWith, label }) {
  const today = toIso(new Date());
  const [sel, setSel] = useState({ from: value.from || '', to: value.to || '' });
  const [picking, setPicking] = useState(startWith);
  const [hover, setHover] = useState(null);
  const [text, setText] = useState({ from: value.from || '', to: value.to || '' });
  const [view, setView] = useState(() => firstOfMonth(parseIso(value.from) ?? parseIso(value.to) ?? new Date()));
  const [focusIso, setFocusIso] = useState(() => value.from || value.to || today);
  const [pos, setPos] = useState(null);
  const panel = useRef(null);
  const wantFocus = useRef(true); // focus a day when shown and after arrow keys, not while typing

  // Over the field, shifted so it stays on screen.
  useLayoutEffect(() => {
    const a = anchor.getBoundingClientRect();
    const { offsetWidth: w, offsetHeight: h } = panel.current;
    setPos({
      top: Math.max(6, Math.min(a.top - 1, window.innerHeight - h - 8)),
      left: Math.max(6, Math.min(a.left - 1, window.innerWidth - w - 8)),
    });
  }, [anchor]);

  useEffect(() => {
    if (!pos || !wantFocus.current) return;
    wantFocus.current = false;
    panel.current?.querySelector(`[data-iso="${focusIso}"]`)?.focus({ preventScroll: true });
  }, [focusIso, view, pos]);

  useEffect(() => {
    const onDown = (e) => !panel.current?.contains(e.target) && !anchor.contains(e.target) && onClose();
    const onKey = (e) => e.key === 'Escape' && onClose();
    const close = () => onClose();
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [anchor, onClose]);

  function pick(iso) {
    setFocusIso(iso);
    if (picking === 'start' || !sel.from) {
      setSel({ from: iso, to: sel.to && sel.to >= iso ? sel.to : '' });
      setText({ from: iso, to: sel.to && sel.to >= iso ? sel.to : '' });
      setPicking('end');
      return;
    }
    const from = iso < sel.from ? iso : sel.from;
    const to = iso < sel.from ? sel.from : iso;
    onApply({ from, to });
  }

  function onGridKey(e) {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    const pages = { PageUp: -1, PageDown: 1 }[e.key];
    if (step === undefined && pages === undefined) return;
    e.preventDefault();
    wantFocus.current = true;
    const current = parseIso(focusIso) ?? new Date();
    const next = step !== undefined ? addDays(current, step) : new Date(current.getFullYear(), current.getMonth() + pages, current.getDate());
    const shownFrom = view;
    const shownTo = new Date(view.getFullYear(), view.getMonth() + 2, 0);
    if (next < shownFrom) setView(firstOfMonth(next));
    else if (next > shownTo) setView(firstOfMonth(next, -1));
    setFocusIso(toIso(next));
  }

  /** Typing in the top row: a complete valid date is taken (and shown); Enter applies the range. */
  function typed(which, value) {
    setText((t) => ({ ...t, [which]: value }));
    const d = parseIso(value);
    if (value === '') setSel((s) => ({ ...s, [which]: '' }));
    if (d) {
      setSel((s) => ({ ...s, [which]: value }));
      setView(firstOfMonth(d));
    }
  }

  const bad = { from: text.from !== '' && !parseIso(text.from), to: text.to !== '' && !parseIso(text.to) };

  function apply() {
    if (bad.from || bad.to) return; // a half-typed date is not applied; it is marked instead
    let { from, to } = sel;
    if (from && to && to < from) [from, to] = [to, from];
    onApply({ from, to });
  }

  const second = firstOfMonth(view, 1);
  const nav = (months) => () => setView((v) => firstOfMonth(v, months));
  return createPortal(
    <div className="dr-panel" role="dialog" aria-label={`${label} calendar`} ref={panel} style={pos ? { top: pos.top, left: pos.left } : { visibility: 'hidden', top: 0, left: 0 }}>
      <div className="dr-top" onKeyDown={(e) => e.key === 'Enter' && apply()}>
        <input
          value={text.from}
          placeholder="Start date"
          aria-label={`${label} from`}
          aria-invalid={bad.from}
          className={bad.from ? 'bad' : ''}
          title={bad.from ? 'Type the date as YYYY-MM-DD, for example 2026-12-31' : undefined}
          onFocus={(e) => {
            setPicking('start');
            e.target.select();
          }}
          onChange={(e) => typed('from', e.target.value)}
          autoComplete="off"
        />
        <span className="tilde">~</span>
        <input
          value={text.to}
          placeholder="End date"
          aria-label={`${label} to`}
          aria-invalid={bad.to}
          className={bad.to ? 'bad' : ''}
          title={bad.to ? 'Type the date as YYYY-MM-DD, for example 2026-12-31' : undefined}
          onFocus={(e) => {
            setPicking('end');
            e.target.select();
          }}
          onChange={(e) => typed('to', e.target.value)}
          autoComplete="off"
        />
      </div>
      <div className="dr-nav">
        <span className="dr-arrows">
          <button type="button" onClick={nav(-12)} aria-label="Previous year">
            <ChevronsLeft size={15} />
          </button>
          <button type="button" onClick={nav(-1)} aria-label="Previous month">
            <ChevronLeft size={15} />
          </button>
        </span>
        <b>
          {MONTHS_SHORT[view.getMonth()]} {view.getFullYear()}
        </b>
        <b className="dr-title2">
          {MONTHS_SHORT[second.getMonth()]} {second.getFullYear()}
        </b>
        <span className="dr-arrows">
          <button type="button" onClick={nav(1)} aria-label="Next month">
            <ChevronRight size={15} />
          </button>
          <button type="button" onClick={nav(12)} aria-label="Next year">
            <ChevronsRight size={15} />
          </button>
        </span>
      </div>
      <div className="dr-months" onMouseLeave={() => setHover(null)}>
        {[view, second].map((first) => (
          <Month key={toIso(first)} first={first} sel={sel} hover={hover} picking={picking} today={today} focusIso={focusIso} onPick={pick} onHover={setHover} onKeyDown={onGridKey} />
        ))}
      </div>
    </div>,
    document.body,
  );
}

export function DateRange({ from, to, onChange, label }) {
  const [open, setOpen] = useState(null); // null, or 'start' / 'end': the end that was clicked
  const field = useRef(null);
  const close = useCallback(() => setOpen(null), []);

  return (
    <>
      <div className={`date-range${open ? ' open' : ''}`} ref={field} role="group" aria-label={label}>
        <input readOnly value={from} placeholder="Start date" aria-label={`${label} from`} aria-haspopup="dialog" onClick={() => setOpen('start')} onKeyDown={(e) => ['Enter', ' ', 'ArrowDown'].includes(e.key) && (e.preventDefault(), setOpen('start'))} />
        <span className="tilde">~</span>
        <input readOnly value={to} placeholder="End date" aria-label={`${label} to`} aria-haspopup="dialog" onClick={() => setOpen('end')} onKeyDown={(e) => ['Enter', ' ', 'ArrowDown'].includes(e.key) && (e.preventDefault(), setOpen('end'))} />
        {from || to ? (
          <button type="button" className="date-clear" onClick={() => onChange({ from: '', to: '' })} aria-label={`Clear ${label}`}>
            <X size={14} />
          </button>
        ) : null}
        <CalendarDays size={15} className="date-icon" />
      </div>
      {open && (
        <RangePanel
          anchor={field.current}
          value={{ from, to }}
          startWith={open}
          label={label}
          onClose={close}
          onApply={(range) => {
            onChange(range);
            close();
          }}
        />
      )}
    </>
  );
}

// ----------------------------------------------------------------- popover

/** Small dropdown menu anchored to its trigger; closes on outside click or Escape. */
export function Popover({ trigger, children, align = 'right', className = '', matchWidth = false }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const ref = useRef(null);
  const menuRef = useRef(null);

  // Fixed positioning lets the menu escape scrolling tables; it opens upwards near the bottom edge.
  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const anchor = ref.current.getBoundingClientRect();
    const height = menuRef.current?.offsetHeight ?? 0;
    const up = anchor.bottom + 6 + height > window.innerHeight && anchor.top - 6 - height > 0;
    setPos({
      top: up ? anchor.top - 6 - height : anchor.bottom + 6,
      left: align === 'left' ? anchor.left : 'auto',
      right: align === 'left' ? 'auto' : window.innerWidth - anchor.right,
      ...(matchWidth ? { minWidth: anchor.width } : {}),
    });
  }, [open, align, matchWidth]);

  useEffect(() => {
    if (!open) return undefined;
    const close = () => setOpen(false);
    const onDown = (e) => !ref.current?.contains(e.target) && close();
    const onKey = (e) => e.key === 'Escape' && close();
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [open]);

  return (
    <span className={`popover-wrap ${className}`} ref={ref}>
      {trigger({ open, toggle: () => setOpen((o) => !o) })}
      {open && (
        <div
          className={`popover align-${align}`}
          role="menu"
          ref={menuRef}
          style={pos ? { position: 'fixed', ...pos } : { position: 'fixed', visibility: 'hidden' }}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </span>
  );
}

/** The small solid triangle on an Export button. */
export function Caret() {
  return (
    <svg className="caret" width="11" height="7" viewBox="0 0 11 7" aria-hidden="true">
      <path d="M0 0h11L5.5 7z" />
    </svg>
  );
}

export function MenuItem({ onClick, children, checked }) {
  return (
    <button type="button" role="menuitem" className="menu-item" onClick={onClick}>
      {checked != null && <span className="menu-check">{checked && <Check size={12} />}</span>}
      {children}
    </button>
  );
}

// ------------------------------------------------------------------ toast

export function Toast({ toast }) {
  if (!toast) return null;
  return (
    <div className={`toast tone-${toast.tone}`} role="status" key={toast.id}>
      {toast.tone !== 'red' && <Check size={15} />} {toast.message}
    </div>
  );
}
