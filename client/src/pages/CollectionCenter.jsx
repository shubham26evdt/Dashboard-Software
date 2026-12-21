import { useEffect, useMemo, useState } from 'react';
import {
  Bell,
  CalendarDays,
  Check,
  ChevronRight,
  Download,
  Ellipsis,
  Info,
  ListTree,
  Loader2,
  MessageSquareText,
  RotateCcw,
  Search,
  SquareCheckBig,
  SquareKanban,
  Table2,
  X,
} from 'lucide-react';
import {
  completeFollowUp,
  formatAmount,
  formatDay,
  formatINR,
  formatRupees,
  getCollections,
  getFollowUps,
  navigate,
  saveSettings,
  sendBulk,
  sortRows,
  updateCustomer,
  useLiveData,
  useToast,
} from '../lib.js';
import { MenuItem, Pagination, Popover, SelectBox, SortTh, Toast, WhatsAppIcon } from '../components/ui.jsx';
import { downloadXlsx, printPdf } from '../exportFiles.js';
import { reminderMessage, SendModalHost } from '../components/SendModals.jsx';
import DeliveryTicks, { useWhatsAppTicks } from '../components/Ticks.jsx';
import { AddTaskModal, HistoryModal } from '../components/CollectionModals.jsx';
import { useAuth } from '../auth.jsx';
import '../collections.css';

const TABS = [
  { id: 'summary', label: 'Detailed Summary', icon: ListTree },
  { id: 'ageing', label: 'Ageing Summary', icon: Table2 },
  { id: 'crm', label: 'CRM', icon: SquareKanban },
  { id: 'actions', label: 'Actions', icon: SquareCheckBig },
];

const AMOUNT_FILTERS = [
  { value: 'gt1cr', label: 'Above ₹1 Cr', test: (c) => c.totalDue >= 1e7 },
  { value: '10l1cr', label: '₹10 L – ₹1 Cr', test: (c) => c.totalDue >= 1e6 && c.totalDue < 1e7 },
  { value: 'lt10l', label: 'Below ₹10 L', test: (c) => c.totalDue < 1e6 },
];

const FOLLOW_UP_FILTERS = [
  { value: 'today', label: 'Due today', test: (c, today) => c.nextFollowUp?.date === today },
  { value: 'week', label: 'Next 7 days', test: (c, today, week) => c.nextFollowUp && c.nextFollowUp.date <= week },
  { value: 'scheduled', label: 'Scheduled', test: (c) => Boolean(c.nextFollowUp) },
  { value: 'none', label: 'Not scheduled', test: (c) => !c.nextFollowUp },
];

const AGEING_BUCKETS = [
  { label: 'Not due', test: (d) => d <= 0 },
  { label: '1–30 days', test: (d) => d >= 1 && d <= 30 },
  { label: '31–60 days', test: (d) => d >= 31 && d <= 60 },
  { label: '61–90 days', test: (d) => d >= 61 && d <= 90 },
  { label: '91–180 days', test: (d) => d >= 91 && d <= 180 },
  { label: '180+ days', test: (d) => d > 180 },
];

const AVATAR_TONES = ['rose', 'blue', 'amber', 'green', 'violet'];
const avatarTone = (name) => AVATAR_TONES[[...name].reduce((h, ch) => h + ch.charCodeAt(0), 0) % AVATAR_TONES.length];

