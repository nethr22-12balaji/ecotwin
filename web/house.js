// Animated floor plan of the miniature house. Mirrors the twin state.

const NS = 'http://www.w3.org/2000/svg';
const W = 640;
const H = 380;

function el(tag, attrs = {}, parent, text) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text != null) e.textContent = text;
  parent?.appendChild(e);
  return e;
}

// Room tint: 24 degC cool -> 34 degC warm.
function tempColor(t) {
  if (t == null) return 'var(--room)';
  const k = Math.max(0, Math.min(1, (t - 24) / 10));
  const hue = 210 - k * 190;
  return `hsl(${hue} 70% 55% / ${0.10 + 0.22 * k})`;
}

export function createHouse(host) {
  host.replaceChildren();
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Floor plan of the miniature house with live sensor readings' }, host);

  const defs = el('defs', {}, svg);
  const grad = el('radialGradient', { id: 'glow' }, defs);
  el('stop', { offset: '0%', 'stop-color': '#ffd25a', 'stop-opacity': 0.85 }, grad);
  el('stop', { offset: '100%', 'stop-color': '#ffd25a', 'stop-opacity': 0 }, grad);

  // Roof with the water tank.
  el('path', { class: 'h-roof', d: 'M20 120 L320 22 L620 120 Z' }, svg);
  const tankX = 440, tankY = 52, tankW = 56, tankH = 58;
  const water = el('rect', { class: 'h-water', x: tankX + 2, y: tankY + tankH, width: tankW - 4, height: 0, rx: 2 }, svg);
  el('rect', { class: 'h-tank', x: tankX, y: tankY, width: tankW, height: tankH, rx: 4 }, svg);
  el('text', { class: 'h-small', x: tankX + tankW / 2, y: tankY - 6, 'text-anchor': 'middle' }, svg, 'Tank (HC-SR04)');
  const tankPct = el('text', { class: 'h-read', x: tankX - 8, y: tankY + 30, 'text-anchor': 'end' }, svg, '--%');
  const pumpTxt = el('text', { class: 'h-small', x: tankX - 8, y: tankY + 46, 'text-anchor': 'end' }, svg, 'pump off');
  const pipe = el('path', { d: `M${tankX + 10} ${tankY + tankH} V 128`, stroke: 'var(--water)', 'stroke-width': 4, fill: 'none', 'stroke-dasharray': '6 5', opacity: 0.25 }, svg);

  // Walls.
  el('rect', { class: 'h-wall', x: 20, y: 120, width: 600, height: 240 }, svg);
  el('line', { class: 'h-wall', x1: 380, y1: 120, x2: 380, y2: 300 }, svg);
  el('line', { class: 'h-wall', x1: 380, y1: 340, x2: 380, y2: 360 }, svg);

  const room1 = el('rect', { x: 22, y: 122, width: 356, height: 236, fill: 'var(--room)' }, svg);
  const room2 = el('rect', { x: 382, y: 122, width: 236, height: 236, fill: 'var(--room)' }, svg);
  svg.insertBefore(room1, svg.querySelector('.h-wall'));
  svg.insertBefore(room2, svg.querySelector('.h-wall'));

  el('text', { class: 'h-label', x: 36, y: 146 }, svg, 'Living room');
  el('text', { class: 'h-label', x: 396, y: 146 }, svg, 'Kitchen');

  // Window showing daylight (LDR).
  const sky = el('rect', { x: 150, y: 116, width: 90, height: 8, fill: 'var(--sky-day)', stroke: 'var(--wall)', 'stroke-width': 1.5 }, svg);
  el('text', { class: 'h-small', x: 195, y: 112, 'text-anchor': 'middle' }, svg, 'window');

  // Lights.
  const glow1 = el('circle', { class: 'glow', cx: 200, cy: 215, r: 95, fill: 'url(#glow)', opacity: 0 }, svg);
  const glow2 = el('circle', { class: 'glow', cx: 500, cy: 215, r: 80, fill: 'url(#glow)', opacity: 0 }, svg);
  el('circle', { class: 'h-dev', cx: 200, cy: 215, r: 7 }, svg);
  el('circle', { class: 'h-dev', cx: 500, cy: 215, r: 7 }, svg);
  const l1Txt = el('text', { class: 'h-small', x: 212, y: 219 }, svg, 'light 0%');
  const l2Txt = el('text', { class: 'h-small', x: 512, y: 219 }, svg, 'light 0%');

  // Fan.
  const fanG = el('g', { transform: 'translate(90 300)' }, svg);
  el('circle', { class: 'h-dev', r: 26 }, fanG);
  const blades = el('g', { class: 'fan-blades' }, fanG);
  for (const a of [0, 120, 240]) el('path', { d: 'M0 0 C 6 -6, 6 -18, 0 -22 C -6 -18, -6 -6, 0 0', transform: `rotate(${a})` }, blades);
  el('circle', { r: 3, fill: 'var(--surface)' }, fanG);
  const fanTxt = el('text', { class: 'h-small', x: 124, y: 304 }, svg, 'fan off');

  // Sensors.
  const chip = (x, y, w, label) => {
    el('rect', { class: 'h-chip', x, y, width: w, height: 40, rx: 6 }, svg);
    el('text', { class: 'h-small', x: x + 8, y: y + 15 }, svg, label);
    return el('text', { class: 'h-read', x: x + 8, y: y + 32 }, svg, '--');
  };
  const tRead = chip(36, 158, 128, 'DHT22 temp / RH');
  const luxRead = chip(250, 158, 116, 'LDR daylight');
  const gasRead = chip(396, 300, 120, 'MQ-2 gas');
  const pwrRead = chip(250, 306, 116, 'Power (INA219)');
  const tBadge = el('text', { class: 'h-small', x: 36, y: 212, fill: 'var(--critical)' }, svg, '');
  const pirDot = el('circle', { class: 'pir-dot', cx: 356, cy: 140, r: 6, fill: 'var(--surface-2)', stroke: 'var(--wall)', 'stroke-width': 1.5 }, svg);
  el('text', { class: 'h-small', x: 346, y: 144, 'text-anchor': 'end' }, svg, 'PIR');
  const buzz = el('text', { class: 'h-read', x: 530, y: 330, fill: 'var(--critical)', visibility: 'hidden' }, svg, '🔔 alarm');
  const gasStatus = el('text', { class: 'h-small', x: 404, y: 354 }, svg, '');

  return {
    update(state) {
      const s = state.sensors;
      const a = state.act;
      if (!s || !a) return;
      const pct = state.tank.pct ?? 0;
      const wh = ((tankH - 4) * pct) / 100;
      water.setAttribute('y', tankY + tankH - 2 - wh);
      water.setAttribute('height', wh);
      tankPct.textContent = state.tank.pct == null ? '--%' : `${Math.round(pct)}%`;
      pumpTxt.textContent = a.pump ? (state.tank.dryRun ? 'pump DRY RUN' : 'pump on') : 'pump off';
      pipe.setAttribute('opacity', a.pump ? 0.9 : 0.25);

      const t = s.t.best;
      room1.setAttribute('fill', tempColor(t));
      tRead.textContent = `${t == null ? '--' : t.toFixed(1)} °C  ${s.rh.value ?? '--'}%`;
      tBadge.textContent = s.t.virtual ? `sensor fault (${s.t.health}): showing twin estimate` : '';

      sky.setAttribute('fill', s.lux.value > 0.15 ? 'var(--sky-day)' : 'var(--sky-night)');
      luxRead.textContent = `${Math.round((s.lux.value ?? 0) * 100)}%`;
      glow1.setAttribute('opacity', a.light1);
      glow2.setAttribute('opacity', a.light2);
      l1Txt.textContent = `light ${Math.round(a.light1 * 100)}%`;
      l2Txt.textContent = `light ${Math.round(a.light2 * 100)}%`;

      const fanOn = a.fan >= 0.15;
      blades.style.animationPlayState = fanOn ? 'running' : 'paused';
      blades.style.animationDuration = `${(0.35 / Math.max(a.fan, 0.15)).toFixed(2)}s`;
      fanTxt.textContent = fanOn ? `fan ${Math.round(a.fan * 100)}%` : a.fan > 0 ? 'fan stalled' : 'fan off';

      pirDot.setAttribute('fill', s.pir.value ? 'var(--good)' : 'var(--surface-2)');
      gasRead.textContent = `${s.gas.value}`;
      gasStatus.textContent = state.node.gasAlarm ? 'ALARM: gas over limit' : `alarm at ${s.gas.alarmAt}`;
      buzz.setAttribute('visibility', a.buzzer ? 'visible' : 'hidden');
      pwrRead.textContent = `${s.power.mw} mW`;
    },
  };
}
