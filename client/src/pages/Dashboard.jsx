import { useState } from 'react';
import {
  BellRing,
  ChevronRight,
  CreditCard,
  Download,
  FileText,
  Info,
  Landmark,
  Loader2,
  RefreshCw,
  TriangleAlert,
  WifiOff,
} from 'lucide-react';
import PromoCarousel from '../components/PromoCarousel.jsx';
import { SCENE_KEY, Stack, bundleSize, unitText } from '../components/MoneyScene.jsx';
import { useAuth } from '../auth.jsx';
import Fab from '../components/Fab.jsx';
import DashboardInsights from './DashboardInsights.jsx';
import '../dashboard.css';
import { formatINR, getDashboard, navigate, timeAgo, triggerSync, useLiveData, useNow } from '../lib.js';

const KPI_ICONS = { download: Download, 'credit-card': CreditCard, landmark: Landmark, 'file-text': FileText };

export default function Dashboard({ status }) {
  const { data, error, loading } = useLiveData(getDashboard);

  if (!data) {
    return (
      <div className="page">
        {loading ? <div className="loading-card"><Loader2 className="spin" size={18} /> Loading dashboard…</div> : <ConnectingCard status={error?.data?.status ?? status} error={error} />}
      </div>
    );
  }

  const live = status ?? data.status;
  return (
    <>
    {data.netWorking && <MoneyPicture net={data.netWorking} insights={data.insights} />}
    <div className="page dashboard">
      {live && !live.connected && <OfflineBanner status={live} />}
      {!data.netWorking && (
        data.kpis.length > 0 && (
          <section className="overview no-net" aria-label="Overview">
            {data.kpis.map((kpi) => (
              <KpiCard key={kpi.key} kpi={kpi} />
            ))}
          </section>
        )
      )}

      <div className="today">
        {data.priorities.length > 0 && <TodoList items={data.priorities} />}
        {(data.alerts.length > 0 || data.highlights.length > 0) && <Notes alerts={data.alerts} highlights={data.highlights} />}
      </div>

      {data.insights && <DashboardInsights data={data.netWorking ? { ...data.insights, intelligence: null } : data.insights} />}

      <PromoCarousel />

      <Fab />
    </div>
    </>
  );
}