const isoDay = (offset = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const NUMERIC_COLUMNS = [3, 4, 6, 8];

/** Small file icons for the Export menu (blue outline, as in the design). */
function FileIcon({ kind }) {
  return (
    <svg className="xp-file" width="18" height="20" viewBox="0 0 18 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 1.5h8.5L16 6v11.5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1z" />
      <path d="M11.5 1.5V6H16" />
      {kind === 'excel' ? (
        <path d="M6.6 9.2l4.8 6.4M11.4 9.2l-4.8 6.4" />
      ) : (
        <path d="M5.6 15.2c1.6-.7 3-2.7 3.6-5.3.3-1.3-.5-1.6-.9-.9-.7 1.2.4 3.6 2.7 4.4 1.2.4 2.5.2 2.4-.5-.1-.8-2.5-.5-4.7.4-1.6.7-3 1.6-3.1 2.2-.1.5.6.3 0-.3z" />
      )}
    </svg>
  );
}

const EMPTY_FILTERS = { manager: '', group: '', stage: '', amount: '', followUp: '', basis: 'invoice' };

export default function CollectionCenter({ params }) {
  const { data, error, reload } = useLiveData(getCollections);
  const { can } = useAuth();
  const [toast, showToast] = useToast();
  const ticksFor = useWhatsAppTicks();

  const tab = TABS.some((t) => t.id === params.get('tab')) ? params.get('tab') : 'summary';
  const [focus, setFocus] = useState(params.get('filter') === 'all' ? 'outstanding' : 'overdue');
  const [badOnly, setBadOnly] = useState(params.get('filter') === 'bad');
  const [query, setQuery] = useState(params.get('q') ?? '');
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [sort, setSort] = useState({ key: 'totalOverdue', dir: 'desc' });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [showAdvance, setShowAdvance] = useState(false);
  const [busy, setBusy] = useState(null);
  const [modal, setModal] = useState(null);
  const [groupWise, setGroupWise] = useState(false);

  useEffect(() => setPage(1), [focus, badOnly, query, filters, pageSize]);

  const ageKey = filters.basis === 'due' ? 'oldestDueDays' : 'oldestInvoiceDays';

  const rows = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    const today = isoDay();
    const week = isoDay(7);
    const amountTest = AMOUNT_FILTERS.find((f) => f.value === filters.amount)?.test;
    const followTest = FOLLOW_UP_FILTERS.find((f) => f.value === filters.followUp)?.test;
    const list = data.customers.filter(
      (c) =>
        (focus === 'outstanding' || c.totalOverdue > 0) &&
        (!badOnly || c.oldestDueDays > 180) &&
        (!q || c.party.toLowerCase().includes(q)) &&
        (!filters.manager || c.manager === filters.manager) &&
        (!filters.group || c.group === filters.group) &&
        (!filters.stage || c.stage === filters.stage) &&
        (!amountTest || amountTest(c)) &&
        (!followTest || followTest(c, today, week)),
    );
    const key = sort.key === 'oldest' ? ageKey : sort.key === 'followUp' ? (c) => c.nextFollowUp?.date : sort.key;
    return sortRows(list, { key, dir: sort.dir });
  }, [data, focus, badOnly, query, filters, sort, ageKey]);

  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const currentPage = Math.min(page, pages);
  const pageRows = rows.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  const setFilter = (key) => (value) => setFilters((f) => ({ ...f, [key]: value }));
  const reset = () => {
    setQuery('');
    setFilters(EMPTY_FILTERS);
    setFocus('overdue');
    setBadOnly(false);
    setSort({ key: 'totalOverdue', dir: 'desc' });
  };

  // ------------------------------------------------------------- actions
  // WhatsApp / SMS: open the send pop-up (pick a saved number, edit the message). WhatsApp then
  // continues in WhatsApp Web; SMS is logged.
  function contact(customer, type) {
    const amount = customer.totalOverdue || customer.totalDue;
    setModal({
      type,
      doc: {
        kind: 'reminder',
        party: customer.party,
        ref: '',
        amount,
        message: (channel) =>
          reminderMessage({ amount: formatAmount(amount), overdue: customer.totalOverdue > 0, company: data.company, channel }),
      },
    });
  }

  async function bulkRemind() {
    const targets = rows.filter((c) => c.totalOverdue > 0);
    if (!targets.length) return showToast('No overdue customers in the current view', 'red');
    if (!window.confirm(`Send WhatsApp payment reminders to ${targets.length} customers in the current view?`)) return;
    setBusy('bulk');
    try {
      const { sent } = await sendBulk({ items: targets.map((c) => ({ party: c.party, amount: c.totalOverdue })) });
      showToast(`Sent ${sent} payment reminders`);
    } catch (err) {
      showToast(`Could not send reminders: ${err.message}`, 'red');
    } finally {
      setBusy(null);
    }
  }

  async function toggleAuto() {
    setBusy('auto');
    try {
      const next = !data.settings.autoReminders;
      if (next && !window.confirm(`Turn on automatic reminders for all ${data.customers.length} customers? The dashboard will start sending payment reminders on its own, using each customer's reminder settings (every 3 days unless changed in Advanced settings).`)) return;
      await saveSettings({ autoReminders: next });
      showToast(next ? 'Auto-reminders turned on for all customers' : 'Auto-reminders turned off');
      reload();
    } catch (err) {
      showToast(err.message, 'red');
    } finally {
      setBusy(null);
    }
  }

  async function changeStage(customer, stage) {
    try {
      await updateCustomer(customer.party, { stage });
      showToast(`${customer.party} moved to “${stage}”`);
      reload();
    } catch (err) {
      showToast(err.message, 'red');
    }
  }

  // Row menu: SMS, Set auto-reminder, Add task, History.
  function openMenuAction(customer, action) {
    if (action === 'sms') return contact(customer, 'SMS');
    if (action === 'auto') return setModal({ type: 'contacts', party: customer.party });
    if (action === 'task') return setModal({ type: 'task', customer });
    return setModal({ type: 'history', party: customer.party });
  }

  /**
   * Export menu: the customers in the current view (every page, filters applied) as Excel or PDF.
   * With "Group-wise" on they are listed under their Tally group, with a total for each group.
   */
  function exportView(kind) {
    if (!rows.length) return showToast('Nothing to export', 'red');
    const basis = filters.basis === 'due' ? 'due date' : 'invoice date';
    const head = ['Customer', 'Group', 'Account manager', 'Total due', 'Total overdue', 'Last payment', `Oldest invoice (days, by ${basis})`, 'Next follow-up', 'Promise to pay', 'Stage'];
    const line = (c) => [
      c.party,
      c.group,
      c.manager,
      c.totalDue,
      c.totalOverdue,
      c.lastPayment ? formatDay(c.lastPayment) : '',
      c[ageKey] ?? '',
      c.nextFollowUp ? formatDay(c.nextFollowUp.date) : '',
      c.nextFollowUp?.ptpAmount ?? '',
      c.stage,
    ];
    const total = (label, list) => ({ bold: true, cells: [label, '', '', list.reduce((n, c) => n + c.totalDue, 0), list.reduce((n, c) => n + c.totalOverdue, 0), '', '', '', '', ''] });

    // Each entry is a customer row, a group heading, or a total row.
    let body = rows.map((c) => line(c));
    if (groupWise) {
      body = [...new Set(rows.map((c) => c.group))]
        .sort((a, b) => a.localeCompare(b))
        .flatMap((group) => {
          const list = rows.filter((c) => c.group === group);
          return [{ section: `${group}  (${list.length} customer${list.length === 1 ? '' : 's'})` }, ...list.map((c) => line(c)), total(`Total: ${group}`, list)];
        });
      body.push(total('Grand total', rows));
    }
    const count = `${rows.length} customer${rows.length === 1 ? '' : 's'}${groupWise ? ', group-wise' : ''}`;

    if (kind === 'pdf') {
      const money = (c) => (typeof c === 'number' ? formatAmount(c) : c);
      const ok = printPdf({
        title: `Collections - ${data.company}`,
        subtitle: `${count}  |  Total due ${formatAmount(rows.reduce((n, c) => n + c.totalDue, 0))}  |  Total overdue ${formatAmount(rows.reduce((n, c) => n + c.totalOverdue, 0))}`,
        head,
        rows: body.map((r) => (Array.isArray(r) ? r.map(money) : r.cells ? { ...r, cells: r.cells.map(money) } : r)),
        numeric: NUMERIC_COLUMNS,
      });
      return showToast(ok ? `${count} ready: choose "Save as PDF" in the print window` : 'The browser blocked the PDF window. Allow pop-ups for this site and try again.', ok ? 'green' : 'red');
    }

    const sheet = body.map((r) => {
      if (Array.isArray(r)) return r;
      if (r.section != null) return [{ value: r.section, bold: true }, ...head.slice(1).map(() => '')];
      return r.cells.map((c) => ({ value: c, bold: true }));
    });
    downloadXlsx(`collections${groupWise ? '-by-group' : ''}-${isoDay()}.xlsx`, [head, ...sheet], 'Collections');
    showToast(`Exported ${count} to Excel`);
  }

  // -------------------------------------------------------------- render
  const summary = data?.summary;
  return (
    <div className="page cc-page">
      <header className="cc-head">
        <div className="cc-head-top">
          <div>
            <nav className="crumbs" aria-label="Breadcrumb">
              <span>Collection Center</span>
              <ChevronRight size={11} />
              <span className="crumb-current">Collect</span>
            </nav>
            <h1>Collections Command Center</h1>
            <p className="cc-sub">Who should your team call first to recover the most money today?</p>
          </div>
          <div className="cc-actions">
            {can('settings.autoshare') && (
              <button type="button" className={`btn-mint${data?.settings.autoReminders ? ' on' : ''}`} onClick={toggleAuto} disabled={!data || busy === 'auto'}>
                {data?.settings.autoReminders ? <Check size={15} /> : <Bell size={15} />}
                {data?.settings.autoReminders ? 'Auto-reminders on' : 'Set Auto-reminders for all'}
              </button>
            )}
            <button type="button" className="btn-navy" onClick={bulkRemind} disabled={!data || busy === 'bulk'}>
              {busy === 'bulk' ? <Loader2 size={15} className="spin" /> : <MessageSquareText size={15} />} Send Bulk Reminders
            </button>
            <Popover
              className="xp-pop"
              trigger={({ toggle }) => (
                <button type="button" className="btn-outline btn-export" onClick={toggle} disabled={!data} aria-haspopup="menu">
                  <Download size={15} /> Export
                </button>
              )}
            >
              {(close) => (
                <>
                  <button type="button" role="menuitemcheckbox" aria-checked={groupWise} className="menu-item xp-item" onClick={() => setGroupWise((g) => !g)}>
                    <span className={`xp-switch${groupWise ? ' on' : ''}`} aria-hidden="true" />
                    Group-wise
                  </button>
                  <button type="button" role="menuitem" className="menu-item xp-item" onClick={() => { close(); exportView('excel'); }}>
                    <FileIcon kind="excel" /> Excel
                  </button>
                  <button type="button" role="menuitem" className="menu-item xp-item" onClick={() => { close(); exportView('pdf'); }}>
                    <FileIcon kind="pdf" /> PDF
                  </button>
                </>
              )}
            </Popover>
          </div>
        </div>
        <div className="cc-tabs" role="tablist">
          {TABS.map(({ id, label, icon: Icon }) => (
            <button
              type="button"
              role="tab"
              key={id}
              aria-selected={tab === id}
              className={`cc-tab${tab === id ? ' on' : ''}`}
              onClick={() => navigate(id === 'summary' ? 'collection' : `collection?tab=${id}`)}
            >
              <Icon size={16} /> {label}
            </button>
          ))}
        </div>
      </header>

      {!data ? (
        <div className="loading-card">{error ? error.message : <><Loader2 className="spin" size={16} /> Loading collections from TallyPrime…</>}</div>
      ) : (
        <>
          <section className="cc-stats" aria-label="Summary">
            <StatCell
              label="Outstanding"
              value={formatRupees(summary.outstanding)}
              sub={focus === 'outstanding' ? 'Showing below' : 'Excl. advance & branches'}
              active={focus === 'outstanding'}
              onClick={() => setFocus('outstanding')}
              info="Total receivable from customers, excluding advances and branch companies."
            />
            <StatCell
              label="Overdue"
              value={formatRupees(summary.overdue)}
              tone="red"
              sub={focus === 'overdue' ? 'Showing below' : 'Show overdue only'}
              active={focus === 'overdue'}
              onClick={() => setFocus('overdue')}
              info="Bills past their due date."
            />
            {summary.advancePaid !== undefined && (
            <StatCell
              label="Advance paid"
              value={formatRupees(summary.advancePaid)}
              tone="green"
              sub="View vendors"
              arrow
              pressed={showAdvance}
              onClick={() => setShowAdvance((s) => !s)}
              info="Advances paid to vendors (debit balances under Sundry Creditors)."
            />
            )}
            <StatCell
              label="Outstanding in branch"
              value={formatRupees(summary.branchOutstanding)}
              sub="View branches"
              arrow
              onClick={() => showToast('No branch companies are connected to this dashboard yet')}
              info="Receivables held in branch companies."
            />
            <StatCell label="Outstanding debtors" value={rows.length} sub="In current view" info="Customers matching the filters below." />
          </section>

          {showAdvance && (
            <section className="cc-panel">
              <div className="cc-panel-head">
                <strong>Vendors with advance paid</strong>
                <button type="button" className="icon-plain" onClick={() => setShowAdvance(false)} aria-label="Close">
                  <X size={15} />
                </button>
              </div>
              {summary.vendorAdvances.length ? (
                <ul className="cc-vendors">
                  {summary.vendorAdvances.map((v) => (
                    <li key={v.name}>
                      <span>{v.name}</span>
                      <strong>{formatRupees(v.amount)}</strong>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">No vendor advances in TallyPrime.</p>
              )}
            </section>
          )}

          {tab !== 'actions' && (
            <>
              <div className="cc-toolbar">
                <label className="cc-search">
                  <Search size={16} />
                  <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search company" aria-label="Search company" />
                </label>
                <button type="button" className="btn-reset" onClick={reset}>
                  <RotateCcw size={14} /> Reset
                </button>
                {tab === 'summary' && (
                  <>
                    <Pagination page={currentPage} pages={pages} onPage={(p) => setPage(Math.min(Math.max(1, p), pages))} />
                    <SelectBox
                      className="page-size"
                      value={String(pageSize)}
                      onChange={(v) => setPageSize(Number(v))}
                      ariaLabel="Rows per page"
                      options={[10, 20, 50].map((n) => ({ value: String(n), label: `${n} / page` }))}
                    />
                  </>
                )}
              </div>

              <div className="cc-filters">
                {can('cash.managers') && (
                  <FilterField label="Account manager">
                    <SelectBox value={filters.manager} onChange={setFilter('manager')} placeholder="All managers" options={data.managers.map((m) => ({ value: m, label: m }))} />
                  </FilterField>
                )}
                <FilterField label="Group">
                  <SelectBox value={filters.group} onChange={setFilter('group')} placeholder="All groups" options={data.groups.map((g) => ({ value: g, label: g }))} />
                </FilterField>
                <FilterField label="CRM stage">
                  <SelectBox value={filters.stage} onChange={setFilter('stage')} placeholder="All stages" options={data.stages.map((s) => ({ value: s, label: s }))} />
                </FilterField>
                <FilterField label="Amount">
                  <SelectBox value={filters.amount} onChange={setFilter('amount')} placeholder="Any amount" options={AMOUNT_FILTERS} />
                </FilterField>
                <FilterField label="Follow-up">
                  <SelectBox value={filters.followUp} onChange={setFilter('followUp')} placeholder="All follow-ups" options={FOLLOW_UP_FILTERS} />
                </FilterField>
                <FilterField label="Date basis">
                  <SelectBox
                    value={filters.basis}
                    onChange={setFilter('basis')}
                    options={[
                      { value: 'invoice', label: 'Invoice Date' },
                      { value: 'due', label: 'Due Date' },
                    ]}
                  />
                </FilterField>
                {badOnly && (
                  <button type="button" className="chip-x" onClick={() => setBadOnly(false)}>
                    Over 180 days overdue <X size={11} />
                  </button>
                )}
              </div>
            </>
          )}

          {tab === 'summary' && (
            <SummaryTable
              rows={pageRows}
              stages={data.stages}
              sort={sort}
              onSort={setSort}
              ageKey={ageKey}
              onContact={contact}
              onStage={changeStage}
              onMenu={openMenuAction}
              ticksFor={ticksFor}
            />
          )}
          {tab === 'ageing' && <AgeingTable rows={rows} />}
          {tab === 'crm' && <CrmBoard rows={rows} stages={data.stages} onStage={changeStage} />}
          {tab === 'actions' && <ActionsList showToast={showToast} />}
        </>
      )}

      <SendModalHost modal={modal} setModal={setModal} notify={showToast} />
      {modal?.type === 'task' && (
        <AddTaskModal
          key={modal.customer.party}
          customer={modal.customer}
          onClose={() => setModal(null)}
          onAdded={(message) => {
            showToast(message);
            reload();
          }}
        />
      )}
      {modal?.type === 'history' && <HistoryModal key={modal.party} party={modal.party} onClose={() => setModal(null)} />}

      <Toast toast={toast} />
    </div>
  );
}

function StatCell({ label, value, sub, tone, active, pressed, arrow, onClick, info }) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag
      type={onClick ? 'button' : undefined}
      className={`cc-stat${active ? ' active' : ''}${pressed ? ' pressed' : ''}${onClick ? ' clickable' : ''}`}
      onClick={onClick}
      aria-pressed={onClick && (active || pressed) ? true : undefined}
    >
      <span className="cc-stat-label">
        {label}
        <span title={info} className="cc-info">
          <Info size={11} />
        </span>
      </span>
      <span className={`cc-stat-value${tone ? ` tone-${tone}` : ''}`}>{value}</span>
      <span className="cc-stat-sub">{sub}</span>
      {(active || arrow) && <ChevronRight size={16} className="cc-stat-arrow" />}
    </Tag>
  );
}

