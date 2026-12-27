import { useState } from 'react';
import { ChevronDown, ChevronUp, CreditCard, Download, Info, Landmark, Loader2, Package, RefreshCw, TrendingUp } from 'lucide-react';
import { formatINR, formatRupees, navigate, triggerSync } from '../lib.js';
import { ColumnChart, Legend, LineChart, SERIES, fullInr } from '../components/charts.jsx';
import '../insights.css';

const pct2 = (n) => `${Math.abs(n).toFixed(2)}%`;
const monthTitle = (m) => `${m.label} ${m.year}`;

/** The dashboard below "Today's priorities", in the order of the reference screens. */
export default function DashboardInsights({ data }) {
  const months = data.monthly.map((m) => ({ ...m, title: monthTitle(m) }));
  return (
    <>
      {/* a part that is missing is one this person may not see */}
      {data.intelligence && <CashflowIntelligence data={data.intelligence} />}
      {data.receivables && <ReceivablesCenter data={data.receivables} months={months} />}
      {data.payables && <PayablesCenter data={data.payables} months={months} />}
      {data.analytics && <CashflowAnalytics data={data.analytics} months={months} />}
    </>
  );
}

// ------------------------------------------------------------- shared bits

function SectionHead({ title, pill }) {
  return (
    <div className="section-head ix-head">
      <h2>{title}</h2>
      {pill && <span className="soft-pill">{pill}</span>}
    </div>
  );
}

function RangeSelect({ value, onChange, options, label }) {
  return (
    <span className="ix-range">
      <select value={value} onChange={(e) => onChange(Number(e.target.value))} aria-label={label}>
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
      <ChevronDown size={14} strokeWidth={2.4} aria-hidden="true" />
    </span>
  );
}

const MONTH_RANGES = [
  [12, 'Past 12 Months'],
  [6, 'Past 6 Months'],
  [3, 'Past 3 Months'],
];

function Delta({ up, children, tone }) {
  const Icon = up ? ChevronUp : ChevronDown;
  return (
    <span className={`ix-delta ${tone}`}>
      <Icon size={13} strokeWidth={2.6} /> {children}
    </span>
  );
}

function StatCard({ label, value, valueTone = '', sub, info }) {
  return (
    <div className="ix-card ix-stat">
      <div className="ix-stat-label">
        {label}
        {info && (
          <span className="ix-info" title={info} aria-label={info} role="img">
            <Info size={14} />
          </span>
        )}
      </div>
      <strong className={valueTone}>{value}</strong>
      {sub && <span className="ix-stat-sub">{sub}</span>}
    </div>
  );
}

// ------------------------------------------------- 1. Cashflow intelligence