/** What is owed to you, what you owe and what you hold: three stacks of money at one scale, coloured by how late it is. */
function MoneyPicture({ net, insights }) {
  const { can } = useAuth();
  const rec = insights?.receivables;
  const pay = insights?.payables;
  const stock = insights?.intelligence?.inventory;
  const sum = (list) => list.reduce((s, x) => s + x.amount, 0);
  const ages = rec?.ageing?.[15];
  const due = (key) => pay?.timeline?.find((t) => t.key === key)?.amount ?? 0;
  const lateIn = net.receivables * (net.overduePct / 100);
  const stacks = [
    {
      key: 'in',
      name: 'To collect',
      total: net.receivables,
      to: 'collection',
      late: lateIn,
      // from the bottom up: what has been lying there longest is at the bottom
      parts: ages
        ? [
            { tone: 'old', amount: ages.at(-1).amount },
            { tone: 'late', amount: sum(ages.slice(0, -1)) },
            { tone: 'fresh', amount: rec.notOverdue },
          ]
        : [
            { tone: 'late', amount: lateIn },
            { tone: 'fresh', amount: net.receivables - lateIn },
          ],
    },
    {
      key: 'out',
      name: 'To pay',
      total: net.payables,
      to: 'purchases/payables',
      late: due('overdue'),
      parts: pay?.timeline
        ? [
            { tone: 'late', amount: due('overdue') },
            { tone: 'soon', amount: due('week') + due('month') },
            { tone: 'fresh', amount: due('later') },
          ]
        : [{ tone: 'fresh', amount: net.payables }],
    },
    { key: 'bank', name: 'Cash and bank', total: net.cashAndBank, to: 'cash-bank', late: 0, parts: [{ tone: 'fresh', amount: net.cashAndBank }] },
  ];
  const unit = bundleSize(Math.max(...stacks.map((s) => s.total)));
  const shown = new Set(stacks.flatMap((s) => s.parts.filter((p) => p.amount > 0).map((p) => p.tone)));
  const late = Math.round(net.overduePct);
  const lateText = late >= 100 ? 'all of it is overdue' : late > 0 ? `${late}% of it is overdue` : 'none of it is overdue';
  return (
    <section className="money" aria-label="Money position">
      <Water />
      <div className="money-in">
        <div className="money-say">
          <h1>
            {net.receivables > 0 ? `${formatINR(net.receivables)} is owed to you, and ${lateText}` : 'No customer owes you money right now'}
          </h1>
          <p>
            After what you owe, your net working position is {formatINR(net.amount)}.
            {stock ? ` Stock on hand is ${formatINR(stock.value)}.` : ''}
            {stock?.review && (
              <>
                {' '}
                <a href="#/stock">Review negative stock</a>
              </>
            )}
          </p>
          <div className="money-do">
            {can('crm.collection') && (
              <button type="button" className="key-go" onClick={() => navigate('collection')}>
                <BellRing size={18} aria-hidden="true" /> Collect payments
              </button>
            )}
            {can('create.receipts') && (
              <button type="button" className="key-glass" onClick={() => navigate('entries/receipts')}>
                <Download size={18} aria-hidden="true" /> Record a receipt
              </button>
            )}
          </div>
          <ul className="money-key">
            {SCENE_KEY.filter((k) => shown.has(k.tone)).map((k) => (
              <li key={k.tone}>
                <i style={{ background: k.color }} />
                {k.label}
              </li>
            ))}
            {shown.size > 0 && <li>One bundle is {unitText(unit)}</li>}
          </ul>
        </div>
        <div className="money-stacks">
          {stacks.map((s) => (
            <a key={s.key} href={`#/${s.to}`}>
              <Stack parts={s.parts} unit={unit} />
              <span className="xw">{s.name}</span>
              <strong className="xw">{formatINR(s.total)}</strong>
              {s.late > 0 ? <em>{formatINR(s.late)} overdue</em> : <small>{s.key === 'bank' ? 'In hand' : 'Nothing overdue'}</small>}
            </a>
          ))}
        </div>
      </div>
    </section>
  );
}

/** The layered water and contour lines behind the picture. */
function Water() {
  return (
    <svg className="money-water" viewBox="0 0 1440 480" preserveAspectRatio="none" aria-hidden="true">
      <path d="M0 130C220 40 420 220 700 120S1180 20 1440 110V480H0Z" fill="#0f4e5c" />
      <path d="M0 270C260 190 470 330 760 230S1230 170 1440 235V480H0Z" fill="#125a6a" />
      <path d="M0 390C240 340 520 440 820 360S1260 330 1440 365V480H0Z" fill="#186b7e" />
      {['M0 130C220 40 420 220 700 120S1180 20 1440 110', 'M0 200C240 110 440 270 730 170S1200 90 1440 170', 'M0 270C260 190 470 330 760 230S1230 170 1440 235', 'M0 390C240 340 520 440 820 360S1260 330 1440 365'].map((d) => (
        <path key={d} d={d} fill="none" stroke="#fff" strokeOpacity="0.17" vectorEffect="non-scaling-stroke" />
      ))}
    </svg>
  );
}