function FilterField({ label, children }) {
  return (
    <label className="cc-field">
      <span>{label}</span>
      {children}
    </label>
  );
}

function Avatar({ name }) {
  return <span className={`avatar av-${avatarTone(name)}`}>{name.trim()[0]?.toUpperCase()}</span>;
}

function SummaryTable({ rows, stages, sort, onSort, ageKey, onContact, onStage, onMenu, ticksFor }) {
  const { can } = useAuth();
  return (
    <div className="cc-table-wrap">
      <table className="cc-table">
        <thead>
          <tr>
            <SortTh label="Customer name" sortKey="party" sort={sort} onSort={onSort} className="col-name" defaultDir="asc" />
            <SortTh label="Total due" sortKey="totalDue" sort={sort} onSort={onSort} />
            <SortTh label="Total overdue" sortKey="totalOverdue" sort={sort} onSort={onSort} />
            <SortTh label="Last payment" sortKey="lastPayment" sort={sort} onSort={onSort} />
            <SortTh label="Oldest due invoice" sortKey="oldest" sort={sort} onSort={onSort} />
            <th>Next follow-up</th>
            <th>Action</th>
            <th className="col-stage">Stage</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((c) => (
            <tr key={c.party}>
              <td className="col-name">
                <div className="cust">
                  <Avatar name={c.party} />
                  <span className="cust-name">{c.party}</span>
                </div>
              </td>
              <td className="amt">{formatRupees(c.totalDue)}</td>
              <td className="amt red">{formatRupees(c.totalOverdue)}</td>
              <td className="center">{c.lastPayment ? formatDay(c.lastPayment) : <span className="dash">—</span>}</td>
              <td className="center">{c[ageKey] != null ? `${c[ageKey]} days` : '—'}</td>
              <td className="center">
                {c.nextFollowUp ? (
                  <div className="fu-card" title={c.nextFollowUp.note}>
                    <span className="fu-date">
                      <CalendarDays size={13} /> {formatDay(c.nextFollowUp.date)}
                    </span>
                    {c.nextFollowUp.ptpAmount ? (
                      <span className="fu-ptp">
                        PTP {formatRupees(c.nextFollowUp.ptpAmount)}
                        {c.nextFollowUp.ptpMode ? ` · ${c.nextFollowUp.ptpMode}` : ''}
                      </span>
                    ) : null}
                  </div>
                ) : (
                  <span className="dash">Not scheduled</span>
                )}
              </td>
              <td className="center">
                <div className="row-actions">
                  <button type="button" className="ra" onClick={() => onContact(c, 'WhatsApp')} title="Send WhatsApp reminder" aria-label={`Send WhatsApp reminder to ${c.party}`}>
                    <WhatsAppIcon size={18} />
                  </button>
                  <DeliveryTicks entry={ticksFor('reminder', c.party)} compact />
                  <Popover
                    className="row-menu"
                    trigger={({ toggle }) => (
                      <button type="button" className="ra more" onClick={toggle} aria-label={`More actions for ${c.party}`}>
                        <Ellipsis size={16} />
                      </button>
                    )}
                  >
                    {(close) => (
                      <>
                        <MenuItem onClick={() => { close(); onMenu(c, 'sms'); }}>SMS</MenuItem>
                        {can('crm.manage') && <MenuItem onClick={() => { close(); onMenu(c, 'auto'); }}>Set auto-reminder</MenuItem>}
                        {can('crm.task') && <MenuItem onClick={() => { close(); onMenu(c, 'task'); }}>Add task</MenuItem>}
                        <MenuItem onClick={() => { close(); onMenu(c, 'history'); }}>History</MenuItem>
                      </>
                    )}
                  </Popover>
                </div>
              </td>
              <td className="col-stage">
                <span className="stage-pill">
                  <select value={c.stage} onChange={(e) => onStage(c, e.target.value)} aria-label={`CRM stage for ${c.party}`}>
                    {stages.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </span>
              </td>
            </tr>
          ))}
          {!rows.length && (
            <tr>
              <td colSpan={8} className="empty">
                No customers match these filters.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

function AgeingTable({ rows }) {
  const table = rows.map((c) => {
    const buckets = AGEING_BUCKETS.map((b) => c.bills.filter((bill) => b.test(bill.overdueDays)).reduce((s, bill) => s + bill.amount, 0));
    return { party: c.party, buckets, total: c.totalDue };
  });
  const totals = AGEING_BUCKETS.map((_, i) => table.reduce((s, r) => s + r.buckets[i], 0));
  const grand = table.reduce((s, r) => s + r.total, 0);

  return (
    <div className="cc-table-wrap">
      <table className="cc-table ageing">
        <thead>
          <tr>
            <th className="col-name">Customer name</th>
            {AGEING_BUCKETS.map((b) => (
              <th key={b.label}>{b.label}</th>
            ))}
            <th>Total due</th>
          </tr>
        </thead>
        <tbody>
          <tr className="totals">
            <td className="col-name">All customers ({table.length})</td>
            {totals.map((t, i) => (
              <td key={i} className="amt">{t ? formatINR(t) : '—'}</td>
            ))}
            <td className="amt">{formatINR(grand)}</td>
          </tr>
          {table.map((r) => (
            <tr key={r.party}>
              <td className="col-name">
                <div className="cust">
                  <Avatar name={r.party} />
                  <span className="cust-name">{r.party}</span>
                </div>
              </td>
              {r.buckets.map((v, i) => (
                <td key={i} className={`amt${v && i === AGEING_BUCKETS.length - 1 ? ' red' : ''}`}>
                  {v ? formatRupees(v) : <span className="dash">—</span>}
                </td>
              ))}
              <td className="amt strong">{formatRupees(r.total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CrmBoard({ rows, stages, onStage }) {
  return (
    <div className="crm-board">
      {stages.map((stage) => {
        const items = rows.filter((c) => c.stage === stage);
        return (
          <section className="crm-col" key={stage}>
            <header>
              <strong>{stage}</strong>
              <span className="crm-count">{items.length}</span>
            </header>
            <p className="crm-total">{formatINR(items.reduce((s, c) => s + c.totalOverdue, 0))} overdue</p>
            <div className="crm-cards">
              {items.map((c) => (
                <article className="crm-card" key={c.party}>
                  <div className="cust">
                    <Avatar name={c.party} />
                    <span className="cust-name">{c.party}</span>
                  </div>
                  <div className="crm-meta">
                    <span className="red">{formatRupees(c.totalOverdue)}</span>
                    <span>{c.manager}</span>
                  </div>
                  <SelectBox value={c.stage} onChange={(v) => onStage(c, v)} ariaLabel={`Move ${c.party} to stage`} options={stages.map((s) => ({ value: s, label: s }))} />
                </article>
              ))}
              {!items.length && <p className="crm-empty">No customers</p>}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function ActionsList({ showToast }) {
  const { data, error, reload } = useLiveData(getFollowUps);
  const [showDone, setShowDone] = useState(false);
  const { can } = useAuth();

  async function done(item) {
    try {
      await completeFollowUp(item.id);
      showToast(`Follow-up with ${item.party} marked as done`);
      reload();
    } catch (err) {
      showToast(err.message, 'red');
    }
  }

  if (!data) return <div className="loading-card">{error ? error.message : <><Loader2 className="spin" size={16} /> Loading follow-ups…</>}</div>;

  const list = data.followUps.filter((f) => showDone || f.status === 'pending');
  return (
    <div className="cc-table-wrap">
      <div className="actions-head">
        <strong>{data.pending} pending follow-ups</strong>
        <label className="check">
          <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} /> Show completed
        </label>
      </div>
      <table className="cc-table">
        <thead>
          <tr>
            <th className="col-name">Customer name</th>
            <th>Due</th>
            <th>Task</th>
            <th>Promise to pay</th>
            <th>Status</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {list.map((f) => (
            <tr key={f.id} className={f.status === 'done' ? 'done' : ''}>
              <td className="col-name">
                <div className="cust">
                  <Avatar name={f.party} />
                  <span className="cust-name">{f.party}</span>
                </div>
              </td>
              <td className="center">{formatDay(f.dueDate)}</td>
              <td>{f.note}</td>
              <td className="center">{f.ptpAmount ? `${formatRupees(f.ptpAmount)} · ${f.ptpMode}` : <span className="dash">—</span>}</td>
              <td className="center">
                <span className={`tag tone-${f.status === 'done' ? 'green' : 'blue'}`}>{f.status === 'done' ? 'Done' : 'Pending'}</span>
              </td>
              <td className="center">
                {f.status === 'pending' && can('crm.task') && (
                  <button type="button" className="remind-btn" onClick={() => done(f)}>
                    <Check size={12} /> Done
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
