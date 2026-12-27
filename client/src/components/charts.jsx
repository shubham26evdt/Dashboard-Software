import { useLayoutEffect, useMemo, useRef, useState } from 'react';

// Small SVG charts for the dashboard: a line/area chart and a (grouped) column
// chart. Thin marks, hairline grid, a hover tooltip on every chart and a
// visually hidden table with the same numbers for screen readers.

export const SERIES = {
  primary: '#0f4e5c', // receivables, collections, payments
  second: '#3a9bb0', // payables, sales, purchases
};

const GRID = '#ecefee';
const AXIS_TEXT = '#6a7473';
const FONT = 12.5;

function useWidth() {
  const ref = useRef(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

function niceStep(raw) {
  const exp = 10 ** Math.floor(Math.log10(raw));
  const f = raw / exp;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * exp;
}

/** Clean y ticks from 0 to just above the max. */
function ticksFor(max, count = 5) {
  if (!(max > 0)) return [0, 1, 2, 3, 4, 5].map((n) => n * 20);
  const step = niceStep(max / count);
  const top = Math.ceil(max / step) * step;
  return Array.from({ length: Math.round(top / step) + 1 }, (_, i) => +(i * step).toFixed(6));
}

/** "18L", "8.5 Cr", "60K" */
export function compactInr(n) {
  const abs = Math.abs(n);
  const trim = (x) => String(+x.toFixed(1));
  if (abs >= 1e7) return `${trim(n / 1e7)} Cr`;
  if (abs >= 1e5) return `${trim(n / 1e5)}L`;
  if (abs >= 1e3) return `${trim(n / 1e3)}K`;
  return String(Math.round(n));
}

export const fullInr = (n) => Math.round(n).toLocaleString('en-IN');

function Tooltip({ x, y, width, title, rows }) {
  const left = Math.min(Math.max(x + 14, 0), Math.max(width - 190, 0));
  return (
    <div className="chart-tip" style={{ left, top: Math.max(y - 10, 0) }} role="status">
      <strong>{title}</strong>
      {rows.map((r) => (
        <span key={r.label}>
          <i style={{ background: r.color }} />
          {r.label}
          <b>{r.value}</b>
        </span>
      ))}
    </div>
  );
}

function DataTable({ caption, data, series, format }) {
  return (
    <table className="sr-only">
      <caption>{caption}</caption>
      <thead>
        <tr>
          <th>Month</th>
          {series.map((s) => (
            <th key={s.key}>{s.label}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {data.map((d) => (
          <tr key={d.key ?? d.label}>
            <td>{d.title ?? d.label}</td>
            {series.map((s) => (
              <td key={s.key}>{format(d[s.key])}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function useFrame(data, series, height, yFormat, width) {
  return useMemo(() => {
    const max = Math.max(0, ...data.flatMap((d) => series.map((s) => d[s.key] || 0)));
    const ticks = ticksFor(max);
    const top = ticks[ticks.length - 1] || 1;
    const longest = Math.max(...ticks.map((t) => yFormat(t).length));
    const pad = { top: 10, right: 14, bottom: 30, left: Math.max(28, longest * 7 + 14) };
    const plotW = Math.max(10, width - pad.left - pad.right);
    const plotH = Math.max(10, height - pad.top - pad.bottom);
    const y = (v) => pad.top + plotH - (Math.max(0, v) / top) * plotH;
    return { ticks, pad, plotW, plotH, y };
  }, [data, series, height, yFormat, width]);
}

function Axes({ frame, width, labels, xAt, yFormat }) {
  const { ticks, pad, plotH, y } = frame;
  return (
    <g aria-hidden="true">
      {ticks.map((t) => (
        <g key={t}>
          <line x1={pad.left} x2={width - pad.right} y1={y(t)} y2={y(t)} stroke={GRID} strokeWidth="1" shapeRendering="crispEdges" />
          <text x={pad.left - 10} y={y(t)} dy="0.35em" textAnchor="end" fontSize={FONT} fill={AXIS_TEXT}>
            {yFormat(t)}
          </text>
        </g>
      ))}
      {labels.map((l, i) => (width - pad.left) / labels.length < 30 && (labels.length - 1 - i) % 2 ? null : (
        <text key={`${l}-${i}`} x={xAt(i)} y={pad.top + plotH + 20} textAnchor="middle" fontSize={FONT} fill={AXIS_TEXT}>
          {l}
        </text>
      ))}
    </g>
  );
}

/** Line chart, optionally with a soft area wash (single or multiple series on one axis). */
export function LineChart({ data, series, height = 280, area = false, yFormat = compactInr, valueFormat = fullInr, caption }) {
  const [ref, width] = useWidth();
  const [hover, setHover] = useState(null);
  const frame = useFrame(data, series, height, yFormat, width);
  const { pad, plotW, plotH, y } = frame;
  const n = data.length;
  const xAt = (i) => pad.left + (n <= 1 ? plotW / 2 : (i * plotW) / (n - 1));

  function onMove(e) {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left - pad.left;
    const i = Math.round((px / plotW) * (n - 1));
    setHover(Math.min(n - 1, Math.max(0, i)));
  }

  return (
    <div className="chart" ref={ref} style={{ height }}>
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label={caption} onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
          <Axes frame={frame} width={width} labels={data.map((d) => d.label)} xAt={xAt} yFormat={yFormat} />
          {series.map((s) => {
            const pts = data.map((d, i) => [xAt(i), y(d[s.key] || 0)]);
            const line = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0]},${p[1]}`).join('');
            return (
              <g key={s.key}>
                {area && <path d={`${line}L${pts[n - 1][0]},${pad.top + plotH}L${pts[0][0]},${pad.top + plotH}Z`} fill={s.color} opacity="0.12" />}
                <path d={line} fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
                {pts.map((p, i) => (
                  <circle key={i} cx={p[0]} cy={p[1]} r={hover === i ? 5.5 : 4} fill={s.color} stroke="#fff" strokeWidth="2" />
                ))}
              </g>
            );
          })}
          {hover != null && (
            <line x1={xAt(hover)} x2={xAt(hover)} y1={pad.top} y2={pad.top + plotH} stroke="#c9cfce" strokeWidth="1" pointerEvents="none" />
          )}
          <rect x={pad.left} y={pad.top} width={plotW} height={plotH} fill="transparent" />
        </svg>
      )}
      {hover != null && (
        <Tooltip
          x={xAt(hover)}
          y={Math.min(...series.map((s) => y(data[hover][s.key] || 0)))}
          width={width}
          title={data[hover].title ?? data[hover].label}
          rows={series.map((s) => ({ label: s.label, color: s.color, value: valueFormat(data[hover][s.key] || 0) }))}
        />
      )}
      <DataTable caption={caption} data={data} series={series} format={valueFormat} />
    </div>
  );
}

function columnPath(x, w, yTop, yBase) {
  const h = yBase - yTop;
  if (h <= 0) return '';
  const r = Math.min(4, w / 2, h);
  return `M${x},${yBase}V${yTop + r}Q${x},${yTop} ${x + r},${yTop}H${x + w - r}Q${x + w},${yTop} ${x + w},${yTop + r}V${yBase}Z`;
}

/** Columns, one per series per month, grouped side by side with a 2px gap. */
export function ColumnChart({ data, series, height = 280, yFormat = compactInr, valueFormat = fullInr, caption, maxBar = 24 }) {
  const [ref, width] = useWidth();
  const [hover, setHover] = useState(null);
  const frame = useFrame(data, series, height, yFormat, width);
  const { pad, plotW, plotH, y } = frame;
  const n = Math.max(1, data.length);
  const band = plotW / n;
  const gap = 2;
  const barW = Math.max(3, Math.min(maxBar, (band * 0.62 - gap * (series.length - 1)) / series.length));
  const groupW = barW * series.length + gap * (series.length - 1);
  const xAt = (i) => pad.left + band * i + band / 2;
  const base = pad.top + plotH;

  return (
    <div className="chart" ref={ref} style={{ height }}>
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label={caption} onMouseLeave={() => setHover(null)}>
          {hover != null && <rect x={pad.left + band * hover} y={pad.top} width={band} height={plotH} fill="#f4f6f6" />}
          <Axes frame={frame} width={width} labels={data.map((d) => d.label)} xAt={xAt} yFormat={yFormat} />
          {data.map((d, i) => (
            <g key={d.key ?? i}>
              {series.map((s, k) => (
                <path key={s.key} d={columnPath(xAt(i) - groupW / 2 + k * (barW + gap), barW, y(d[s.key] || 0), base)} fill={s.color} />
              ))}
              <rect x={pad.left + band * i} y={pad.top} width={band} height={plotH} fill="transparent" onMouseEnter={() => setHover(i)} />
            </g>
          ))}
        </svg>
      )}
      {hover != null && (
        <Tooltip
          x={xAt(hover)}
          y={Math.min(...series.map((s) => y(data[hover][s.key] || 0)))}
          width={width}
          title={data[hover].title ?? data[hover].label}
          rows={series.map((s) => ({ label: s.label, color: s.color, value: valueFormat(data[hover][s.key] || 0) }))}
        />
      )}
      <DataTable caption={caption} data={data} series={series} format={valueFormat} />
    </div>
  );
}

/** Legend keys: a ring in the series color beside the name (text stays in text ink). */
export function Legend({ items }) {
  return (
    <span className="chart-legend">
      {items.map((it) => (
        <span key={it.label}>
          <i style={{ borderColor: it.color }} />
          {it.label}
          {it.value != null && <b>{it.value}</b>}
        </span>
      ))}
    </span>
  );
}
