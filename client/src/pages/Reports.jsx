import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import Fab from '../components/Fab.jsx';
import { formatRupees, getReports, navigate, useLiveData } from '../lib.js';
import { REPORT_CATEGORIES, REPORTS } from '../reports.js';
import { useAuth } from '../auth.jsx';
import '../reports.css';

function statText(stat, summary) {
  if (!stat?.key || !summary) return '—';
  const value = summary.stats[stat.key];
  if (value == null) return '—';
  return stat.format === 'rupees' ? formatRupees(Math.round(value)) : Number(value).toLocaleString('en-IN');
}

export default function Reports({ status }) {
  const { data, error } = useLiveData(getReports);
  const { can } = useAuth();
  const mine = REPORTS.filter((r) => can(`report.${r.id}`));
  const countFor = (category) => mine.filter((r) => r.category === category).length;
  const [category, setCategory] = useState('all');
  const [query, setQuery] = useState('');

  const company = data?.company ?? status?.company ?? '';
  const q = query.trim().toLowerCase();

  const sections = useMemo(
    () =>
      REPORT_CATEGORIES.filter((c) => category === 'all' || category === c.id)
        .map((c) => ({
          ...c,
          reports: mine.filter(
            (r) => r.category === c.id && (!q || r.title.toLowerCase().includes(q) || r.description.toLowerCase().includes(q)),
          ),
        }))
        .filter((c) => c.reports.length),
    [category, q, mine.length], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const month = data?.thisMonth;

  return (
    <div className="page rp-page">
      <header className="rp-head">
        <h1>
          {company && <span className="rp-company">{company}</span>}
          <span className="rp-title">Reports</span>
        </h1>
        <label className="rp-search">
          <Search size={15} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search reports…" aria-label="Search reports" />
        </label>
      </header>

      <div className="rp-body">
        <aside className="rp-side">
          <nav className="rp-card-box" aria-label="Report categories">
            <p className="rp-eyebrow">Categories</p>
            <button type="button" className={`rp-cat${category === 'all' ? ' on' : ''}`} onClick={() => setCategory('all')}>
              All reports <span className="rp-count">{mine.length}</span>
            </button>
            {REPORT_CATEGORIES.filter((c) => countFor(c.id)).map((c) => (
              <button key={c.id} type="button" className={`rp-cat${category === c.id ? ' on' : ''}`} onClick={() => setCategory(c.id)}>
                {c.label} <span className="rp-count">{countFor(c.id)}</span>
              </button>
            ))}
          </nav>

          <section className="rp-card-box rp-month" aria-label="This month">
            <p className="rp-eyebrow">This month</p>
            <dl>
              <div>
                <dt>Gross sales</dt>
                <dd>{month?.grossSales != null ? formatRupees(Math.round(month.grossSales)) : '—'}</dd>
              </div>
              <div>
                <dt>Receivables</dt>
                <dd>{month?.receivables != null ? formatRupees(Math.round(month.receivables)) : '—'}</dd>
              </div>
              <div>
                <dt>Avg collection</dt>
                <dd>{month?.avgCollectionDays != null ? `${month.avgCollectionDays} days` : '—'}</dd>
              </div>
            </dl>
            {error && !data && <p className="rp-note">{error.message}</p>}
          </section>
        </aside>

        <div className="rp-main">
          {sections.map((section) => (
            <section key={section.id} className="rp-section" aria-label={section.label}>
              <div className="rp-section-head">
                <h2>{section.label}</h2>
                <span className="rp-rule" />
                <span className="rp-n">
                  {section.reports.length} report{section.reports.length === 1 ? '' : 's'}
                </span>
              </div>
              {section.reports.map((r) => {
                const Icon = r.icon;
                return (
                  <article key={r.id} className="rp-report">
                    <span className="rp-icon">
                      <Icon size={18} strokeWidth={1.9} />
                    </span>
                    <div className="rp-text">
                      <h3>{r.title}</h3>
                      <p>{r.description}</p>
                    </div>
                    {r.stat && (
                      <div className="rp-stat" title={r.stat.note}>
                        <span>{r.stat.label}</span>
                        <strong>{statText(r.stat, data)}</strong>
                      </div>
                    )}
                    <button type="button" className="rp-view" onClick={() => navigate(`reports/${r.id}`)} aria-label={`View ${r.title}`}>
                      View →
                    </button>
                  </article>
                );
              })}
            </section>
          ))}
          {!sections.length && <div className="rp-empty">No reports match “{query}”.</div>}
        </div>
      </div>

      <Fab />
    </div>
  );
}
