import { lineChart, stackedBars, hBars, fmtTime } from './charts.js';
import { createIsoHouse } from './iso-house.js';

const $ = (id) => document.getElementById(id);
const C = { s1: 'var(--series-1)', s2: 'var(--series-2)', s3: 'var(--series-3)', accent: 'var(--accent)' };
const DEV = {
  fan: { name: 'Fan', room: 'Living room', icon: 'i-fan', kind: 'pwm', group: 'fan', auto: 'predictive', tone: 'blue', onLevel: 0.6 },
  light1: { name: 'Living light', room: 'Living room', icon: 'i-bulb', kind: 'pwm', group: 'light', auto: 'smart', tone: '', onLevel: 1 },
  light2: { name: 'Kitchen light', room: 'Kitchen', icon: 'i-bulb', kind: 'pwm', group: 'light', auto: 'smart', tone: '', onLevel: 1 },
  pump: { name: 'Water pump', room: 'Tank', icon: 'i-drop', kind: 'switch', group: 'tank', auto: 'auto', tone: 'blue' },
  buzzer: { name: 'Buzzer', room: 'Kitchen', icon: 'i-siren', kind: 'switch', group: null, tone: 'red' },
};

let info = null;
let state = null;
let history = [];
let rangeMin = 360;
let room = 'all';
let page = 'overview';

const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(`ecotwin.${k}`)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(`ecotwin.${k}`, JSON.stringify(v)); } catch { /* private mode */ } },
};

const svgIcon = (id, cls = 'ic') => `<svg class="${cls}"><use href="#${id}"/></svg>`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const pct = (v) => `${Math.round(v * 100)}%`;
const fmtDur = (min) => (min < 90 ? `${Math.round(min)} min` : `${(min / 60).toFixed(1)} h`);

async function api(path, body) {
  const res = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

let toastTimer = null;
function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}

// ---------- live connection ----------

function connect() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onmessage = (e) => {
    const { type, data } = JSON.parse(e.data);
    if (type === 'hello') { info = data.info; setState(data.state); renderInfo(); loadHistory(); }
    if (type === 'state') setState(data);
    if (type === 'minute') { history.push(data); trimHistory(); schedule('charts'); }
  };
  ws.onclose = () => {
    $('subline').textContent = 'Connection to the twin lost. Retrying…';
    setTimeout(connect, 2000);
  };
}

async function loadHistory() {
  history = await api('/api/history?minutes=1440&points=1440');
  schedule('charts');
}

function trimHistory() {
  const last = history.at(-1)?.ts;
  if (last) history = history.filter((r) => r.ts >= last - 1440 * 60_000);
}

const queued = new Set();
function schedule(what) {
  if (queued.has(what)) return;
  queued.add(what);
  requestAnimationFrame(() => {
    queued.delete(what);
    if (what === 'charts') renderCharts();
  });
}

function renderInfo() {
  const sim = info.mode === 'simulator';
  $('sim-card').hidden = !sim;
  $('mode-line').textContent = sim ? `Simulator at ${info.speed}× speed · weather from the simulator` : `Real hardware · weather from ${info.weather}`;
}

function setState(s) {
  state = s;
  renderHeader();
  iso.update(s);
  renderHero();
  renderAutopilot();
  renderComfort();
  renderDevices();
  renderEnergyCard();
  if (page === 'insights') { renderModel(); renderHealth(); }
  if (page === 'energy') renderEnergyPage();
  if (page === 'system') { renderNode(); renderAlerts(); }
  renderBell();
}

// ---------- header ----------

function renderHeader() {
  const ts = state.ts ?? Date.now();
  const h = new Date(ts).getHours();
  $('greeting').textContent = h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : h < 22 ? 'Good evening' : 'Good night';
  const t = state.sensors?.t.best;
  const parts = [
    state.occupied ? 'Someone is home' : 'Nobody is home',
    t != null ? `living room ${t.toFixed(1)} °C` : null,
    info ? (info.mode === 'simulator' ? `simulator ${info.speed}×` : 'live hardware') : null,
  ].filter(Boolean);
  $('subline').textContent = parts.join(' · ');

  const w = $('weather');
  const day = (state.sensors?.lux.value ?? 0) > 0.15;
  w.querySelector('use').setAttribute('href', day ? '#i-sun' : '#i-moon');
  w.querySelector('span').textContent = state.outdoor.t == null ? 'Outdoor --' : `${state.outdoor.t.toFixed(1)} °C outside`;
  w.title = `Outdoor temperature from ${state.outdoor.source ?? 'no source yet'}`;

  const st = state.node.status;
  const pill = $('node-pill');
  pill.className = `chip-pill ${st}`;
  pill.querySelector('span').textContent = st === 'online' ? 'Node online' : st === 'offline' ? 'Node offline' : 'Node --';
  $('clock').textContent = new Date(ts).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });

  const b = $('banner');
  if (state.node.gasAlarm) {
    b.className = 'banner';
    b.innerHTML = `${svgIcon('i-alert')} Gas detected in the kitchen. The node sounded the buzzer and started the fan on its own.`;
    b.hidden = false;
  } else if (st === 'offline') {
    b.className = 'banner warn';
    b.innerHTML = `${svgIcon('i-wifi')} The node is offline. It keeps running its safety rules and will send its readings when it reconnects.`;
    b.hidden = false;
  } else b.hidden = true;
}