/** Today's work as one list, what needs doing first. */
function TodoList({ items }) {
  const sorted = [...items].sort((a, b) => (b.value > 0) - (a.value > 0));
  return (
    <section className="todo" aria-labelledby="todo-title">
      <h2 id="todo-title">To do today</h2>
      <ul>
        {sorted.map((item) => (
          <li key={item.key}>
            <button type="button" className={item.value ? '' : 'nil'} onClick={() => navigate(item.href)}>
              <strong>{item.value.toLocaleString('en-IN')}</strong>
              <span className="todo-name">
                {item.title}
                <small>{item.unit}</small>
              </span>
              <span className="todo-go">
                {item.action} <ChevronRight size={15} aria-hidden="true" />
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Notes({ alerts, highlights }) {
  return (
    <section className="notes" aria-labelledby="notes-title">
      <h2 id="notes-title">Needs your attention</h2>
      <ul>
        {alerts.map((a) => (
          <li className="bad" key={a}>
            <TriangleAlert size={16} aria-label="Alert" />
            {a}
          </li>
        ))}
        {highlights.map((h) => (
          <li key={h.text}>
            <Info size={16} aria-label="Note" />
            {h.text}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Cards that open a page with the figures behind them. */
const KPI_LINKS = { cash: { to: 'cash-bank', title: 'See each cash and bank account' } };

function KpiCard({ kpi }) {
  const Icon = KPI_ICONS[kpi.icon] ?? FileText;
  const link = KPI_LINKS[kpi.key];
  const body = (
    <>
      <div className="kpi-top">
        <span className="kpi-icon">
          <Icon size={17} strokeWidth={2} />
        </span>
        <span className="kpi-label">{kpi.label}</span>
      </div>
      <div className="kpi-value">{kpi.format === 'inr' ? formatINR(kpi.value) : kpi.value.toLocaleString('en-IN')}</div>
      <span className={`badge tone-${kpi.badge.tone}`}>{kpi.badge.text}</span>
    </>
  );
  return link ? (
    <a className="kpi-card kpi-link" href={`#/${link.to}`} title={link.title}>
      {body}
    </a>
  ) : (
    <article className="kpi-card">{body}</article>
  );
}

function OfflineBanner({ status }) {
  const now = useNow(5000);
  return (
    <div className="offline-banner" role="status">
      <WifiOff size={15} />
      <span>
        TallyPrime is offline. Showing data from the last sync {status.lastSyncAt ? timeAgo(status.lastSyncAt, now) : ''}.
        {status.lastError ? ` ${status.lastError}` : ''}
      </span>
    </div>
  );
}

function ConnectingCard({ status, error }) {
  const [busy, setBusy] = useState(false);
  const retry = async () => {
    setBusy(true);
    await triggerSync().catch(() => {});
    setBusy(false);
  };
  const message = status?.lastError || (error && error.status !== 503 ? error.message : null);
  const viaConnector = Boolean(status?.connector?.enabled);

  return (
    <div className="connect-card">
      <div className="connect-head">
        <Loader2 className="spin" size={21} />
        <div>
          <h2>Connecting to TallyPrime…</h2>
          <p className="muted">
            {viaConnector ? (
              <>Waiting for the first sync through the Tally Connector.</>
            ) : (
              <>
                Waiting for the first sync from <code>{status?.tallyUrl || 'http://localhost:9000'}</code>.
              </>
            )}{' '}
            The dashboard opens as soon as TallyPrime answers.
          </p>
        </div>
      </div>
      {message && <div className="connect-error">{message}</div>}
      <ol className="connect-steps">
        <li>Open TallyPrime and load the company you want on the dashboard.</li>
        <li>
          Press <kbd>F1</kbd> (Help) → <b>Settings</b> → <b>Connectivity</b>.
        </li>
        <li>
          Set <b>TallyPrime acts as</b> to <b>Both</b> (or <b>Server</b>) and the <b>Port</b> to <b>9000</b>, then save.
        </li>
        <li>
          {viaConnector ? (
            <>Open <b>Tally Connector</b> on that PC and check that it says <b>Connected</b>.</>
          ) : (
            <>
              Point the connector at it with <code>TALLY_URL</code> in <code>.env</code> (default <code>http://localhost:9000</code>) and
              restart the server.
            </>
          )}
        </li>
      </ol>
      <button type="button" className="primary-btn" onClick={retry} disabled={busy}>
        <RefreshCw size={13} className={busy ? 'spin' : ''} /> Try again now
      </button>
    </div>
  );
}
