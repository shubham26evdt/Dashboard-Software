import { useState } from 'react';
import {
  ArrowRight,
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
import Fab from '../components/Fab.jsx';
import DashboardInsights from './DashboardInsights.jsx';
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
    <div className="page dashboard">
      {live && !live.connected && <OfflineBanner status={live} />}
      <PromoCarousel />

      <section className={`overview${data.netWorking ? '' : ' no-net'}`} aria-label="Overview">
        {data.netWorking && <NetWorkingCard net={data.netWorking} />}
        {data.kpis.map((kpi) => (
          <KpiCard key={kpi.key} kpi={kpi} />
        ))}
        {data.highlights.length > 0 && (
          <div className="panel highlights">
            <h3>Today's highlights</h3>
            <ul>
              {data.highlights.map((h) => (
                <li key={h.text}>
                  <span className={`bullet tone-${h.tone}`} />
                  {h.text}
                </li>
              ))}
            </ul>
          </div>
        )}
        {data.netWorking && (
        <div className="panel alerts">
          <h3>
            <TriangleAlert size={16} strokeWidth={2.4} /> Important alerts
          </h3>
          {data.alerts.length ? (
            <ul>
              {data.alerts.map((a) => (
                <li key={a}>
                  <span className="bullet tone-red" />
                  {a}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">Nothing needs your attention right now.</p>
          )}
        </div>
        )}
      </section>

      {data.priorities.length > 0 && (
        <section className="priorities" aria-label="Today's priorities">
          <div className="section-head">
            <h2>Today's priorities</h2>
            <span className="soft-pill">{data.priorities.length} action items</span>
          </div>
          <div className="priority-grid">
            {data.priorities.map((p) => (
              <PriorityCard key={p.key} item={p} />
            ))}
          </div>
        </section>
      )}

      {data.insights && <DashboardInsights data={data.insights} />}

      <Fab />
    </div>
  );
}

function NetWorkingCard({ net }) {
  const up = net.momPct >= 0;
  return (
    <article className="net-card">
      <span className="net-circle" aria-hidden="true" />
      <div className="net-label">
        NET WORKING POSITION
        <span className="net-info" title="Receivables minus payables, from your Tally bills outstanding.">
          <Info size={13} />
        </span>
      </div>
      <div className="net-amount">{formatINR(net.amount)}</div>
      <div className="net-pill-row">
        <span className="mint-pill">
          {up ? '▲' : '▼'} {Math.abs(net.momPct).toFixed(2)}% MoM
        </span>
        <span className="net-compare">{net.comparison}</span>
      </div>
      <p className="net-copy">
        {net.headline}
        {net.overduePct > 0 ? ` — but ${net.overduePct.toFixed(2)}% of it is overdue.` : '.'}
      </p>
      <div className="net-tiles">
        <div className="net-tile">
          <span>Receivables</span>
          <strong>{formatINR(net.receivables)}</strong>
        </div>
        <div className="net-tile">
          <span>Payables</span>
          <strong>{formatINR(net.payables)}</strong>
        </div>
        <a className="net-tile net-link" href="#/cash-bank" title="See each cash and bank account">
          <span>Cash &amp; Bank</span>
          <strong>{formatINR(net.cashAndBank)}</strong>
        </a>
      </div>
    </article>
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
        <span className={`kpi-icon tone-${kpi.tone}`}>
          <Icon size={16} strokeWidth={2.3} />
        </span>
        <span className={`badge tone-${kpi.badge.tone}`}>{kpi.badge.text}</span>
      </div>
      <div className="kpi-value">{kpi.format === 'inr' ? formatINR(kpi.value) : kpi.value.toLocaleString('en-IN')}</div>
      <div className="kpi-label">{kpi.label}</div>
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

function PriorityCard({ item }) {
  return (
    <article className="priority-card">
      <div className="p-title">
        <span className={`p-dot tone-${item.dot}`} />
        {item.title}
      </div>
      <div className={`p-value${item.valueTone ? ` tone-${item.valueTone}` : ''}`}>
        {item.value.toLocaleString('en-IN')}
        <span className="p-unit">{item.unit}</span>
      </div>
      <button type="button" className="soft-btn" onClick={() => navigate(item.href)}>
        {item.action} <ArrowRight size={14} strokeWidth={2.4} />
      </button>
    </article>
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
