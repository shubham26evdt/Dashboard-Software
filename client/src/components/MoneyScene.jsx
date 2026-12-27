import { formatINR } from '../lib.js';

// Money drawn as strapped bundles on a pallet, in isometric 3D. Every bundle is the same amount,
// so the height of a stack is the amount itself.

const U = 19; // pixels per unit
const W = 2; // a bundle: length, depth, height, and the gap round it
const D = 0.96;
const H = 0.52;
const GAP = 0.08;
const NX = 2; // bundles per layer
const NY = 4;
const LENGTH = NX * W + (NX - 1) * GAP;
const DEPTH = NY * D + (NY - 1) * GAP;
const FLOOR = 268;
const MID = 150;

const TONES = { fresh: '#e6f1ef', soon: '#74c6d6', late: '#f9bf49', old: '#ff6f4d' };

const shade = (hex, k) => `rgb(${[1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * k)).join(',')})`;
const at = (x, y, z) => `${(MID + (x - y) * U * 0.866).toFixed(1)},${(FLOOR + (x + y - LENGTH - DEPTH) * U * 0.5 - z * U).toFixed(1)}`;
const quad = (...pts) => pts.map((p) => at(...p)).join(' ');

function Block({ x, y, z, w, d, h, fill }) {
  return (
    <>
      <polygon points={quad([x, y + d, z], [x + w, y + d, z], [x + w, y + d, z + h], [x, y + d, z + h])} fill={shade(fill, 0.82)} />
      <polygon points={quad([x + w, y, z], [x + w, y + d, z], [x + w, y + d, z + h], [x + w, y, z + h])} fill={shade(fill, 0.64)} />
      <polygon points={quad([x, y, z + h], [x + w, y, z + h], [x + w, y + d, z + h], [x, y + d, z + h])} fill={fill} />
    </>
  );
}

function Bundle({ x, y, z, tone }) {
  const fill = TONES[tone];
  const strap = tone === 'fresh' ? '#ff6f4d' : '#ffffff';
  const top = z + H;
  return (
    <>
      <Block x={x} y={y} z={z} w={W} d={D} h={H} fill={fill} />
      {/* the edges of the notes, on the end that faces us */}
      <polyline points={quad([x + W, y, z + H / 2], [x + W, y + D, z + H / 2])} stroke={shade(fill, 0.48)} strokeWidth="1" fill="none" />
      <polygon points={quad([x + 0.78, y, top], [x + 1.22, y, top], [x + 1.22, y + D, top], [x + 0.78, y + D, top])} fill={strap} />
      <polygon points={quad([x + 0.78, y + D, z], [x + 1.22, y + D, z], [x + 1.22, y + D, top], [x + 0.78, y + D, top])} fill={shade(strap, 0.84)} />
    </>
  );
}

/** A round amount per bundle (1, 2 or 5 of something) that keeps the tallest stack under 90 bundles. */
export function bundleSize(max) {
  if (!(max > 0)) return 1;
  const raw = max / 90;
  const exp = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((n) => n * exp).find((n) => n >= raw * 0.999);
}

/** One stack. `parts` run from the bottom up: [{ tone, amount }]. */
export function Stack({ parts, unit }) {
  // cumulative rounding, so the bundles always add up to the rounded total; any real amount gets at least one
  const tones = [];
  let sum = 0;
  for (const p of parts) {
    if (!(p.amount > 0)) continue;
    sum += p.amount;
    const upTo = Math.max(tones.length + 1, Math.round(sum / unit));
    while (tones.length < upTo) tones.push(p.tone);
  }
  const perLayer = NX * NY;
  const layers = Math.ceil(tones.length / perLayer);
  const pad = 0.42;
  const slab = { x: -pad, y: -pad, w: LENGTH + pad * 2, d: DEPTH + pad * 2 };
  return (
    <svg className="stack" viewBox="0 0 300 320" aria-hidden="true">
      <polygon
        points={quad([slab.x + 1, slab.y + 0.2, -1.1], [slab.x + slab.w + 1.3, slab.y + 0.2, -1.1], [slab.x + slab.w + 1.3, slab.y + slab.d + 0.5, -1.1], [slab.x + 1, slab.y + slab.d + 0.5, -1.1])}
        fill="#06222a"
        opacity="0.38"
      />
      {tones.length === 0 ? (
        <polygon
          points={quad([slab.x, slab.y, 0], [slab.x + slab.w, slab.y, 0], [slab.x + slab.w, slab.y + slab.d, 0], [slab.x, slab.y + slab.d, 0])}
          fill="rgba(255,255,255,0.06)"
          stroke="rgba(255,255,255,0.6)"
          strokeDasharray="5 5"
        />
      ) : (
        <Block {...slab} z={-0.5} h={0.5} fill="#0a3641" />
      )}
      {Array.from({ length: layers }, (_, k) => (
        <g key={k} className="stack-layer" style={{ animationDelay: `${k * 45}ms` }}>
          {tones.slice(k * perLayer, (k + 1) * perLayer).map((tone, n) => {
            const i = n % NX;
            const j = Math.floor(n / NX);
            const covered = (k + 1) * perLayer + n < tones.length;
            if (covered && i < NX - 1 && j < NY - 1) return null; // nothing of it can be seen
            return <Bundle key={n} x={i * (W + GAP)} y={j * (D + GAP)} z={k * (H + 0.05)} tone={tone} />;
          })}
        </g>
      ))}
    </svg>
  );
}

export const SCENE_KEY = [
  ['fresh', 'In hand or not due yet'],
  ['soon', 'Due this month'],
  ['late', 'Late'],
  ['old', 'More than 45 days late'],
].map(([tone, label]) => ({ tone, label, color: TONES[tone] }));

export const unitText = (unit) => formatINR(unit).replace(/\.00(?= )/, '');