function renderBell() {
  const seen = store.get('alertsSeen', 0);
  const n = (state.alerts ?? []).filter((a) => a.level !== 'info' && a.ts > seen).length;
  const b = $('bell-count');
  b.hidden = n === 0;
  b.textContent = n > 9 ? '9+' : n;
}

// ---------- hero ----------

const iso = createIsoHouse($('iso'), { onSelect: (r) => selectRoom(r === room ? 'all' : r) });

function selectRoom(r) {
  room = r;
  for (const b of $('room-tabs').querySelectorAll('button')) b.setAttribute('aria-selected', String(b.dataset.room === r));
  iso.select(r);
  renderHero();
}
$('room-tabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) selectRoom(b.dataset.room); });

function row(k, v) { return `<div class="row"><span>${esc(k)}</span><strong>${esc(v)}</strong></div>`; }

function renderHero() {
  if (!state?.sensors) return;
  const s = state.sensors;
  const a = state.act;
  const offline = state.node.status === 'offline';
  document.querySelector('.hero').classList.toggle('is-offline', offline);

  const flag = $('hero-flag');
  const L = state.learning;
  if (offline) {
    flag.className = 'hero-flag offline';
    flag.innerHTML = `${svgIcon('i-wifi')} Node offline: showing the last known state`;
    flag.hidden = false;
  } else if (!L.fitted) {
    flag.className = 'hero-flag learning';
    flag.innerHTML = `${svgIcon('i-spark')} Twin is learning the room: ${Math.min(L.minutes, L.needed)} of ${L.needed} min`;
    flag.hidden = false;
  } else flag.hidden = true;

  const panel = $('room-panel');
  if (room === 'living') {
    panel.innerHTML = `<h3>Living room</h3>${row('Temperature', s.t.best == null ? '--' : `${s.t.best.toFixed(1)} °C${s.t.virtual ? ' (twin estimate)' : ''}`)}${row('Humidity', `${s.rh.value ?? '--'} %`)}${row('Daylight', pct(s.lux.value))}${row('Motion', s.pir.value ? 'now' : state.occupied ? 'in the last 5 min' : 'none')}${row('Fan', a.fan >= 0.15 ? pct(a.fan) : 'off')}${row('Light', a.light1 ? pct(a.light1) : 'off')}`;
  } else if (room === 'kitchen') {
    panel.innerHTML = `<h3>Kitchen</h3>${row('Gas (MQ-2)', `${s.gas.value} ${state.node.gasAlarm ? '· ALARM' : '· normal'}`)}${row('Alarm threshold', s.gas.alarmAt)}${row('Light', a.light2 ? pct(a.light2) : 'off')}${row('Buzzer', a.buzzer ? 'sounding' : 'quiet')}`;
  } else if (room === 'tank') {
    const t = state.tank;
    panel.innerHTML = `<h3>Water tank</h3>${row('Level', t.levelCm == null ? '--' : `${t.levelCm.toFixed(1)} cm · ${Math.round(t.pct)}%`)}${row('Changing', t.rateCmPerMin == null ? '--' : `${t.rateCmPerMin > 0 ? '+' : ''}${t.rateCmPerMin} cm/min`)}${row(t.minutesToFull != null ? 'Full in' : 'Empty in', t.minutesToFull != null ? fmtDur(t.minutesToFull) : t.minutesToEmpty != null ? fmtDur(t.minutesToEmpty) : 'steady')}${row('Pump', a.pump ? (t.dryRun ? 'DRY RUN' : 'filling') : 'off')}${row('Sensor', s.lvl.health === 'ok' ? 'ok' : 'noisy')}`;
  }
  panel.hidden = room === 'all';

  const stat = (icon, tone, k, v) => `<div class="stat"><span class="ic-badge ${tone}">${svgIcon(icon)}</span><div><span class="k">${k}</span><span class="v">${esc(v)}</span></div></div>`;
  $('strip').innerHTML = [
    stat('i-user', 'green', 'Occupancy', state.occupied ? 'Home' : 'Away'),
    stat('i-sun', 'amber', 'Daylight', pct(s.lux.value)),
    stat('i-drop', 'blue', 'Humidity', `${s.rh.value ?? '--'} %`),
    stat('i-bolt', 'amber', 'Power now', s.power.mw == null ? '--' : `${(s.power.mw / 1000).toFixed(2)} W`),
    stat('i-leaf', state.node.gasAlarm ? 'amber' : 'green', 'Air', state.node.gasAlarm ? 'Gas alarm' : 'Good'),
  ].join('');
}

// ---------- autopilot ----------

function actionText(d) {
  const spec = DEV[d.dev];
  if (spec.kind === 'switch') return `${spec.name} ${d.val ? 'on' : 'off'}`;
  return d.val > 0 ? `${spec.name} → ${pct(d.val)}` : `${spec.name} off`;
}

function renderAutopilot() {
  const p = state.policies;
  const allAuto = p.fan === 'predictive' && p.light === 'smart' && p.tank === 'auto';
  const tag = $('ap-mode');
  tag.className = allAuto ? 'tag-amber' : 'tag-grey';
  tag.textContent = allAuto ? 'Auto-optimizing' : 'Partly manual';

  const list = $('decisions');
  const ds = (state.decisions ?? []).slice(0, 7);
  if (ds.length) {
    const now = state.ts ?? 0;
    list.innerHTML = ds.map((d) => `<li class="${d.source === 'user' ? 'user' : now - d.ts < 3 * 60_000 ? 'fresh' : ''}">
      <span class="ic-badge">${svgIcon(DEV[d.dev]?.icon ?? 'i-spark')}</span>
      <strong>${esc(actionText(d))}</strong><time>${fmtTime(d.ts)}</time>
      <span class="why">${esc(d.source === 'user' ? 'You changed this on the dashboard' : d.reason || 'Automation')}</span></li>`).join('');
  }

  const box = $('insight');
  const L = state.learning;
  if (state.node.gasAlarm) {
    box.innerHTML = `${svgIcon('i-alert')}<div><b>Safety</b>The node is handling a gas alarm by itself. Fan and buzzer commands are locked until the air clears.</div>`;
  } else if (!L.fitted) {
    const done = Math.min(1, L.minutes / L.needed);
    box.innerHTML = `${svgIcon('i-spark')}<div><b>Learning your room</b>${Math.min(L.minutes, L.needed)} of ${L.needed} minutes of data. Forecasts and predictive fan control improve once the model is fitted (about ${Math.max(0, L.needed - L.minutes)} min).<div class="progress"><i style="width:${(done * 100).toFixed(0)}%"></i></div></div>`;
  } else {
    box.innerHTML = `${svgIcon('i-spark')}<div><b>Insight</b>${esc(forecastSentence())}</div>`;
  }
}

function forecastSentence() {
  const pred = state.thermal.prediction;
  const tNow = state.sensors?.t.best;
  const tMax = state.policies.tMax;
  if (!pred || tNow == null) return 'Waiting for the first forecast.';
  const noFan = Math.max(...pred.noFan);
  const planned = pred.plan?.horizon ?? pred.horizon;
  const end = planned.at(-1);
  const fan = state.act.fan;
  if (fan >= 0.15 && noFan > end + 0.05) {
    return `Without the fan the room would reach ${noFan.toFixed(1)} °C in 15 min. At ${pct(fan)} it stays near ${end.toFixed(1)} °C, using far less power than full speed.`;
  }
  const dir = end > tNow + 0.05 ? 'rising to' : end < tNow - 0.05 ? 'cooling to' : 'holding at';
  const vs = end > tMax ? `above your ${tMax} °C limit` : `under your ${tMax} °C limit`;
  return `Room ${dir} ${end.toFixed(1)} °C in 15 min, ${vs}.${!state.occupied ? ' Nobody is home, so the fan stays off.' : ''}`;
}

// ---------- climate dial ----------

const DIAL = { cx: 130, cy: 118, r: 92, t0: 18, t1: 36, a0: 200, sweep: 220 };
const angleOf = (t) => DIAL.a0 - ((Math.max(DIAL.t0, Math.min(DIAL.t1, t)) - DIAL.t0) / (DIAL.t1 - DIAL.t0)) * DIAL.sweep;
const ptAt = (deg, r = DIAL.r) => [DIAL.cx + r * Math.cos((deg * Math.PI) / 180), DIAL.cy - r * Math.sin((deg * Math.PI) / 180)];
function arcPath(t0, t1) {
  const a = angleOf(t0);
  const b = angleOf(t1);
  const [x0, y0] = ptAt(a);
  const [x1, y1] = ptAt(b);
  return `M${x0.toFixed(1)} ${y0.toFixed(1)} A ${DIAL.r} ${DIAL.r} 0 ${a - b > 180 ? 1 : 0} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`;
}

function buildDial() {
  const d = $('dial');
  let ticks = '';
  for (let t = DIAL.t0; t <= DIAL.t1; t += 1) {
    const a = angleOf(t);
    const major = t % 2 === 0;
    const [x0, y0] = ptAt(a, DIAL.r + 13);
    const [x1, y1] = ptAt(a, DIAL.r + (major ? 19 : 16));
    ticks += `<line class="tick${major ? ' major' : ''}" x1="${x0.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${x1.toFixed(1)}" y2="${y1.toFixed(1)}"/>`;
  }
  const [lx, ly] = ptAt(angleOf(DIAL.t0), DIAL.r - 2);
  const [rx, ry] = ptAt(angleOf(DIAL.t1), DIAL.r - 2);
  d.innerHTML = `<defs><linearGradient id="dial-g" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="#7cb7f2"/><stop offset=".55" stop-color="#f2b64a"/><stop offset="1" stop-color="#e8590c"/></linearGradient></defs>
    <path class="track" d="${arcPath(DIAL.t0, DIAL.t1)}"/>${ticks}
    <path class="val" id="dial-val" stroke="url(#dial-g)" d=""/>
    <line class="limit-mark" id="dial-limit" x1="0" y1="0" x2="0" y2="0"/>
    <circle class="knob" id="dial-knob" r="8" stroke="#f2b64a" cx="0" cy="0"/>
    <text class="t-big" id="dial-t" x="${DIAL.cx}" y="${DIAL.cy + 4}" text-anchor="middle">--</text>
    <text class="t-sub" id="dial-sub" x="${DIAL.cx}" y="${DIAL.cy + 27}" text-anchor="middle"></text>
    <text class="t-end" x="${lx + 4}" y="${ly + 22}" text-anchor="middle">${DIAL.t0}°</text>
    <text class="t-end" x="${rx - 4}" y="${ry + 22}" text-anchor="middle">${DIAL.t1}°</text>`;
}

function renderComfort() {
  const t = state.sensors?.t.best;
  const tMax = state.policies.tMax;
  if (t != null) {
    $('dial-val').setAttribute('d', arcPath(DIAL.t0, t));
    const [kx, ky] = ptAt(angleOf(t));
    $('dial-knob').setAttribute('cx', kx.toFixed(1));
    $('dial-knob').setAttribute('cy', ky.toFixed(1));
    $('dial-knob').setAttribute('stroke', t > tMax ? '#e8590c' : '#f2b64a');
    $('dial-t').innerHTML = `${t.toFixed(1)}<tspan class="t-unit" dx="2" dy="-16">°C</tspan>`;
  }
  const la = angleOf(tMax);
  const [a0, b0] = ptAt(la, DIAL.r - 12);
  const [a1, b1] = ptAt(la, DIAL.r + 12);
  Object.entries({ x1: a0, y1: b0, x2: a1, y2: b1 }).forEach(([k, v]) => $('dial-limit').setAttribute(k, v.toFixed(1)));

  const pred = state.thermal.prediction;
  const end = pred ? (pred.plan?.horizon ?? pred.horizon).at(-1) : null;
  $('dial-sub').textContent = end != null ? `${end.toFixed(1)} °C in 15 min` : state.learning.fitted ? '' : 'forecast after learning';
  $('tmax').textContent = `${tMax.toFixed(1)} °C`;

  const tag = $('comfort-tag');
  const s = state.sensors;
  if (s?.t.virtual) { tag.className = 'tag-warn'; tag.textContent = 'Twin estimate'; }
  else if (t > tMax) { tag.className = 'tag-bad'; tag.textContent = 'Above limit'; }
  else if (t > tMax - 1) { tag.className = 'tag-warn'; tag.textContent = 'Warm'; }
  else { tag.className = 'tag-good'; tag.textContent = 'Comfortable'; }

  for (const b of $('fan-mode').querySelectorAll('button')) b.setAttribute('aria-checked', String(b.dataset.mode === state.policies.fan));
}

async function setPolicy(patch, msg) {
  try { await api('/api/policies', patch); if (msg) toast(msg); } catch (e) { toast(e.message); }
}
$('tmax-down').addEventListener('click', () => state && setPolicy({ tMax: Math.max(18, state.policies.tMax - 0.5) }));
$('tmax-up').addEventListener('click', () => state && setPolicy({ tMax: Math.min(40, state.policies.tMax + 0.5) }));
$('fan-mode').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) setPolicy({ fan: b.dataset.mode }, `Fan mode: ${b.textContent}`);
});

