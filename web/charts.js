// Small dependency-free SVG charts: line (crosshair + tooltip), stacked bars, horizontal bars.
// Colours are CSS custom properties, so light/dark switch with the page.

const NS = 'http://www.w3.org/2000/svg';
const tooltip = () => document.getElementById('tooltip');

function el(tag, attrs = {}, parent) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  parent?.appendChild(e);
  return e;
}

function html(tag, attrs = {}, parent, text) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text != null) e.textContent = text;
  parent?.appendChild(e);
  return e;
}

export function niceTicks(min, max, count = 5) {
  if (!(max > min)) { max = min + 1; }
  const span = max - min;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count) ?? 10 * mag;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Number(v.toFixed(10)));
  return { lo, hi, ticks, step };
}

export const fmtTime = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

function timeTicks(x0, x1, target = 6) {
  const steps = [5, 10, 15, 30, 60, 120, 180, 360, 720].map((m) => m * 60_000);
  const step = steps.find((s) => (x1 - x0) / s <= target) ?? steps.at(-1);
  const off = new Date(x0).getTimezoneOffset() * 60_000;
  const ticks = [];
  for (let t = Math.ceil((x0 - off) / step) * step + off; t <= x1; t += step) ticks.push(t);
  return ticks;
}

function showTip(evt, head, rows) {
  const tip = tooltip();
  tip.replaceChildren();
  html('div', { class: 'tt-head' }, tip, head);
  for (const r of rows) {
    const row = html('div', { class: 'tt-row' }, tip);
    const label = html('span', {}, row);
    if (r.color) html('i', { class: 'tt-sw', style: `background:${r.color}` }, label);
    label.append(document.createTextNode(r.name));
    html('strong', {}, row, r.value);
  }
  tip.hidden = false;
  const pad = 14;
  const w = tip.offsetWidth;
  const h = tip.offsetHeight;
  let x = evt.clientX + pad;
  let y = evt.clientY + pad;
  if (x + w > innerWidth - 8) x = evt.clientX - w - pad;
  if (y + h > innerHeight - 8) y = evt.clientY - h - pad;
  tip.style.left = `${Math.max(8, x)}px`;
  tip.style.top = `${Math.max(8, y)}px`;
}
const hideTip = () => { tooltip().hidden = true; };

function legend(parent, series, kind = 'line') {
  if (series.length < 2) return;
  const ul = html('ul', { class: 'legend' }, parent);
  for (const s of series) {
    const li = html('li', {}, ul);
    html('i', { class: `sw ${kind === 'box' ? 'box' : ''} ${s.dash ? 'dash' : ''}`, style: kind === 'box' ? `background:${s.color}` : `border-color:${s.color}` }, li);
    li.append(document.createTextNode(s.name));
  }
}

function tableToggle(parent, buildTable) {
  const tools = html('div', { class: 'chart-tools' }, parent);
  const btn = html('button', { class: 'linklike', type: 'button', 'aria-expanded': 'false' }, tools, 'Show table');
  let wrap = null;
  btn.addEventListener('click', () => {
    const open = btn.getAttribute('aria-expanded') === 'true';
    btn.setAttribute('aria-expanded', String(!open));
    btn.textContent = open ? 'Show table' : 'Hide table';
    if (open) { wrap?.remove(); wrap = null; return; }
    wrap = html('div', { class: 'table-wrap' }, parent);
    wrap.appendChild(buildTable());
  });
  return () => { if (wrap) { wrap.replaceChildren(buildTable()); } };
}

function buildTable(headers, rows) {
  const t = document.createElement('table');
  const tr = html('tr', {}, html('thead', {}, t));
  for (const h of headers) html('th', { scope: 'col' }, tr, h);
  const tb = html('tbody', {}, t);
  for (const r of rows) {
    const row = html('tr', {}, tb);
    for (const c of r) html('td', {}, row, c);
  }
  return t;
}