function CashflowIntelligence({ data }) {
  const mom = (n) => <Delta up={n >= 0} tone={n > 0 ? 'green' : n < 0 ? 'red' : 'green'}>{pct2(n)} MoM</Delta>;
  const cards = [
    data.receivables && { key: 'rec', icon: Download, tone: 'green', label: 'Receivables', value: formatRupees(data.receivables.value), foot: mom(data.receivables.momPct) },
    data.payables && { key: 'pay', icon: CreditCard, tone: 'blue', label: 'Payables', value: formatRupees(data.payables.value), foot: <Delta up={data.payables.momPct >= 0} tone="blue">{pct2(data.payables.momPct)} MoM</Delta> },
    data.inventory === undefined
      ? null
      : data.inventory
      ? {
          key: 'inv',
          icon: Package,
          tone: 'blue',
          label: 'Inventory',
          value: formatRupees(data.inventory.value),
          valueTone: data.inventory.value < 0 ? 'red' : '',
          foot: data.inventory.review ? <Delta up={false} tone="red">Review</Delta> : <Delta up tone="green">Healthy</Delta>,
        }
      : { key: 'inv', icon: Package, tone: 'blue', label: 'Inventory', value: '—', foot: <span className="ix-delta muted">Not available from Tally</span> },
    data.cash && {
      key: 'cash',
      icon: Landmark,
      tone: 'green',
      label: 'Cash & Bank',
      link: 'cash-bank',
      value: formatRupees(data.cash?.value),
      foot: data.cash?.healthy ? <Delta up tone="green">Healthy</Delta> : <Delta up={false} tone="red">Low</Delta>,
    },
    data.net && {
      key: 'net',
      icon: TrendingUp,
      tone: 'green',
      label: 'Net Position',
      value: data.net?.label,
      valueTone: data.net?.value >= 0 ? 'green' : 'red',
      foot: data.net?.value >= 0 ? <Delta up tone="green">Healthy</Delta> : <Delta up={false} tone="red">Negative</Delta>,
    },
  ].filter(Boolean);
  return (
    <section className="ix-section" aria-label="Cashflow intelligence">
      <SectionHead title="Cashflow intelligence" />
      <div className="ix-grid five">
        {cards.map((c) => {
          const Icon = c.icon;
          const body = (
            <>
              <div className="ix-kpi-label">
                <span className={`ix-icon ${c.tone}`}>
                  <Icon size={15} strokeWidth={2.2} />
                </span>
                {c.label}
              </div>
              <strong className={c.valueTone ?? ''}>{c.value}</strong>
              {c.foot}
            </>
          );
          return c.link ? (
            <a className="ix-card ix-kpi ix-link" href={`#/${c.link}`} title="See each cash and bank account" key={c.key}>
              {body}
            </a>
          ) : (
            <div className="ix-card ix-kpi" key={c.key}>
              {body}
            </div>
          );
        })}
      </div>
    </section>
  );
}

// ------------------------------------------- 2. Receivables command center

const AGE_COLORS = ['#74c6d6', '#f0b64a', '#ee8a4c', '#dc4a2b'];