// ---------- quick controls ----------

const devEls = {};
function buildDevices() {
  const host = $('devs');
  for (const [key, spec] of Object.entries(DEV)) {
    const d = document.createElement('div');
    d.className = `dev ${spec.tone}`;
    d.innerHTML = `<span class="ic-badge">${svgIcon(spec.icon)}</span><strong>${spec.name}</strong>
      <button class="switch" role="switch" aria-checked="false" aria-label="${spec.name}"></button>
      <span class="st"></span>${spec.kind === 'pwm' ? `<input type="range" min="0" max="1" step="0.1" aria-label="${spec.name} level">` : ''}`;
    host.append(d);
    const sw = d.querySelector('.switch');
    const range = d.querySelector('input');
    sw.addEventListener('click', () => {
      const on = sw.getAttribute('aria-checked') === 'true';
      const val = spec.kind === 'switch' ? (on ? 0 : 1) : on ? 0 : store.get(`level.${key}`, spec.onLevel);
      send(key, val);
    });
    range?.addEventListener('change', () => {
      const v = Number(range.value);
      if (v > 0) store.set(`level.${key}`, v);
      send(key, v);
    });
    d.querySelector('.st').addEventListener('click', (e) => {
      if (e.target.matches('button[data-auto]')) setPolicy({ [spec.group]: spec.auto }, `${spec.name}: back to automatic`);
    });
    devEls[key] = { d, sw, range, st: d.querySelector('.st') };
  }
}