// series: [{ name, color, dash?, step?, points: [[x, y|null], ...] }]
export function lineChart(container, base = {}) {
  let opts = base;
  container.replaceChildren();
  const legendHost = html('div', {}, container);
  const svgHost = html('div', {}, container);
  let lastSeries = [];
  const refreshTable = base.table === false ? () => {} : tableToggle(container, () => {
    const xs = [...new Set(lastSeries.flatMap((s) => s.points.map((p) => p[0])))].sort((a, b) => b - a);
    const thin = xs.filter((_, i) => i % Math.max(1, Math.ceil(xs.length / 60)) === 0);
    const maps = lastSeries.map((s) => new Map(s.points));
    return buildTable(['Time', ...lastSeries.map((s) => s.name)], thin.map((x) => [
      fmtTime(x), ...maps.map((m) => (m.get(x) == null ? '–' : opts.yFmt(m.get(x)))),
    ]));
  });

  function render(next = {}) {
    opts = { height: 220, yFmt: (v) => v.toFixed(1), refs: [], ...base, ...next };
    const series = opts.series ?? [];
    lastSeries = series;
    legendHost.replaceChildren();
    legend(legendHost, series);
    svgHost.replaceChildren();
    const W = Math.max(280, svgHost.clientWidth || container.clientWidth || 600);
    const H = opts.height;
    const m = { l: 40, r: opts.rightPad ?? (series.length > 1 ? 74 : 16), t: 10, b: 22 };
    const all = series.flatMap((s) => s.points).filter((p) => p[1] != null);
    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': opts.label ?? 'chart' }, svgHost);
    if (!all.length) {
      el('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle', fill: 'var(--ink-2)', 'font-size': 12 }, svg).textContent = 'Waiting for data…';
      return;
    }
    const x0 = opts.xMin ?? Math.min(...all.map((p) => p[0]));
    const x1 = opts.xMax ?? Math.max(...all.map((p) => p[0]));
    let yMin = Math.min(...all.map((p) => p[1]), ...opts.refs.map((r) => r.y));
    let yMax = Math.max(...all.map((p) => p[1]), ...opts.refs.map((r) => r.y));
    if (opts.yMin != null) yMin = Math.min(yMin, opts.yMin);
    if (opts.yMax != null) yMax = Math.max(yMax, opts.yMax);
    const pad = (yMax - yMin) * 0.08 || 0.5;
    const { lo, hi, ticks } = niceTicks(opts.yFixed ? yMin : yMin - pad, opts.yFixed ? yMax : yMax + pad, opts.yTicks ?? 4);
    const X = (x) => m.l + ((x - x0) / Math.max(1, x1 - x0)) * (W - m.l - m.r);
    const Y = (y) => m.t + (1 - (y - lo) / (hi - lo)) * (H - m.t - m.b);

    for (const t of ticks) {
      el('line', { x1: m.l, x2: W - m.r, y1: Y(t), y2: Y(t), stroke: t === lo ? 'var(--axis)' : 'var(--grid)', 'stroke-width': 1 }, svg);
      el('text', { x: m.l - 6, y: Y(t) + 4, 'text-anchor': 'end', fill: 'var(--ink-2)', 'font-size': 11 }, svg).textContent = opts.yTickFmt ? opts.yTickFmt(t) : t;
    }
    for (const t of timeTicks(x0, x1)) {
      el('text', { x: X(t), y: H - 6, 'text-anchor': 'middle', fill: 'var(--ink-2)', 'font-size': 11 }, svg).textContent = fmtTime(t);
    }
    if (opts.nowX != null && opts.nowX >= x0 && opts.nowX <= x1) {
      el('line', { x1: X(opts.nowX), x2: X(opts.nowX), y1: m.t, y2: H - m.b, stroke: 'var(--axis)', 'stroke-dasharray': '2 3' }, svg);
      el('text', { x: X(opts.nowX) + 4, y: m.t + 10, fill: 'var(--ink-2)', 'font-size': 11 }, svg).textContent = 'now';
    }
    for (const r of opts.refs) {
      el('line', { x1: m.l, x2: W - m.r, y1: Y(r.y), y2: Y(r.y), stroke: 'var(--ink-2)', 'stroke-dasharray': '5 4', 'stroke-width': 1 }, svg);
      el('text', { x: W - m.r - 4, y: Y(r.y) - 4, 'text-anchor': 'end', fill: 'var(--ink-2)', 'font-size': 11, 'paint-order': 'stroke', stroke: 'var(--surface)', 'stroke-width': 3 }, svg).textContent = r.label;
    }

    const ends = [];
    for (const s of series) {
      let d = '';
      let pen = false;
      let prevY = null;
      for (const [x, y] of s.points) {
        if (y == null) { pen = false; continue; }
        if (!pen) { d += `M${X(x).toFixed(1)},${Y(y).toFixed(1)}`; pen = true; }
        else if (s.step) d += `H${X(x).toFixed(1)}V${Y(y).toFixed(1)}`;
        else d += `L${X(x).toFixed(1)},${Y(y).toFixed(1)}`;
        prevY = y;
      }
      if (s.area) {
        const pts = s.points.filter((p) => p[1] != null);
        if (pts.length) {
          const a = `${d}V${Y(lo)}H${X(pts[0][0])}Z`;
          el('path', { d: a, fill: s.color, 'fill-opacity': 0.12, stroke: 'none' }, svg);
        }
      }
      el('path', { d, fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', ...(s.dash ? { 'stroke-dasharray': '5 4' } : {}) }, svg);
      const last = [...s.points].reverse().find((p) => p[1] != null);
      if (last && series.length > 1 && !s.noLabel) ends.push({ s, x: X(last[0]), y: Y(last[1]) });
      void prevY;
    }
    // Direct labels at line ends, nudged apart.
    ends.sort((a, b) => a.y - b.y);
    for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 13) ends[i].y = ends[i - 1].y + 13;
    for (const e of ends) {
      el('line', { x1: W - m.r + 4, x2: W - m.r + 12, y1: e.y, y2: e.y, stroke: e.s.color, 'stroke-width': 2, ...(e.s.dash ? { 'stroke-dasharray': '3 2' } : {}) }, svg);
      el('text', { x: W - m.r + 15, y: e.y + 4, fill: 'var(--ink-2)', 'font-size': 11 }, svg).textContent = e.s.short ?? e.s.name;
    }

    // Crosshair layer.
    const hair = el('line', { y1: m.t, y2: H - m.b, stroke: 'var(--ink-2)', 'stroke-width': 1, visibility: 'hidden' }, svg);
    const dots = series.map((s) => el('circle', { r: 4, fill: s.color, stroke: 'var(--surface)', 'stroke-width': 2, visibility: 'hidden' }, svg));
    const hit = el('rect', { x: m.l, y: 0, width: W - m.l - m.r, height: H, fill: 'transparent', tabindex: 0 }, svg);
    const nearest = (pts, x) => {
      let best = null;
      for (const p of pts) if (p[1] != null && (!best || Math.abs(p[0] - x) < Math.abs(best[0] - x))) best = p;
      return best;
    };
    const move = (evt) => {
      const r = svg.getBoundingClientRect();
      const px = ((evt.clientX - r.left) / r.width) * W;
      const x = x0 + ((px - m.l) / (W - m.l - m.r)) * (x1 - x0);
      const tol = (x1 - x0) / 40;
      const rows = [];
      let snapX = null;
      series.forEach((s, i) => {
        const p = nearest(s.points, x);
        if (!p || Math.abs(p[0] - x) > tol) { dots[i].setAttribute('visibility', 'hidden'); return; }
        snapX ??= p[0];
        dots[i].setAttribute('cx', X(p[0])); dots[i].setAttribute('cy', Y(p[1])); dots[i].setAttribute('visibility', 'visible');
        rows.push({ name: s.name, value: opts.yFmt(p[1]), color: s.color });
      });
      if (snapX == null) { hair.setAttribute('visibility', 'hidden'); hideTip(); return; }
      hair.setAttribute('x1', X(snapX)); hair.setAttribute('x2', X(snapX)); hair.setAttribute('visibility', 'visible');
      showTip(evt, fmtTime(snapX), rows);
    };
    hit.addEventListener('pointermove', move);
    hit.addEventListener('pointerleave', () => { hair.setAttribute('visibility', 'hidden'); dots.forEach((d) => d.setAttribute('visibility', 'hidden')); hideTip(); });
    refreshTable();
  }

  return { render };
}