function ReceivablesCenter({ data, months }) {
  const [range, setRange] = useState(12);
  const [daysRange, setDaysRange] = useState(12);
  const [trendRange, setTrendRange] = useState(12);
  const [basis, setBasis] = useState(15);
  const buckets = data.ageing?.[basis];
  const showDays = data.collectionDays !== undefined;

  return (
    <section className="ix-section" aria-label="Receivables command center">
      <SectionHead title="Receivables command center" pill={`${formatINR(data.total)} outstanding`} />
      <div className="ix-grid three">
        <StatCard label="Total Receivable" value={formatINR(data.total)} sub={`${data.overduePct.toFixed(2)}% overdue`} />
        {showDays && <StatCard label="Avg Collection Days" value={`${data.collectionDays} Days`} valueTone="indigo" sub="Receivable turnover this month" />}
        <StatCard
          label="Oldest Overdue"
          value={data.oldest ? `${data.oldest.days} Days` : '—'}
          valueTone="red"
          sub={data.oldest ? data.oldest.party : 'Nothing overdue'}
        />
      </div>

      <div className="ix-grid wide-left">
        <div className="ix-card ix-chart-card">
          <div className="ix-card-head">
            <h3>Receivable Amount</h3>
            <div className="ix-tools">
              <Legend items={[{ label: 'Outstanding Amount', color: SERIES.primary }]} />
              <RangeSelect value={range} onChange={setRange} options={MONTH_RANGES} label="Receivable amount period" />
            </div>
          </div>
          <div className="ix-split-pill">
            <span>
              <b>{formatRupees(data.notOverdue)}</b> Not Overdue
            </span>
            <span className="indigo">
              <b>{formatRupees(data.overdue)}</b> Overdue
            </span>
          </div>
          <LineChart
            data={months.slice(-range)}
            series={[{ key: 'receivables', label: 'Outstanding', color: SERIES.primary }]}
            area
            height={300}
            yFormat={fullInr}
            valueFormat={(v) => formatRupees(Math.round(v))}
            caption="Receivables outstanding at each month end"
          />
        </div>

        {buckets && (
        <div className="ix-card">
          <div className="ix-card-head">
            <h3>Ageing Summary</h3>
            <RangeSelect
              value={basis}
              onChange={setBasis}
              options={[
                [15, 'Past 15 Days'],
                [30, 'Past 30 Days'],
              ]}
              label="Ageing bucket size"
            />
          </div>
          <div className="ix-ageing">
            {buckets.map((b, i) => (
              <div key={b.label}>
                <span className="ix-age-bar" style={{ background: AGE_COLORS[i] }} />
                <span className="ix-age-label">{b.label}</span>
                <strong>{formatRupees(b.amount)}</strong>
                <small>{b.pct.toFixed(2)}%</small>
              </div>
            ))}
          </div>
          <p className="ix-note">
            {data.overdue
              ? `${data.beyond45Pct.toFixed(2)}% of overdue sits beyond 45 days${data.beyond45Pct >= 50 ? ' — concentrate recovery there.' : '.'}`
              : 'Nothing is overdue right now.'}
          </p>
        </div>
        )}
      </div>

      <div className="ix-grid trio">
        {showDays && (
        <div className="ix-card ix-chart-card">
          <div className="ix-card-head">
            <h3>Average Collection Days</h3>
            <div className="ix-tools">
              <Legend items={[{ label: 'Collections', color: SERIES.primary }]} />
              <RangeSelect value={daysRange} onChange={setDaysRange} options={MONTH_RANGES} label="Average collection days period" />
            </div>
          </div>
          <LineChart
            data={months.slice(-daysRange)}
            series={[{ key: 'collectionDays', label: 'Collection days', color: SERIES.primary }]}
            height={210}
            yFormat={(v) => String(Math.round(v))}
            valueFormat={(v) => `${Math.round(v)} days`}
            caption="Amount-weighted age of open receivables at each month end, in days"
          />
          <div className="ix-foot-stats">
            <div>
              <span>Receivable turnover this month</span>
              <strong className="big">{data.collectionDays} Days</strong>
            </div>
          </div>
        </div>
        )}

        {data.trend !== false && (
        <div className="ix-card ix-chart-card">
          <div className="ix-card-head">
            <h3>Sales and Collection Trend</h3>
            <div className="ix-tools">
              <Legend
                items={[
                  { label: 'Sales', color: SERIES.second },
                  { label: 'Collection', color: SERIES.primary },
                ]}
              />
              <RangeSelect value={trendRange} onChange={setTrendRange} options={MONTH_RANGES} label="Sales and collection period" />
            </div>
          </div>
          <ColumnChart
            data={months.slice(-trendRange)}
            series={[
              { key: 'sales', label: 'Sales', color: SERIES.second },
              { key: 'collections', label: 'Collection', color: SERIES.primary },
            ]}
            height={210}
            valueFormat={(v) => formatRupees(Math.round(v))}
            caption="Sales and collections per month"
          />
          <div className="ix-foot-stats">
            {data.salesThisMonth !== undefined && (
              <div>
                <span>Sales this month</span>
                <strong>{formatRupees(data.salesThisMonth)}</strong>
              </div>
            )}
            {data.collectionsThisMonth !== undefined && (
              <div>
                <span>Recovery this month</span>
                <strong>{formatRupees(data.collectionsThisMonth)}</strong>
              </div>
            )}
          </div>
        </div>
        )}

        {data.topCustomers && (
        <div className="ix-card">
          <div className="ix-card-head">
            <h3>Top Customers</h3>
            <span className="ix-tag">By sales this month</span>
          </div>
          <ul className="ix-top-list">
            {data.topCustomers.map((c) => (
              <li key={c.party}>
                <span className="ix-avatar">{c.party[0]}</span>
                <span className="ix-top-name">{c.party}</span>
                <strong>{formatRupees(c.amount)}</strong>
              </li>
            ))}
            {!data.topCustomers.length && <li className="muted">No customers yet.</li>}
          </ul>
        </div>
        )}
      </div>

      {data.insight && (
      <div className="ix-insight">
        <div>
          <h3>Collection Insight</h3>
          <p>{data.insight}</p>
        </div>
        <button type="button" className="ix-btn" onClick={() => navigate('collection?tab=actions')}>
          Draft follow-ups
        </button>
      </div>
      )}
    </section>
  );
}