async function send(dev, val) {
  try {
    await api('/api/cmd', { dev, val });
    toast(`${DEV[dev].name}: ${DEV[dev].kind === 'switch' ? (val ? 'on' : 'off') : val ? pct(val) : 'off'} (manual)`);
  } catch (e) { toast(e.message); }
}

function renderDevices() {
  if (!state.act) return;
  for (const [key, spec] of Object.entries(DEV)) {
    const v = state.act[key];
    const on = spec.kind === 'switch' ? v === 1 : v > 0;
    const e = devEls[key];
    e.d.classList.toggle('on', on);
    e.sw.setAttribute('aria-checked', String(on));
    if (e.range && document.activeElement !== e.range) e.range.value = v;
    const level = spec.kind === 'pwm' ? (on ? pct(v) : 'off') : on ? 'on' : 'off';
    const policy = spec.group ? state.policies[spec.group] : null;
    const auto = policy === spec.auto;
    const locked = state.node.gasAlarm && (key === 'fan' || key === 'buzzer');
    e.st.innerHTML = locked ? 'Gas alarm: controlled by the node'
      : spec.group == null ? `${spec.room} · ${level}`
      : auto ? `Auto · ${level}` : `${policy === 'manual' ? 'Manual' : policy} · ${level} · <button data-auto>Resume auto</button>`;
  }
}

