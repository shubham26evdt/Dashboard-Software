// The picture at the top of My Companies, drawn the way the dashboard draws its money: TallyPrime (bundles of
// notes) and the dashboard (a small chart) as solid objects on the water, with a strap between them. The strap is
// whole while they are linked and cut while they are not, and the side that does not answer is only an outline.

const U = 27; // pixels per unit
const shade = (hex, k) => `rgb(${[1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * k)).join(',')})`;
const at = (x, y, z) => `${(66 + (x - y) * U * 0.866).toFixed(1)},${(76 + (x + y) * U * 0.5 - z * U).toFixed(1)}`;
const poly = (points, attrs) => `<polygon points="${points.map((p) => at(...p)).join(' ')}" ${attrs}/>`;

function block([x, y, z], [w, d, h], fill) {
  return (
    poly([[x, y + d, z], [x + w, y + d, z], [x + w, y + d, z + h], [x, y + d, z + h]], `fill="${shade(fill, 0.82)}"`) +
    poly([[x + w, y, z], [x + w, y + d, z], [x + w, y + d, z + h], [x + w, y, z + h]], `fill="${shade(fill, 0.64)}"`) +
    poly([[x, y, z + h], [x + w, y, z + h], [x + w, y + d, z + h], [x, y + d, z + h]], `fill="${fill}"`)
  );
}

const flat = (x, y, z, w, d, attrs) => poly([[x, y, z], [x + w, y, z], [x + w, y + d, z], [x, y + d, z]], attrs);
const shadow = (x) => flat(x + 1, -0.1, -1.1, 3.4, 3, 'fill="#06222a" opacity="0.38"');
const outline = (x) => flat(x, -0.3, 0, 2.6, 2.6, 'fill="rgba(255,255,255,0.06)" stroke="rgba(255,255,255,0.65)" stroke-dasharray="5 5"');
const pallet = (x) => block([x, -0.3, -0.5], [2.6, 2.6, 0.5], '#0a3641');

function bundle(y, z) {
  const top = z + 0.52;
  return (
    block([0, y, z], [2, 0.96, 0.52], '#e6f1ef') +
    flat(0.78, y, top, 0.44, 0.96, 'fill="#ff6f4d"') +
    poly([[0.78, y + 0.96, z], [1.22, y + 0.96, z], [1.22, y + 0.96, top], [0.78, y + 0.96, top]], `fill="${shade('#ff6f4d', 0.84)}"`)
  );
}

const tally = () => pallet(-0.3) + [0, 1, 2].map((k) => bundle(0, k * 0.52) + bundle(1.04, k * 0.52)).join('');
const dashboard = () => pallet(5.5) + block([5.75, -0.05, 0], [2.1, 2.1, 0.16], '#e6f1ef') + [['#74c6d6', 1.7], ['#f9bf49', 1.05], ['#ff6f4d', 0.6]].map(([fill, h], i) => block([5.95 + i * 0.62, 0.55, 0.16], [0.46, 0.9, h], fill)).join('');

/** `tallyUp` and `dashboardUp`: does that side answer; `linked`: is everything working. */
export function linkScene({ tallyUp, dashboardUp, linked }) {
  const strap = (x, w) => block([x, 0.55, -0.32], [w, 0.9, 0.14], '#ff6f4d');
  const label = (x, y, text) => `<text x="${x}" y="${y}" text-anchor="middle">${text}</text>`;
  return `<svg class="scene" viewBox="0 0 300 236" aria-hidden="true">
    ${shadow(-0.6)}${shadow(5.2)}
    ${tallyUp ? tally() : outline(-0.3)}
    ${linked ? strap(2.3, 3.2) : strap(2.3, 0.9) + strap(4.6, 0.9)}
    ${dashboardUp ? dashboard() : outline(5.5)}
    ${label(62, 186, 'TallyPrime')}${label(206, 104, 'Dashboard')}
  </svg>`;
}

/** The contour water of the dashboard's first screen. */
export const water = `<svg class="water" viewBox="0 0 1440 480" preserveAspectRatio="none" aria-hidden="true">
  <path d="M0 130C220 40 420 220 700 120S1180 20 1440 110V480H0Z" fill="#0f4e5c"/>
  <path d="M0 270C260 190 470 330 760 230S1230 170 1440 235V480H0Z" fill="#125a6a"/>
  <path d="M0 390C240 340 520 440 820 360S1260 330 1440 365V480H0Z" fill="#186b7e"/>
  ${['M0 130C220 40 420 220 700 120S1180 20 1440 110', 'M0 200C240 110 440 270 730 170S1200 90 1440 170', 'M0 270C260 190 470 330 760 230S1230 170 1440 235', 'M0 390C240 340 520 440 820 360S1260 330 1440 365'].map((d) => `<path d="${d}" fill="none" stroke="#fff" stroke-opacity="0.17" vector-effect="non-scaling-stroke"/>`).join('')}
</svg>`;