function roundedTop(x, y, w, h, r) {
  r = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

// categories: ['A', 'B']; stacks: [{ name, color, values: [..per category] }]
export function stackedBars(container, { categories, stacks, yFmt = (v) => v.toFixed(2), unit = '', height = 220, label = 'bar chart' }) {
  container.replaceChildren();
  legend(container, stacks, 'box');
  const host = html('div', {}, container);
  const W = Math.max(260, host.clientWidth || container.clientWidth || 360);
  const H = height;
  const m = { l: 44, r: 8, t: 18, b: 34 };
  const totals = categories.map((_, i) => stacks.reduce((a, s) => a + s.values[i], 0));
  const { hi, ticks } = niceTicks(0, Math.max(...totals, 0.001), 4);
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': label }, host);
  const Y = (v) => m.t + (1 - v / hi) * (H - m.t - m.b);
  for (const t of ticks) {
    el('line', { x1: m.l, x2: W - m.r, y1: Y(t), y2: Y(t), stroke: t === 0 ? 'var(--axis)' : 'var(--grid)' }, svg);
    el('text', { x: m.l - 6, y: Y(t) + 4, 'text-anchor': 'end', fill: 'var(--ink-2)', 'font-size': 11 }, svg).textContent = t;
  }
  const band = (W - m.l - m.r) / categories.length;
  const bw = Math.min(56, band * 0.55);
  categories.forEach((c, i) => {
    const cx = m.l + band * i + band / 2;
    let acc = 0;
    const visible = stacks.map((s, k) => ({ s, k, v: s.values[i] })).filter((o) => o.v > 0);
    visible.forEach(({ s, v }, j) => {
      const top = Y(acc + v);
      const h = Y(acc) - top - (j > 0 ? 2 : 0);
      const isTop = j === visible.length - 1;
      const shape = isTop
        ? el('path', { d: roundedTop(cx - bw / 2, top, bw, Math.max(0, h), 4), fill: s.color }, svg)
        : el('rect', { x: cx - bw / 2, y: top, width: bw, height: Math.max(0, h), fill: s.color }, svg);
      shape.setAttribute('tabindex', 0);
      const tipRows = () => [{ name: s.name, value: `${yFmt(v)} ${unit}`, color: s.color }, { name: 'Total', value: `${yFmt(totals[i])} ${unit}` }];
      shape.addEventListener('pointermove', (e) => showTip(e, c, tipRows()));
      shape.addEventListener('pointerleave', hideTip);
      acc += v;
    });
    el('text', { x: cx, y: Y(totals[i]) - 5, 'text-anchor': 'middle', fill: 'var(--ink)', 'font-size': 11, 'font-weight': 600 }, svg).textContent = yFmt(totals[i]);
    el('text', { x: cx, y: H - 14, 'text-anchor': 'middle', fill: 'var(--ink-2)', 'font-size': 11 }, svg).textContent = c;
  });
}

// items: [{ label, value }]
export function hBars(container, { items, fmt = (v) => v.toFixed(2), unit = '', color = 'var(--series-1)', label = 'bar chart' }) {
  container.replaceChildren();
  const host = html('div', {}, container);
  const W = Math.max(260, host.clientWidth || container.clientWidth || 360);
  const row = 24;
  const m = { l: 92, r: 70, t: 4, b: 4 };
  const H = m.t + m.b + row * items.length;
  const max = Math.max(...items.map((i) => i.value), 0.001);
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': label }, host);
  items.forEach((it, i) => {
    const y = m.t + i * row;
    const w = Math.max(it.value > 0 ? 2 : 0, ((W - m.l - m.r) * it.value) / max);
    el('text', { x: m.l - 8, y: y + 16, 'text-anchor': 'end', fill: 'var(--ink-2)', 'font-size': 12 }, svg).textContent = it.label;
    const bar = el('path', { d: `M${m.l},${y + 5}H${m.l + w - Math.min(4, w)}Q${m.l + w},${y + 5} ${m.l + w},${y + 9}V${y + 15}Q${m.l + w},${y + 19} ${m.l + w - Math.min(4, w)},${y + 19}H${m.l}Z`, fill: color, tabindex: 0 }, svg);
    bar.addEventListener('pointermove', (e) => showTip(e, it.label, [{ name: 'Energy', value: `${fmt(it.value)} ${unit}`, color }]));
    bar.addEventListener('pointerleave', hideTip);
    el('text', { x: m.l + w + 6, y: y + 16, fill: 'var(--ink)', 'font-size': 12, 'font-variant-numeric': 'tabular-nums' }, svg).textContent = `${fmt(it.value)} ${unit}`;
  });
  el('line', { x1: m.l, x2: m.l, y1: 0, y2: H, stroke: 'var(--axis)' }, svg);
}