// ---------- energy (overview card + page) ----------

function ringSvg(value, label) {
  const r = 50;
  const c = 2 * Math.PI * r;
  const v = value == null ? 0 : Math.max(0, Math.min(100, value));
  return `<circle class="bg" cx="60" cy="60" r="${r}"/><circle class="fg" cx="60" cy="60" r="${r}" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${(c * (1 - v / 100)).toFixed(1)}" transform="rotate(-90 60 60)"/>
    <text class="pct" x="60" y="64" text-anchor="middle">${value == null ? '--' : `${Math.round(value)}%`}</text><text class="lbl" x="60" y="82" text-anchor="middle">${label}</text>`;
}

function usedToday() {
  if (!history.length) return null;
  const last = history.at(-1);
  const day = new Date(last.ts).toDateString();
  const first = history.find((r) => new Date(r.ts).toDateString() === day && r.energy_wh != null);
  return first ? last.energy_wh - first.energy_wh : null;
}

const NAMES = { esp32: 'ESP32', gas_sensor: 'Gas sensor heater', fan: 'Fan', pump: 'Pump', light1: 'Living light', light2: 'Kitchen light', buzzer: 'Buzzer' };
let miniKey = '';
function renderEnergyCard() {
  const sv = state.savings;
  $('ring').innerHTML = ringSvg(sv?.pct ?? null, 'SAVED');
  const u = usedToday();
  $('used-today').textContent = u == null ? '-- Wh' : `${u.toFixed(1)} Wh`;
  $('power-now').textContent = state.sensors?.power.mw == null ? '-- W' : `${(state.sensors.power.mw / 1000).toFixed(2)} W`;
  $('saving-note').textContent = sv ? `${sv.pct}% less fan and lighting energy than basic rules over the last ${sv.hours} h (estimate).` : 'Savings appear after 2 hours of data.';
  const items = Object.entries(state.energy.byDeviceWh).filter(([k]) => ['fan', 'light1', 'light2', 'pump'].includes(k))
    .map(([k, v]) => ({ label: NAMES[k], value: v })).sort((a, b) => b.value - a.value);
  const key = items.map((i) => i.value.toFixed(2)).join();
  if (key !== miniKey && page === 'overview') {
    miniKey = key;
    hBars($('mini-bars'), { items, unit: 'Wh', fmt: (v) => v.toFixed(2), color: C.accent, label: 'Controllable devices energy' });
  }
}

let ledgerKey = '';
function renderEnergyPage() {
  const sv = state.savings;
  $('big-saving').innerHTML = `<svg viewBox="0 0 120 120" class="ring">${ringSvg(sv?.pct ?? null, 'LESS ENERGY')}</svg>
    <dl><dt>EcoTwin rules</dt><dd>${sv ? `${sv.actualWh.toFixed(2)} Wh` : '--'}</dd><dt>Basic rules</dt><dd>${sv ? `${sv.baselineWh.toFixed(2)} Wh` : '--'}</dd>
    <dt>Period</dt><dd>${sv ? `last ${sv.hours} h` : '--'}</dd><dt>Covers</dt><dd>fan + lights</dd></dl>`;
  const e = state.energy;
  $('ledger-sub').textContent = `${e.measuredWh.toFixed(2)} Wh measured since ${e.sinceTs ? new Date(e.sinceTs).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) : '--'}`;
  const items = Object.entries(e.byDeviceWh).map(([k, v]) => ({ label: NAMES[k] ?? k, value: v })).sort((a, b) => b.value - a.value);
  const key = items.map((i) => i.value.toFixed(2)).join();
  if (key !== ledgerKey) {
    ledgerKey = key;
    hBars($('chart-energy'), { items, unit: 'Wh', fmt: (v) => v.toFixed(2), color: C.accent, label: 'Energy by device' });
  }
  const t = state.tank;
  $('tank-sub').textContent = t.levelCm == null ? 'No reading yet.' : `${t.levelCm.toFixed(1)} cm (${Math.round(t.pct)}%) · ${t.minutesToFull != null ? `full in ${fmtDur(t.minutesToFull)}` : t.minutesToEmpty != null ? `empty in ${fmtDur(t.minutesToEmpty)}` : 'steady'}${t.learnedFillCmPerMin ? ` · pump fills ${t.learnedFillCmPerMin} cm/min` : ''}`;
}

