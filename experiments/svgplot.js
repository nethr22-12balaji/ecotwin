// Minimal SVG figure writer for the paper (light background, print-friendly).

const C = ['#257de0', '#f47230', '#00b894', '#f2a600'];
const INK = '#191919';
const INK2 = '#666666';
const GRID = '#e7e7e7';
const AXIS = '#c2c2c2';
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

function nice(min, max, count = 5) {
  if (!(max > min)) max = min + 1;
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => (max - min) / s <= count);
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Number(v.toFixed(8)));
  return { lo, hi, ticks };
}

function frame({ W, H, title, xLabel, yLabel }) {
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="Arial, Helvetica, sans-serif">`,
    `<rect width="${W}" height="${H}" fill="#ffffff"/>`];
  if (title) out.push(`<text x="16" y="22" font-size="15" font-weight="700" fill="${INK}">${esc(title)}</text>`);
  if (xLabel) out.push(`<text x="${W / 2}" y="${H - 6}" font-size="12" text-anchor="middle" fill="${INK2}">${esc(xLabel)}</text>`);
  if (yLabel) out.push(`<text transform="translate(14 ${H / 2}) rotate(-90)" font-size="12" text-anchor="middle" fill="${INK2}">${esc(yLabel)}</text>`);
  return out;
}

function legend(out, series, x, y) {
  let cx = x;
  series.forEach((s, i) => {
    const col = s.color ?? C[i];
    out.push(s.bar || (s.marker && s.points.length === 1)
      ? `<rect x="${cx}" y="${y - 9}" width="10" height="10" rx="2" fill="${col}"/>`
      : `<line x1="${cx}" x2="${cx + 16}" y1="${y - 4}" y2="${y - 4}" stroke="${col}" stroke-width="2"${s.dash ? ' stroke-dasharray="5 4"' : ''}/>`);
    out.push(`<text x="${cx + 21}" y="${y}" font-size="12" fill="${INK2}">${esc(s.name)}</text>`);
    cx += 30 + s.name.length * 6.6;
  });
}

// series: [{ name, points: [[x, y]], dash?, color? }]
export function linePlot({ title, xLabel, yLabel, series, W = 760, H = 340, xFmt = (v) => v, yRefs = [] }) {
  const out = frame({ W, H, title, xLabel, yLabel });
  const m = { l: 56, r: 20, t: 54, b: 44 };
  const pts = series.flatMap((s) => s.points).filter((p) => p[1] != null);
  const xs = nice(Math.min(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[0])), 6);
  const padX = series.some((s) => s.marker) ? (Math.max(...pts.map((p) => p[0])) - Math.min(...pts.map((p) => p[0]))) * 0.06 : 0;
  const x0 = Math.min(...pts.map((p) => p[0])) - padX;
  const x1 = Math.max(...pts.map((p) => p[0])) + padX;
  const ys = nice(Math.min(...pts.map((p) => p[1]), ...yRefs.map((r) => r.y)), Math.max(...pts.map((p) => p[1]), ...yRefs.map((r) => r.y)), 5);
  const X = (x) => m.l + ((x - x0) / (x1 - x0 || 1)) * (W - m.l - m.r);
  const Y = (y) => m.t + (1 - (y - ys.lo) / (ys.hi - ys.lo)) * (H - m.t - m.b);
  for (const t of ys.ticks) {
    out.push(`<line x1="${m.l}" x2="${W - m.r}" y1="${Y(t)}" y2="${Y(t)}" stroke="${t === ys.lo ? AXIS : GRID}"/>`);
    out.push(`<text x="${m.l - 6}" y="${Y(t) + 4}" font-size="11" text-anchor="end" fill="${INK2}">${t}</text>`);
  }
  for (const t of xs.ticks.filter((t) => t >= x0 && t <= x1)) {
    out.push(`<text x="${X(t)}" y="${H - m.b + 16}" font-size="11" text-anchor="middle" fill="${INK2}">${esc(xFmt(t))}</text>`);
  }
  for (const r of yRefs) {
    out.push(`<line x1="${m.l}" x2="${W - m.r}" y1="${Y(r.y)}" y2="${Y(r.y)}" stroke="${INK2}" stroke-dasharray="5 4"/>`);
    out.push(`<text x="${W - m.r - 4}" y="${Y(r.y) - 4}" font-size="11" text-anchor="end" fill="${INK2}">${esc(r.label)}</text>`);
  }
  series.forEach((s, i) => {
    let d = '';
    let pen = false;
    for (const [x, y] of s.points) {
      if (y == null) { pen = false; continue; }
      d += `${pen ? 'L' : 'M'}${X(x).toFixed(1)},${Y(y).toFixed(1)}`;
      pen = true;
    }
    if (s.points.length > 1) out.push(`<path d="${d}" fill="none" stroke="${s.color ?? C[i]}" stroke-width="2" stroke-linejoin="round"${s.dash ? ' stroke-dasharray="5 4"' : ''}/>`);
    if (s.marker) s.points.forEach(([x, y], j) => {
      out.push(`<circle cx="${X(x)}" cy="${Y(y)}" r="5" fill="${s.color ?? C[i]}" stroke="#ffffff" stroke-width="2"/>`);
      if (s.labels?.[j]) out.push(`<text x="${X(x) + 8}" y="${Y(y) - 8}" font-size="11" fill="${INK2}">${esc(s.labels[j])}</text>`);
    });
  });
  if (series.length > 1) legend(out, series, m.l, 42);
  out.push('</svg>');
  return out.join('\n');
}

// groups: category labels; series: [{ name, values: [...], err?: [...] }]
export function barPlot({ title, yLabel, groups, series, W = 760, H = 340, fmt = (v) => v.toFixed(1) }) {
  const out = frame({ W, H, title, yLabel });
  const m = { l: 56, r: 20, t: 54, b: 40 };
  const max = Math.max(...series.flatMap((s) => s.values.map((v, i) => v + (s.err?.[i] ?? 0))), 0.001);
  const ys = nice(0, max, 5);
  const Y = (y) => m.t + (1 - y / ys.hi) * (H - m.t - m.b);
  for (const t of ys.ticks) {
    out.push(`<line x1="${m.l}" x2="${W - m.r}" y1="${Y(t)}" y2="${Y(t)}" stroke="${t === 0 ? AXIS : GRID}"/>`);
    out.push(`<text x="${m.l - 6}" y="${Y(t) + 4}" font-size="11" text-anchor="end" fill="${INK2}">${t}</text>`);
  }
  const band = (W - m.l - m.r) / groups.length;
  const bw = Math.min(46, (band * 0.7) / series.length);
  groups.forEach((g, gi) => {
    const cx = m.l + band * gi + band / 2;
    series.forEach((s, si) => {
      const x = cx - (series.length * (bw + 2)) / 2 + si * (bw + 2);
      const v = s.values[gi];
      const y = Y(v);
      const h = Y(0) - y;
      const r = Math.min(4, h, bw / 2);
      out.push(`<path d="M${x},${Y(0)}V${y + r}Q${x},${y} ${x + r},${y}H${x + bw - r}Q${x + bw},${y} ${x + bw},${y + r}V${Y(0)}Z" fill="${s.color ?? C[si]}"/>`);
      const e = s.err?.[gi];
      if (e) {
        out.push(`<line x1="${x + bw / 2}" x2="${x + bw / 2}" y1="${Y(v + e)}" y2="${Y(Math.max(0, v - e))}" stroke="${INK}" stroke-width="1"/>`);
        out.push(`<line x1="${x + bw / 2 - 4}" x2="${x + bw / 2 + 4}" y1="${Y(v + e)}" y2="${Y(v + e)}" stroke="${INK}"/>`);
      }
      out.push(`<text x="${x + bw / 2}" y="${Y(v + (e ?? 0)) - 5}" font-size="11" text-anchor="middle" fill="${INK}">${esc(fmt(v))}</text>`);
    });
    out.push(`<text x="${cx}" y="${H - m.b + 18}" font-size="12" text-anchor="middle" fill="${INK2}">${esc(g)}</text>`);
  });
  if (series.length > 1) legend(out, series.map((s) => ({ ...s, bar: true })), m.l, 42);
  out.push('</svg>');
  return out.join('\n');
}