// ---------------------------------------------- 3. Payables command center

const TIMELINE_COLORS = { overdue: '#dc4a2b', week: '#ee8a4c', month: '#f0b64a', later: '#3a9bb0' };

function PayablesCenter({ data, months }) {
  const [range, setRange] = useState(12);
  const max = Math.max(1, ...data.timeline.map((t) => t.amount));
  return (
    <section className="ix-section" aria-label="Payables command center">
      <SectionHead title="Payables command center" pill={`${formatINR(data.total)} due`} />
      <div className="ix-grid three">
        <StatCard label="Total Payable" value={formatINR(data.total)} sub={`${data.overduePct.toFixed(2)}% overdue`} />
        <StatCard
          label="Cash Required This Week"
          value={formatRupees(data.cashThisWeek)}
          valueTone="green"
          sub={`${data.overdueBills} bill${data.overdueBills === 1 ? '' : 's'} overdue`}
          info="Supplier bills falling due in the next 7 days (overdue bills are shown separately)"
        />
        <StatCard
          label="Vendor Concentration"
          value={data.vendorConcentrationPct == null ? '--' : `${data.vendorConcentrationPct.toFixed(2)}%`}
          valueTone="indigo"
          sub={`Top 5 vendors' share of ${data.vendors} vendor${data.vendors === 1 ? '' : 's'}`}
          info="Share of total payables owed to your five largest suppliers"
        />
      </div>

      <div className="ix-grid wide-left">
        {data.trend !== false && (
        <div className="ix-card ix-chart-card">
          <div className="ix-card-head">
            <h3>Purchase And Payment Trend</h3>
            <div className="ix-tools">
              <Legend
                items={[
                  { label: 'Purchase', color: SERIES.second },
                  { label: 'Payment', color: SERIES.primary },
                ]}
              />
              <RangeSelect value={range} onChange={setRange} options={MONTH_RANGES} label="Purchase and payment period" />
            </div>
          </div>
          <ColumnChart
            data={months.slice(-range)}
            series={[
              { key: 'purchases', label: 'Purchase', color: SERIES.second },
              { key: 'payments', label: 'Payment', color: SERIES.primary },
            ]}
            height={300}
            yFormat={fullInr}
            valueFormat={(v) => formatRupees(Math.round(v))}
            caption="Purchases and payments per month"
          />
        </div>
        )}

        <div className="ix-card">
          <div className="ix-card-head">
            <h3>Payables due timeline &amp; ageing</h3>
          </div>
          <ul className="ix-timeline">
            {data.timeline.map((t) => (
              <li key={t.key} title={`${t.count} bill${t.count === 1 ? '' : 's'}${t.key === 'later' ? ' due after this month' : ''}`}>
                <span className="ix-timeline-row">
                  <span>
                    <i style={{ background: TIMELINE_COLORS[t.key] }} />
                    {t.label}
                  </span>
                  <strong>{formatRupees(t.amount)}</strong>
                </span>
                <span className="ix-track">
                  <span style={{ width: `${(t.amount / max) * 100}%`, background: TIMELINE_COLORS[t.key] }} />
                </span>
              </li>
            ))}
          </ul>
          <p className="ix-mint">Cash required this week: {formatRupees(data.cashThisWeek)}</p>
        </div>
      </div>
    </section>
  );
}

// ----------------------------------------------------- 4. Cashflow analytics