// ---------- charts ----------

const charts = {};
function ensureCharts() {
  if (charts.temp) return;
  charts.temp = lineChart($('chart-temp'), { height: 250, label: 'Room temperature', yFmt: (v) => `${v.toFixed(1)} °C` });
  charts.fan = lineChart($('chart-fan'), { height: 110, label: 'Fan duty', yFmt: (v) => pct(v), yTickFmt: (v) => pct(v), yFixed: true, yMin: 0, yMax: 1, yTicks: 2, rightPad: 74 });
  charts.tank = lineChart($('chart-tank'), { height: 210, label: 'Tank level', yFmt: (v) => `${v.toFixed(1)} cm`, yMin: 0, yMax: 20, yFixed: true, yTicks: 4 });
}

function renderCharts() {
  if (!history.length || !state) return;
  if (page === 'overview') { miniKey = ''; renderEnergyCard(); return; }
  ensureCharts();
  const last = history.at(-1).ts;
  if (page === 'insights') {
    const rows = history.filter((r) => r.ts >= last - rangeMin * 60_000);
    const pts = (k) => rows.map((r) => [r.ts, r[k]]);
    const pred = state.thermal.prediction;
    const horizon = pred?.plan?.horizon ?? pred?.horizon;
    const forecast = horizon ? [[pred.ts, rows.at(-1).t_best], ...horizon.map((t, i) => [pred.ts + (i + 1) * 60_000, t])] : [];
    const xMax = forecast.length ? forecast.at(-1)[0] : last;
    const xMin = rows[0].ts;
    const series = [
      { name: 'Measured', short: 'Measured', color: C.s1, points: pts('t_meas') },
      { name: 'Twin estimate', short: 'Twin', color: C.s2, points: pts('t_est') },
      { name: 'Outdoor', short: 'Outdoor', color: C.s3, points: pts('t_out') },
    ];
    if (forecast.length) series.push({ name: '15-min forecast', short: 'Forecast', color: C.s2, dash: true, points: forecast });
    charts.temp.render({ series, refs: [{ y: state.policies.tMax, label: `comfort limit ${state.policies.tMax} °C` }], xMin, xMax, nowX: last });
    charts.fan.render({ series: [{ name: 'Fan duty', color: C.s1, step: true, area: true, points: pts('fan') }], xMin, xMax });
  }
  if (page === 'energy') {
    charts.tank.render({ series: [{ name: 'Water level', color: C.s1, area: true, points: history.map((r) => [r.ts, r.lvl]) }], refs: [{ y: 18, label: 'auto stop 90%' }, { y: 4, label: 'auto start 20%' }], xMin: history[0].ts, xMax: last });
    renderHourly();
  }
}

function renderHourly() {
  const byHour = new Map();
  for (const r of history) {
    if (r.energy_wh == null) continue;
    const h = Math.floor(r.ts / 3_600_000);
    const b = byHour.get(h) ?? { first: r.energy_wh, last: r.energy_wh };
    b.last = r.energy_wh;
    byHour.set(h, b);
  }
  const hours = [...byHour.keys()].sort((a, b) => a - b).slice(-24);
  if (!hours.length) return;
  stackedBars($('chart-hourly'), {
    categories: hours.map((h) => new Date(h * 3_600_000).getHours().toString().padStart(2, '0')),
    stacks: [{ name: 'Energy', color: C.accent, values: hours.map((h) => Math.max(0, byHour.get(h).last - byHour.get(h).first)) }],
    unit: 'Wh', yFmt: (v) => v.toFixed(1), height: 230, label: 'Energy per hour',
  });
}

$('range').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  rangeMin = Number(b.dataset.min);
  for (const x of $('range').querySelectorAll('button')) x.setAttribute('aria-pressed', String(x === b));
  schedule('charts');
});

// ---------- insights: model + sensor health ----------

function renderModel() {
  const th = state.thermal;
  const L = state.learning;
  const done = Math.min(1, L.minutes / L.needed);
  $('learn').innerHTML = th.fitted
    ? `<div class="learn-box done"><strong>Model fitted</strong> from ${th.samples} minutes of data${L.fanMinutes < 30 ? '. Fan effect still uses its starting guess until the fan has run 30 minutes.' : ', including the fan effect.'}</div>`
    : `<div class="learn-box"><strong>Learning:</strong> ${Math.min(L.minutes, L.needed)} of ${L.needed} minutes collected.<div class="progress"><i style="width:${(done * 100).toFixed(0)}%"></i></div></div>`;
  const p = th.params;
  const rows = [
    ['Heat loss to outdoors (a)', p.a], ['Fan cooling (b)', p.b], ['Occupant heat (c)', p.c], ['Solar gain (d)', p.d], ['Offset (e)', p.e],
    ['1-minute fit error', th.rmse1 == null ? '--' : `${th.rmse1.toFixed(3)} °C`],
    ['Comfort so far', `${(state.comfort.violationDegMin / 60).toFixed(1)} °C·h above limit in ${(state.comfort.occupiedMin / 60).toFixed(1)} occupied h`],
  ];
  $('model').innerHTML = rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
}

