// Isometric cut-away of the miniature house, drawn in SVG and mirrored from the twin state.
// Plan units: x = 0..12 left to right (living 0..7.5, kitchen 7.5..12), y = 0..8 back to front.

const NS = 'http://www.w3.org/2000/svg';
const K = 30;
const CX = K * 0.866;
const CY = K * 0.5;
const CZ = K;
const OX = 316;
const OY = 118;
const W = 760;
const H = 462;

const P = (x, y, z = 0) => [OX + (x - y) * CX, OY + (x + y) * CY - z * CZ];
const pts = (...ps) => ps.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');

const C = {
  slabTop: '#fbfaf7', slabSide: '#e6e0d6', slabFront: '#d9d2c6',
  wallTop: '#ffffff', wallInner: '#f4f0ea', wallInner2: '#ebe5dc', wallEnd: '#ddd6cb',
  floorKitchen: '#f3ede4', tileLine: '#e6dfd3',
  wood: '#e9dccb', woodSide: '#d9c8b2', woodFront: '#cbb79e',
  fabric: '#f1eee9', fabricSide: '#e0dbd3', fabricFront: '#d3cdc4',
  stone: '#fafaf9', stoneSide: '#e4e1dc', stoneFront: '#d6d2cc',
  metal: '#eef0f2', metalSide: '#d9dde2', metalFront: '#c9ced4',
  dark: '#3b3f46', plant: '#7fb069', plantDark: '#5e8f4b', pot: '#c9a27e',
  glow: '#ffc25a', lampOff: '#f3efe6', water: '#4b9fe8', waterTop: '#8cc3f2', glass: '#c9d9e8',
  accent: '#e8890c', critical: '#dc2626', good: '#16a34a', ink: '#1d2025', ink2: '#6b6e75',
};

function el(tag, attrs = {}, parent, text) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v);
  if (text != null) e.textContent = text;
  parent?.appendChild(e);
  return e;
}

// A solid box: top, front (+y) and right (+x) faces are the visible ones.
function box(parent, x, y, z, w, d, h, c, attrs = {}) {
  const g = el('g', attrs, parent);
  el('polygon', { points: pts(P(x, y + d, z), P(x + w, y + d, z), P(x + w, y + d, z + h), P(x, y + d, z + h)), fill: c[1] }, g);
  el('polygon', { points: pts(P(x + w, y, z), P(x + w, y + d, z), P(x + w, y + d, z + h), P(x + w, y, z + h)), fill: c[2] }, g);
  el('polygon', { points: pts(P(x, y, z + h), P(x + w, y, z + h), P(x + w, y + d, z + h), P(x, y + d, z + h)), fill: c[0] }, g);
  return g;
}

const floorPoly = (x0, y0, x1, y1, z = 0) => pts(P(x0, y0, z), P(x1, y0, z), P(x1, y1, z), P(x0, y1, z));

function tempTint(t) {
  if (t == null) return '#f4f1ec';
  const k = Math.max(0, Math.min(1, (t - 24) / 8));
  const cool = [226, 238, 250];
  const warm = [253, 222, 196];
  const mix = cool.map((c, i) => Math.round(c + (warm[i] - c) * k));
  return `rgb(${mix.join(',')})`;
}