function CashflowAnalytics({ data, months }) {
  const [range, setRange] = useState(6);
  const [refreshing, setRefreshing] = useState(false);
  const shown = months.slice(-range);
  const positive = data.net >= 0;
  const { yoy, largestChange } = data;

  async function refresh() {
    setRefreshing(true);
    try {
      await triggerSync();
    } catch {
      // The status card in the sidebar reports sync failures.
    } finally {
      setRefreshing(false);
    }
  }

  const yoyCard = (label, d, tone) => (
    <div className="ix-card ix-side">
      <span className="ix-stat-label">{label}</span>
      {d.before ? (
        <>
          <strong className={tone}>
            {d.pct >= 0 ? <ChevronUp size={16} strokeWidth={2.6} /> : <ChevronDown size={16} strokeWidth={2.6} />} {pct2(d.pct)}
          </strong>
          <small>
            <b className={tone}>{formatINR(d.now)}</b> vs {formatINR(d.before)} in {yoy.label}
          </small>
        </>
      ) : (
        <>
          <strong className={tone}>New</strong>
          <small>
            <b className={tone}>{formatINR(d.now)}</b> · nothing outstanding in {yoy.label}
          </small>
        </>
      )}
    </div>
  );

  return (
    <section className="ix-section" aria-label="Cashflow analytics">
      <SectionHead title="Cashflow analytics" />
      <div className="ix-grid analytics">
        <div className="ix-card ix-chart-card">
          <div className="ix-card-head">
            <h3>Cash-flow position · AR vs AP</h3>
            <RangeSelect
              value={range}
              onChange={setRange}
              options={[
                [6, 'Past 6 months'],
                [12, 'Past 12 months'],
              ]}
              label="Cash-flow position period"
            />
          </div>
          <Legend
            items={[
              { label: 'Receivables (AR)', color: SERIES.primary, value: formatRupees(data.receivablesNow) },
              { label: 'Payables (AP)', color: SERIES.second, value: formatRupees(data.payablesNow) },
            ]}
          />
          <ColumnChart
            data={shown}
            series={[
              { key: 'receivables', label: 'Receivables (AR)', color: SERIES.primary },
              { key: 'payables', label: 'Payables (AP)', color: SERIES.second },
            ]}
            height={250}
            valueFormat={(v) => formatRupees(Math.round(v))}
            caption="Receivables and payables at each month end"
          />
          <p className="ix-mint">
            {positive ? 'Net position positive' : 'Net position negative'} · {positive ? '+' : '-'}
            {formatRupees(Math.abs(data.net))} {positive ? 'inflow over outflow' : 'outflow over inflow'}
          </p>
        </div>

        <div className="ix-side-stack">
          <div className="ix-card ix-side">
            <span className="ix-stat-label">Monthly trend</span>
            <strong className={positive ? 'green' : 'red'}>
              {positive ? '+' : ''}
              {data.netLabel} net
            </strong>
            <small>
              {data.positiveMonths} of {Math.min(6, months.length)} months positive
            </small>
          </div>
          <div className="ix-card ix-side">
            <span className="ix-stat-label">Largest change</span>
            <strong className={largestChange.pct > 0 && largestChange.label === 'Payables' ? 'red' : 'green'}>
              {largestChange.label} {largestChange.pct < 0 ? '▼' : '▲'} {pct2(largestChange.pct)}
            </strong>
            <small>Month over month</small>
          </div>
          <div className="ix-side-pair">
            {yoyCard('Receivables YoY', yoy.receivables, 'green')}
            {yoyCard('Payables YoY', yoy.payables, 'indigo')}
          </div>
          <div className="ix-navy">
            <div className="ix-navy-head">
              <span>Insight</span>
              <button type="button" onClick={refresh} disabled={refreshing}>
                {refreshing ? <Loader2 size={11} className="spin" /> : <RefreshCw size={11} />} Refresh
              </button>
            </div>
            <p>{data.insight}</p>
          </div>
        </div>
      </div>
    </section>
  );
}