function ago(ts) {
  if (!ts || !state.ts) return 'never';
  const s = Math.max(0, (state.ts - ts) / 1000);
  return s < 90 ? `${Math.round(s)} s ago` : `${fmtDur(s / 60)} ago`;
}

function renderHealth() {
  const s = state.sensors;
  if (!s) return;
  const items = [
    ['i-thermo', 'Temperature (DHT22)', s.t.value == null ? 'no data' : `${s.t.value} °C`, s.t.health === 'ok' ? ['tag-good', 'OK'] : ['tag-bad', s.t.health.replace('_', ' ')], state.seen.t],
    ['i-drop', 'Humidity (DHT22)', s.rh.value == null ? 'no data' : `${s.rh.value} %`, s.rh.value == null ? ['tag-warn', 'no data'] : ['tag-good', 'OK'], state.seen.rh],
    ['i-sun', 'Daylight (LDR)', pct(s.lux.value), ['tag-good', 'OK'], state.seen.lux],
    ['i-user', 'Motion (PIR)', s.pir.value ? 'motion' : 'still', ['tag-good', 'OK'], state.seen.pir],
    ['i-leaf', 'Gas (MQ-2)', String(s.gas.value), state.node.gasAlarm ? ['tag-bad', 'alarm'] : ['tag-good', 'OK'], state.seen.gas],
    ['i-drop', 'Water level (HC-SR04)', s.lvl.value == null ? 'no echo' : `${s.lvl.value} cm`, s.lvl.health === 'ok' ? ['tag-good', 'OK'] : ['tag-warn', 'noisy'], state.seen.lvl],
    ['i-bolt', 'Power (INA219)', s.power.mw == null ? '--' : `${s.power.mw} mW`, ['tag-good', 'OK'], state.seen.p_mw],
  ];
  $('health').innerHTML = `<div class="sens">${items.map(([ic, name, val, [cls, txt], seen]) => `<div class="row"><span class="ic-badge">${svgIcon(ic)}</span><strong>${esc(name)}</strong><span class="${cls}">${esc(txt)}</span><span class="sub">${esc(val)} · seen ${esc(ago(seen))}</span></div>`).join('')}</div>`;
}

// ---------- system: node + alerts + scenarios ----------

function renderNode() {
  const n = state.node;
  const m = state.metrics;
  const now = Date.now();
  const rssi = n.rssi;
  const strength = rssi == null ? 0 : rssi > -55 ? 4 : rssi > -67 ? 3 : rssi > -75 ? 2 : 1;
  const bars = `<span class="bars">${[1, 2, 3, 4].map((i) => `<i class="${i <= strength ? 'on' : ''}" style="height:${i * 3.5}px"></i>`).join('')}</span>`;
  const cell = (k, v, raw = false) => `<div class="hcell"><span>${k}</span><strong>${raw ? v : esc(v)}</strong></div>`;
  $('node-sub').textContent = info ? `${info.node} via ${info.broker}` : 'ESP32 connection';
  $('node-health').innerHTML = [
    cell('Status', n.status),
    cell('WiFi signal', `${rssi == null ? '--' : `${rssi} dBm`}${bars}`, true),
    cell('Online for', n.onlineSince ? fmtDur((now - n.onlineSince) / 60_000) : '--'),
    cell('Last message', n.lastRx ? `${Math.max(0, Math.round((now - n.lastRx) / 1000))} s ago` : '--'),
    cell('Messages', m.telemetry.toLocaleString()),
    cell('Replayed after outage', m.replayed.toLocaleString()),
    cell('Lost / invalid', `${m.lost} / ${m.invalid}`),
    cell('Command round trip', m.latency.n ? `${m.latency.p50} ms (p95 ${m.latency.p95})` : '--'),
  ].join('');
}

function renderAlerts() {
  const items = state.alerts ?? [];
  if (!items.length) return;
  $('alerts').innerHTML = items.map((a) => `<li class="${a.level}"><span class="ic-badge">${svgIcon(a.level === 'info' ? 'i-spark' : 'i-alert')}</span><span>${esc(a.text)}</span><time>${fmtTime(a.ts)}</time></li>`).join('');
  store.set('alertsSeen', items[0].ts);
}