export function createIsoHouse(host, { onSelect } = {}) {
  host.replaceChildren();
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Live isometric view of the house', class: 'iso' }, host);
  const defs = el('defs', {}, svg);
  const rg = el('radialGradient', { id: 'iso-glow' }, defs);
  el('stop', { offset: '0%', 'stop-color': C.glow, 'stop-opacity': 0.75 }, rg);
  el('stop', { offset: '60%', 'stop-color': C.glow, 'stop-opacity': 0.22 }, rg);
  el('stop', { offset: '100%', 'stop-color': C.glow, 'stop-opacity': 0 }, rg);
  const gasG = el('radialGradient', { id: 'iso-gas' }, defs);
  el('stop', { offset: '0%', 'stop-color': C.critical, 'stop-opacity': 0.45 }, gasG);
  el('stop', { offset: '100%', 'stop-color': C.critical, 'stop-opacity': 0 }, gasG);
  const shadow = el('filter', { id: 'iso-shadow', x: '-20%', y: '-20%', width: '140%', height: '160%' }, defs);
  el('feDropShadow', { dx: 0, dy: 3, stdDeviation: 4, 'flood-color': '#3a2c14', 'flood-opacity': 0.14 }, shadow);
  const sky = el('linearGradient', { id: 'iso-sky', x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
  const skyTop = el('stop', { offset: '0%', 'stop-color': '#bfe0fb' }, sky);
  const skyBot = el('stop', { offset: '100%', 'stop-color': '#e6f3fd' }, sky);

  // Ground shadow and base slab.
  el('ellipse', { cx: P(6, 4)[0] + 20, cy: P(6, 4)[1] + 40, rx: 330, ry: 120, fill: '#3a2c14', opacity: 0.06 }, svg);
  box(svg, -0.5, -0.5, -0.45, 13.0, 9.0, 0.45, [C.slabTop, C.slabFront, C.slabSide]);

  // Floors.
  const roomLiving = el('g', { class: 'iso-room', 'data-room': 'living' }, svg);
  const livingFloor = el('polygon', { points: floorPoly(0, 0, 7.5, 8), fill: tempTint(null) }, roomLiving);
  const roomKitchen = el('g', { class: 'iso-room', 'data-room': 'kitchen' }, svg);
  el('polygon', { points: floorPoly(7.5, 0, 12, 8), fill: C.floorKitchen }, roomKitchen);
  for (let i = 1; i < 9; i++) el('line', { x1: P(7.5 + i * 0.5, 0)[0], y1: P(7.5 + i * 0.5, 0)[1], x2: P(7.5 + i * 0.5, 8)[0], y2: P(7.5 + i * 0.5, 8)[1], stroke: C.tileLine, 'stroke-width': 0.8 }, roomKitchen);
  for (let i = 1; i < 16; i++) el('line', { x1: P(7.5, i * 0.5)[0], y1: P(7.5, i * 0.5)[1], x2: P(12, i * 0.5)[0], y2: P(12, i * 0.5)[1], stroke: C.tileLine, 'stroke-width': 0.8 }, roomKitchen);
  const gasCloud = el('ellipse', { cx: P(9.8, 3)[0], cy: P(9.8, 3)[1], rx: 150, ry: 80, fill: 'url(#iso-gas)', opacity: 0, class: 'iso-gas' }, svg);

  // Rug and light pools on the floor.
  el('polygon', { points: floorPoly(1.4, 2.4, 6.0, 5.2, 0.01), fill: '#efe6d8', stroke: '#e2d6c3', 'stroke-width': 1 }, svg);
  const glow1 = el('ellipse', { cx: P(2.4, 2.4)[0], cy: P(2.4, 2.4)[1], rx: 150, ry: 78, fill: 'url(#iso-glow)', opacity: 0, class: 'iso-fade' }, svg);
  const glow2 = el('ellipse', { cx: P(9.7, 5.1)[0], cy: P(9.7, 5.1)[1], rx: 110, ry: 58, fill: 'url(#iso-glow)', opacity: 0, class: 'iso-fade' }, svg);

  // Back walls (full height) with a window and a TV.
  box(svg, -0.3, -0.3, 0, 12.6, 0.3, 2.6, [C.wallTop, C.wallInner, C.wallEnd]);
  box(svg, -0.3, 0, 0, 0.3, 8.3, 2.6, [C.wallTop, C.wallEnd, C.wallInner2]);
  const win = el('polygon', { points: pts(P(0, 2.6, 0.9), P(0, 5.4, 0.9), P(0, 5.4, 2.1), P(0, 2.6, 2.1)), fill: 'url(#iso-sky)', stroke: '#c8c1b6', 'stroke-width': 2 }, svg);
  el('line', { x1: P(0, 4.0, 0.9)[0], y1: P(0, 4.0, 0.9)[1], x2: P(0, 4.0, 2.1)[0], y2: P(0, 4.0, 2.1)[1], stroke: '#c8c1b6', 'stroke-width': 2 }, svg);
  el('polygon', { points: pts(P(2.4, 0, 0.95), P(5.2, 0, 0.95), P(5.2, 0, 1.9), P(2.4, 0, 1.9)), fill: C.dark }, svg);
  box(svg, 2.2, 0.05, 0, 3.2, 0.5, 0.5, [C.wood, C.woodFront, C.woodSide]);

  // Floor lamp (light 1) in the back corner.
  el('line', { x1: P(0.9, 0.9)[0], y1: P(0.9, 0.9)[1], x2: P(0.9, 0.9, 1.9)[0], y2: P(0.9, 0.9, 1.9)[1], stroke: '#8b8f96', 'stroke-width': 2.5 }, svg);
  el('ellipse', { cx: P(0.9, 0.9)[0], cy: P(0.9, 0.9)[1], rx: 9, ry: 5, fill: '#8b8f96' }, svg);
  const lamp1 = el('path', { d: shade(P(0.9, 0.9, 2.25), 16, 12), fill: C.lampOff, stroke: '#d8d0c2', 'stroke-width': 1, class: 'iso-fade' }, svg);
  const lamp1Halo = el('circle', { cx: P(0.9, 0.9, 2.0)[0], cy: P(0.9, 0.9, 2.0)[1], r: 34, fill: 'url(#iso-glow)', opacity: 0, class: 'iso-fade' }, svg);

  // Plant.
  box(svg, 6.5, 0.6, 0, 0.6, 0.6, 0.5, [C.pot, '#b88f6b', '#a77f5d']);
  el('circle', { cx: P(6.8, 0.9, 1.0)[0], cy: P(6.8, 0.9, 1.0)[1], r: 16, fill: C.plant }, svg);
  el('circle', { cx: P(6.8, 0.9, 1.0)[0] - 7, cy: P(6.8, 0.9, 1.0)[1] - 8, r: 10, fill: C.plantDark, opacity: 0.6 }, svg);

  // Partition between living room and kitchen.
  box(svg, 7.4, 0, 0, 0.2, 4.4, 2.6, [C.wallTop, C.wallInner2, C.wallInner]);

  // Kitchen: counter with hob, fridge.
  box(svg, 7.8, 0.05, 0, 3.0, 1.0, 1.0, [C.stone, C.stoneFront, C.stoneSide]);
  el('polygon', { points: floorPoly(8.3, 0.25, 9.3, 0.85, 1.01), fill: C.dark }, svg);
  el('polygon', { points: floorPoly(9.6, 0.25, 10.4, 0.85, 1.01), fill: '#d7dbe0' }, svg);
  box(svg, 11.0, 0.1, 0, 0.95, 1.0, 2.3, [C.metal, C.metalFront, C.metalSide]);
  const gasSensor = el('circle', { cx: P(10.6, 0.05, 1.7)[0], cy: P(10.6, 0.05, 1.7)[1], r: 5, fill: C.good, class: 'iso-gas-dot' }, svg);

  // Coffee table, sofa.
  box(svg, 2.6, 3.4, 0, 2.0, 1.0, 0.45, [C.wood, C.woodFront, C.woodSide]);
  box(svg, 1.8, 5.4, 0, 3.6, 1.0, 0.55, [C.fabric, C.fabricFront, C.fabricSide]);
  box(svg, 1.8, 6.4, 0, 3.6, 0.45, 1.15, [C.fabric, C.fabricFront, C.fabricSide]);
  box(svg, 1.5, 5.4, 0, 0.35, 1.45, 0.85, [C.fabric, C.fabricFront, C.fabricSide]);

  // Pedestal fan.
  const fanBase = P(6.4, 6.9);
  const fanHead = P(6.4, 6.9, 1.75);
  el('ellipse', { cx: fanBase[0], cy: fanBase[1], rx: 12, ry: 6, fill: '#9aa0a8' }, svg);
  el('line', { x1: fanBase[0], y1: fanBase[1], x2: fanHead[0], y2: fanHead[1], stroke: '#9aa0a8', 'stroke-width': 3 }, svg);
  const fanG = el('g', { transform: `translate(${fanHead[0]} ${fanHead[1]})` }, svg);
  el('circle', { r: 22, fill: '#ffffff', stroke: '#b9bec5', 'stroke-width': 1.5 }, fanG);
  const blades = el('g', { class: 'iso-blades' }, fanG);
  for (const a of [0, 120, 240]) el('path', { d: 'M0 0 C 7 -6, 7 -17, 0 -19 C -7 -17, -7 -6, 0 0', transform: `rotate(${a})`, fill: '#9aa0a8' }, blades);
  el('circle', { r: 3.5, fill: '#ffffff', stroke: '#9aa0a8' }, fanG);

  // Dining table, stools, pendant (light 2).
  box(svg, 8.6, 4.4, 0, 2.2, 1.4, 0.8, [C.wood, C.woodFront, C.woodSide]);
  box(svg, 8.9, 6.1, 0, 0.6, 0.6, 0.5, [C.fabric, C.fabricFront, C.fabricSide]);
  box(svg, 9.9, 6.1, 0, 0.6, 0.6, 0.5, [C.fabric, C.fabricFront, C.fabricSide]);
  const pend = P(9.7, 5.1, 2.35);
  el('line', { x1: pend[0], y1: pend[1] - 40, x2: pend[0], y2: pend[1], stroke: '#8b8f96', 'stroke-width': 1.5 }, svg);
  const lamp2 = el('path', { d: shade(pend, 15, 10), fill: C.lampOff, stroke: '#d8d0c2', 'stroke-width': 1, class: 'iso-fade' }, svg);
  const lamp2Halo = el('circle', { cx: pend[0], cy: pend[1] + 8, r: 30, fill: 'url(#iso-glow)', opacity: 0, class: 'iso-fade' }, svg);

  // Low front walls (cut-away).
  box(svg, 7.4, 6.0, 0, 0.2, 2.0, 0.4, [C.wallTop, C.wallInner2, C.wallInner]);
  box(svg, -0.3, 8.0, 0, 12.6, 0.3, 0.4, [C.wallTop, C.wallEnd, C.wallInner2]);
  box(svg, 12.0, -0.3, 0, 0.3, 8.3, 0.4, [C.wallTop, C.wallEnd, C.wallInner2]);

  // Roof tank on a stand, pipe into the kitchen.
  const tc = [14.0, 0.4];
  const rx = 0.85 * 1.414 * CX;
  const ry = 0.85 * 1.414 * CY;
  const tz0 = 2.0;
  const tzH = 2.2;
  const pipe = el('polyline', { points: pts(P(tc[0], tc[1], tz0), P(tc[0], tc[1], 0.7), P(12.3, tc[1], 0.7)), fill: 'none', stroke: '#9fb3c8', 'stroke-width': 4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', class: 'iso-pipe' }, svg);
  for (const [dx, dy] of [[-0.6, -0.6], [0.6, -0.6], [-0.6, 0.6], [0.6, 0.6]]) {
    const a = P(tc[0] + dx, tc[1] + dy, 0);
    const b = P(tc[0] + dx, tc[1] + dy, tz0);
    el('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], stroke: '#b6aea2', 'stroke-width': 3 }, svg);
  }
  const roomTank = el('g', { class: 'iso-room', 'data-room': 'tank' }, svg);
  const bot = P(tc[0], tc[1], tz0);
  const topc = P(tc[0], tc[1], tz0 + tzH);
  el('ellipse', { cx: topc[0], cy: topc[1], rx, ry, fill: '#eef4fa', stroke: C.glass, 'stroke-width': 1.5 }, roomTank);
  el('path', { d: `M${bot[0] - rx} ${topc[1]} L${bot[0] - rx} ${bot[1]} A ${rx} ${ry} 0 0 0 ${bot[0] + rx} ${bot[1]} L${bot[0] + rx} ${topc[1]}`, fill: 'rgba(232,242,251,0.65)', stroke: C.glass, 'stroke-width': 1.5 }, roomTank);
  const waterBody = el('path', { d: '', fill: C.water, opacity: 0.8, class: 'iso-water' }, roomTank);
  const waterTop = el('ellipse', { cx: bot[0], cy: bot[1], rx: rx - 2, ry: ry - 1, fill: C.waterTop, class: 'iso-water' }, roomTank);
  el('path', { d: `M${topc[0] - rx} ${topc[1]} A ${rx} ${ry} 0 0 0 ${topc[0] + rx} ${topc[1]}`, fill: 'none', stroke: C.glass, 'stroke-width': 1.5 }, roomTank);
  el('rect', { x: topc[0] - rx, y: topc[1] - 6, width: 2 * rx, height: 0, fill: 'none' }, roomTank);
  const sensorPt = P(tc[0], tc[1], tz0 + tzH + 0.25);
  el('rect', { x: sensorPt[0] - 13, y: sensorPt[1] - 6, width: 26, height: 10, rx: 3, fill: '#5b8def' }, roomTank);

  // Room selection outlines.
  const outline = {
    living: el('polygon', { points: floorPoly(0, 0, 7.5, 8, 0.02), class: 'iso-outline' }, svg),
    kitchen: el('polygon', { points: floorPoly(7.5, 0, 12, 8, 0.02), class: 'iso-outline' }, svg),
    tank: el('ellipse', { cx: topc[0], cy: (topc[1] + bot[1]) / 2, rx: rx + 14, ry: (bot[1] - topc[1]) / 2 + ry + 12, class: 'iso-outline' }, svg),
  };

  // Motion sensor with a pulse.
  const pirAt = P(0.05, 7.2, 2.2);
  const pirPulse = el('circle', { cx: pirAt[0], cy: pirAt[1], r: 6, class: 'iso-pir-pulse' }, svg);
  el('circle', { cx: pirAt[0], cy: pirAt[1], r: 5, fill: '#ffffff', stroke: '#9aa0a8', 'stroke-width': 1.5 }, svg);
  const pirDot = el('circle', { cx: pirAt[0], cy: pirAt[1], r: 2.5, fill: '#c3c7cc' }, svg);

  // Floating chips.
  const chips = el('g', {}, svg);
  const tempChip = chip(chips, P(3.6, 3.9, 0.45), -110, 'temp', 'Living room');
  const gasChip = chip(chips, P(10.6, 0.05, 1.7), -60, 'gas', 'Kitchen air', -90);
  const tankChip = chip(chips, P(tc[0], tc[1], 0), 46, 'tank', 'Water tank');
  const fanBadge = badge(chips, [fanHead[0] + 30, fanHead[1] - 16]);
  const l1Badge = badge(chips, [P(0.9, 0.9, 2.25)[0] + 26, P(0.9, 0.9, 2.25)[1] - 18]);
  const l2Badge = badge(chips, [pend[0] + 26, pend[1] - 18]);

  // Clicks select a room.
  for (const g of [roomLiving, roomKitchen, roomTank]) {
    g.addEventListener('click', () => onSelect?.(g.dataset.room));
  }
  for (const [k, c] of Object.entries({ living: tempChip, kitchen: gasChip, tank: tankChip })) {
    c.g.addEventListener('click', () => onSelect?.(k));
  }

  return {
    select(room) {
      for (const [k, o] of Object.entries(outline)) o.classList.toggle('on', k === room);
      svg.classList.toggle('iso-focused', room !== 'all');
      for (const g of [roomLiving, roomKitchen, roomTank]) g.classList.toggle('dim', room !== 'all' && g.dataset.room !== room);
    },
    update(s) {
      const a = s.act;
      const sn = s.sensors;
      if (!a || !sn) return;
      const t = sn.t.best;
      livingFloor.setAttribute('fill', tempTint(t));

      const day = Math.max(0, Math.min(1, (sn.lux.value - 0.12 * Math.max(a.light1, a.light2)) / 0.6));
      skyTop.setAttribute('stop-color', mixHex('#33405a', '#bfe0fb', day));
      skyBot.setAttribute('stop-color', mixHex('#55627d', '#e6f3fd', day));

      glow1.setAttribute('opacity', a.light1);
      lamp1Halo.setAttribute('opacity', a.light1);
      lamp1.setAttribute('fill', a.light1 > 0 ? C.glow : C.lampOff);
      glow2.setAttribute('opacity', a.light2);
      lamp2Halo.setAttribute('opacity', a.light2);
      lamp2.setAttribute('fill', a.light2 > 0 ? C.glow : C.lampOff);
      l1Badge.set(a.light1 > 0 ? `${Math.round(a.light1 * 100)}%` : '', 'light');
      l2Badge.set(a.light2 > 0 ? `${Math.round(a.light2 * 100)}%` : '', 'light');

      const spinning = a.fan >= 0.15;
      blades.style.animationPlayState = spinning ? 'running' : 'paused';
      blades.style.animationDuration = `${(0.32 / Math.max(a.fan, 0.15)).toFixed(2)}s`;
      fanBadge.set(spinning ? `Fan ${Math.round(a.fan * 100)}%` : '', 'fan');

      const pct = Math.max(0, Math.min(100, s.tank.pct ?? 0)) / 100;
      const wz = P(tc[0], tc[1], tz0 + 0.05 + (tzH - 0.1) * pct);
      waterBody.setAttribute('d', pct > 0.01
        ? `M${bot[0] - rx + 2} ${wz[1]} L${bot[0] - rx + 2} ${bot[1]} A ${rx - 2} ${ry - 1} 0 0 0 ${bot[0] + rx - 2} ${bot[1]} L${bot[0] + rx - 2} ${wz[1]} Z`
        : '');
      waterTop.setAttribute('cy', wz[1]);
      waterTop.setAttribute('opacity', pct > 0.01 ? 1 : 0);
      pipe.classList.toggle('flowing', a.pump === 1);

      pirDot.setAttribute('fill', sn.pir.value ? C.good : '#c3c7cc');
      pirPulse.classList.toggle('on', sn.pir.value === 1);

      const alarm = s.node.gasAlarm;
      gasCloud.setAttribute('opacity', alarm ? 1 : 0);
      gasSensor.setAttribute('fill', alarm ? C.critical : C.good);
      svg.classList.toggle('iso-alarm', alarm);

      tempChip.set(t == null ? '--' : `${t.toFixed(1)} °C`, sn.t.virtual ? 'twin estimate' : `${Math.round(sn.rh.value ?? 0)}% RH`, sn.t.virtual ? 'warn' : 'ok');
      gasChip.set(alarm ? 'Gas alarm' : 'Normal', `MQ-2 reading ${sn.gas.value}`, alarm ? 'bad' : 'ok');
      tankChip.set(s.tank.pct == null ? '--' : `${Math.round(s.tank.pct)}%`, a.pump ? (s.tank.dryRun ? 'pump dry run' : 'pump filling') : 'pump off', s.tank.dryRun || sn.lvl.health !== 'ok' ? 'warn' : 'ok');
    },
  };
}

function shade([x, y], top, h) {
  return `M${x - top * 0.55} ${y - h} L${x + top * 0.55} ${y - h} L${x + top} ${y} L${x - top} ${y} Z`;
}

function mixHex(a, b, k) {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  return `rgb(${pa.map((v, i) => Math.round(v + (pb[i] - v) * k)).join(',')})`;
}

// A floating label anchored to a point, with a leader line.
// rise < 0: chip above its anchor; rise > 0: below it. dx shifts the chip sideways (the leader slants).
function chip(parent, anchor, rise, icon, title, dx = 0) {
  const g = el('g', { class: 'iso-chip', filter: 'url(#iso-shadow)' }, parent);
  const [px, ay] = anchor;
  const ax = px + dx;
  const y0 = ay + rise;
  el('line', { x1: ax, y1: rise < 0 ? y0 + 22 : y0 - 22, x2: px, y2: rise < 0 ? ay - 4 : ay + 4, stroke: '#b9b2a6', 'stroke-width': 1.2, 'stroke-dasharray': '3 3' }, g);
  el('circle', { cx: px, cy: rise < 0 ? ay - 2 : ay + 2, r: 3.5, fill: '#ffffff', stroke: '#b9b2a6', 'stroke-width': 1.2 }, g);
  const rect = el('rect', { x: ax - 70, y: y0 - 22, width: 140, height: 46, rx: 14, fill: '#ffffff' }, g);
  const dot = el('circle', { cx: ax - 50, cy: y0 + 1, r: 11, class: `iso-chip-ic ok` }, g);
  el('path', { d: ICONS[icon], transform: `translate(${ax - 57} ${y0 - 6}) scale(0.58)`, class: 'iso-chip-glyph' }, g);
  el('text', { x: ax - 32, y: y0 - 5, class: 'iso-chip-title' }, g, title);
  const value = el('text', { x: ax - 32, y: y0 + 11, class: 'iso-chip-value' }, g, '--');
  const sub = el('tspan', { class: 'iso-chip-sub', dx: 6 }, value);
  return {
    g,
    set(v, s, state) {
      value.firstChild.nodeValue = v;
      sub.textContent = s;
      dot.setAttribute('class', `iso-chip-ic ${state}`);
      const w = Math.max(140, 48 + (v.length + s.length) * 6.6 + 18);
      rect.setAttribute('width', w);
    },
  };
}

function badge(parent, [x, y]) {
  const g = el('g', { class: 'iso-badge', filter: 'url(#iso-shadow)' }, parent);
  const r = el('rect', { x, y: y - 11, width: 0, height: 22, rx: 11, fill: '#ffffff' }, g);
  const t = el('text', { x: x + 10, y: y + 4 }, g, '');
  return {
    set(text) {
      t.textContent = text;
      g.style.display = text ? '' : 'none';
      r.setAttribute('width', text.length * 6.6 + 20);
    },
  };
}

// 24x24 icon paths (stroke style, drawn with CSS).
const ICONS = {
  temp: 'M10 4a2 2 0 0 1 4 0v9.5a4 4 0 1 1-4 0z M12 9v7',
  gas: 'M12 3c2 3 5 5 5 9a5 5 0 0 1-10 0c0-2 1-3 2-4 0 2 1 3 2 3 0-3-1-5 1-8z',
  tank: 'M12 3c3 4 6 7 6 11a6 6 0 0 1-12 0c0-4 3-7 6-11z',
};