const FAULTS = [
  ['heat', 'Heat source'], ['gas_leak', 'Gas leak'], ['dht_bias', 'Temp sensor +3 °C'], ['dht_drift', 'Temp sensor drift'],
  ['dht_stuck', 'Temp sensor stuck'], ['dht_nan', 'Temp sensor dead'], ['ultra_noise', 'Noisy level sensor'],
  ['pump_dry', 'Pump dry run'], ['outage', 'WiFi outage (5 min)'], ['clear', 'Clear all'],
];
function buildFaults() {
  for (const [fault, label] of FAULTS) {
    const b = Object.assign(document.createElement('button'), { type: 'button', className: 'btn ghost', textContent: label });
    b.addEventListener('click', async () => {
      try {
        await api('/api/inject', { fault, duration_s: fault === 'outage' ? 300 : fault === 'dht_drift' ? 3600 : 600 });
        toast(`Injected: ${label}`);
      } catch (e) { toast(e.message); }
    });
    $('faults').append(b);
  }
}

// ---------- what-if ----------

$('whatif-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const out = $('whatif-out');
  out.innerHTML = '<p class="muted">Replaying…</p>';
  const tMax = Number($('wi-tmax').value);
  try {
    const r = await api('/api/whatif', {
      minutes: Number($('wi-min').value),
      scenarios: [
        { name: 'Basic rules', fan: { policy: 'thermostat', tMax }, light: { policy: 'photocell' } },
        { name: 'Timer lights', fan: { policy: 'thermostat', tMax }, light: { policy: 'timer' } },
        { name: 'EcoTwin', fan: { policy: 'predictive', tMax }, light: { policy: 'smart' } },
      ],
    });
    renderWhatIf(r);
  } catch (err) {
    out.innerHTML = `<p class="muted">${esc(err.message)}</p>`;
  }
});

function renderWhatIf(r) {
  const out = $('whatif-out');
  const base = r.results[0];
  const rowsHtml = r.results.map((x) => {
    const total = x.fanWh + x.lightWh;
    const saving = base.totalWh > 0 ? (1 - total / (base.fanWh + base.lightWh)) * 100 : 0;
    return `<tr><td>${esc(x.name)}</td><td>${x.fanWh.toFixed(2)}</td><td>${x.lightWh.toFixed(2)}</td><td>${total.toFixed(2)}</td><td class="${x !== base && saving > 0 ? 'delta-good' : ''}">${x === base ? '–' : `${saving >= 0 ? '−' : '+'}${Math.abs(saving).toFixed(0)}%`}</td><td>${x.fanOnMin}</td><td>${x.violationDegMin.toFixed(0)}</td></tr>`;
  }).join('');
  out.innerHTML = `<div><h3>Energy (Wh)</h3><div class="chart" id="wi-e"></div></div><div><h3>Discomfort (°C·min above limit, occupied)</h3><div class="chart" id="wi-c"></div></div>
    <div class="table-wrap"><table><thead><tr><th>Policy</th><th>Fan Wh</th><th>Light Wh</th><th>Total Wh</th><th>vs basic</th><th>Fan-on min</th><th>Discomfort °C·min</th></tr></thead><tbody>${rowsHtml}</tbody></table></div>
    <p class="muted small">Replayed ${Math.round(r.minutes / 60)} h of recorded occupancy, daylight and weather through the learned thermal model. Model-based estimate.</p>`;
  const names = r.results.map((x) => x.name);
  stackedBars($('wi-e'), {
    categories: names,
    stacks: [{ name: 'Fan', color: C.s1, values: r.results.map((x) => x.fanWh) }, { name: 'Lights', color: C.s2, values: r.results.map((x) => x.lightWh) }],
    unit: 'Wh', yFmt: (v) => v.toFixed(2), label: 'Energy per policy',
  });
  stackedBars($('wi-c'), {
    categories: names, stacks: [{ name: 'Discomfort', color: C.s3, values: r.results.map((x) => x.violationDegMin) }],
    unit: '°C·min', yFmt: (v) => v.toFixed(0), label: 'Discomfort per policy',
  });
}

// ---------- pages ----------

function showPage() {
  page = (location.hash.slice(1) || 'overview');
  if (!['overview', 'insights', 'energy', 'system'].includes(page)) page = 'overview';
  for (const s of document.querySelectorAll('.page')) s.hidden = s.dataset.page !== page;
  for (const a of document.querySelectorAll('[data-nav]')) a.classList.toggle('active', a.dataset.nav === page);
  if (state) setState(state);
  schedule('charts');
  window.scrollTo({ top: 0 });
}
addEventListener('hashchange', showPage);
addEventListener('resize', () => { miniKey = ''; ledgerKey = ''; schedule('charts'); });

// ---------- demo mode ----------

function setDemo(on) {
  document.documentElement.classList.toggle('demo', on);
  $('demo-toggle').setAttribute('aria-pressed', String(on));
  store.set('demo', on);
  miniKey = ''; ledgerKey = '';
  schedule('charts');
}
$('demo-toggle').addEventListener('click', () => setDemo(!document.documentElement.classList.contains('demo')));

buildDial();
buildDevices();
buildFaults();
setDemo(store.get('demo', false));
iso.select('all');
// Phones: start the sideways-scrolling house centred.
requestAnimationFrame(() => { const h = $('iso'); h.scrollLeft = (h.scrollWidth - h.clientWidth) / 2; });
showPage();
connect();
