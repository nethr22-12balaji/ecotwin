import { lineChart, stackedBars, hBars, fmtTime } from './charts.js';
import { createHouse } from './house.js';

const $ = (id) => document.getElementById(id);
const C = { s1: 'var(--series-1)', s2: 'var(--series-2)', s3: 'var(--series-3)', s4: 'var(--series-4)' };

let info = null;
let state = null;
let history = [];
let rangeMin = 360;
const house = createHouse($('house'));

const tempChart = lineChart($('chart-temp'), { height: 240, label: 'Room temperature', yFmt: (v) => `${v.toFixed(1)} °C` });
const fanChart = lineChart($('chart-fan'), { height: 110, label: 'Fan duty', yFmt: (v) => `${Math.round(v * 100)}%`, yTickFmt: (v) => `${Math.round(v * 100)}%`, yFixed: true, yMin: 0, yMax: 1, yTicks: 2, rightPad: 74 });
const tankChart = lineChart($('chart-tank'), { height: 200, label: 'Tank level', yFmt: (v) => `${v.toFixed(1)} cm`, yMin: 0, yMax: 20, yFixed: true, yTicks: 4 });

async function api(path, body) {
  const res = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

// ---------- live connection ----------

function connect() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onmessage = (e) => {
    const { type, data } = JSON.parse(e.data);
    if (type === 'hello') { info = data.info; setState(data.state); renderInfo(); loadHistory(); }
    if (type === 'state') setState(data);
    if (type === 'minute') { history.push(data); trimHistory(); scheduleCharts(); }
    if (type === 'alert') { state?.alerts.unshift(data); renderAlerts(); }
  };
  ws.onclose = () => {
    $('mode').textContent = 'Connection to the twin lost. Retrying…';
    setTimeout(connect, 2000);
  };
}

async function loadHistory() {
  history = await api(`/api/history?minutes=${rangeMin}&points=900`);
  scheduleCharts();
}

function trimHistory() {
  const last = history.at(-1)?.ts;
  if (last) history = history.filter((r) => r.ts >= last - rangeMin * 60_000);
}

function renderInfo() {
  const sim = info.mode === 'simulator';
  $('mode').textContent = sim ? `Simulator · ${info.speed}× speed · weather: ${info.weather}` : `Hardware · weather: ${info.weather}`;
  $('sim-panel').hidden = !sim;
}

function setState(s) {
  state = s;
  renderTop();
  house.update(s);
  renderTiles();
  renderPolicies();
  renderManual();
  renderAlerts();
  renderModel();
  renderTank();
  renderEnergy();
}

// ---------- header ----------

function renderTop() {
  const pill = $('node-pill');
  const st = state.node.status;
  pill.className = `pill ${st}`;
  pill.textContent = `node ${st}`;
  $('clock').textContent = state.ts ? new Date(state.ts).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) : '--:--';
  const banner = $('banner');
  if (state.node.gasAlarm) { banner.hidden = false; banner.textContent = 'Gas alarm: the node has sounded the buzzer and started the fan on its own.'; }
  else if (st === 'offline') { banner.hidden = false; banner.textContent = 'Node offline: it keeps running its safety rules and will replay its readings when it reconnects.'; }
  else banner.hidden = true;
  $('occ-label').textContent = state.occupied ? 'occupancy: someone is home' : 'occupancy: empty';
}

// ---------- tiles ----------

function tile(k, v, unit, detail, status) {
  const d = document.createElement('div');
  d.className = 'tile';
  const kk = document.createElement('span'); kk.className = 'k'; kk.textContent = k;
  const vv = document.createElement('span'); vv.className = 'v'; vv.textContent = v;
  if (unit) { const u = document.createElement('small'); u.textContent = unit; vv.append(u); }
  const dd = document.createElement('span'); dd.className = 'd';
  if (status) { const st = document.createElement('span'); st.className = `status ${status[0]}`; st.textContent = status[1]; dd.append(st, ' '); }
  dd.append(detail ?? '');
  d.append(kk, vv, dd);
  return d;
}

function renderTiles() {
  const s = state.sensors;
  if (!s) return;
  const pred = state.thermal.prediction;
  const p15 = pred?.plan?.horizon?.[14] ?? pred?.horizon?.[14];
  const t = s.t.best;
  const tStatus = s.t.virtual ? ['bad', 'virtual sensor'] : ['ok', 'sensor ok'];
  $('tiles').replaceChildren(
    tile('Temperature', t == null ? '--' : t.toFixed(1), '°C', p15 == null ? 'no forecast yet' : `in 15 min: ${p15.toFixed(1)} °C`, tStatus),
    tile('Outdoor', state.outdoor.t == null ? '--' : state.outdoor.t.toFixed(1), '°C', state.outdoor.source ?? ''),
    tile('Humidity', s.rh.value ?? '--', '%', ''),
    tile('Water tank', state.tank.pct == null ? '--' : Math.round(state.tank.pct), '%',
      state.tank.minutesToFull != null ? `full in ${state.tank.minutesToFull} min` : state.tank.minutesToEmpty != null ? `empty in ${fmtDur(state.tank.minutesToEmpty)}` : 'steady',
      s.lvl.health === 'ok' ? null : ['warn', 'noisy sensor']),
    tile('Power now', s.power.mw ?? '--', 'mW', `${state.energy.measuredWh.toFixed(1)} Wh so far`),
    tile('Gas', s.gas.value, '', state.node.gasAlarm ? '' : `alarm at ${s.gas.alarmAt}`, state.node.gasAlarm ? ['bad', 'ALARM'] : ['ok', 'normal']),
  );
}

function fmtDur(min) {
  if (min < 90) return `${min} min`;
  return `${(min / 60).toFixed(1)} h`;
}

// ---------- automation + manual ----------

let policyBusy = false;
function renderPolicies() {
  if (policyBusy) return;
  const p = state.policies;
  for (const k of ['fan', 'light', 'tank']) if (document.activeElement !== $(`pol-${k}`)) $(`pol-${k}`).value = p[k];
  if (document.activeElement !== $('pol-tmax')) $('pol-tmax').value = p.tMax;
  $('pol-tmax-out').textContent = `${Number($('pol-tmax').value).toFixed(1)} °C`;
}

async function setPolicy(patch) {
  policyBusy = true;
  try { await api('/api/policies', patch); } catch (e) { alertLocal(e.message); }
  policyBusy = false;
}
for (const k of ['fan', 'light', 'tank']) $(`pol-${k}`).addEventListener('change', (e) => setPolicy({ [k]: e.target.value }));
$('pol-tmax').addEventListener('input', (e) => { $('pol-tmax-out').textContent = `${Number(e.target.value).toFixed(1)} °C`; });
$('pol-tmax').addEventListener('change', (e) => setPolicy({ tMax: Number(e.target.value) }));

const DEVICES = [
  { dev: 'fan', label: 'Fan', kind: 'pwm' },
  { dev: 'light1', label: 'Living light', kind: 'pwm' },
  { dev: 'light2', label: 'Kitchen light', kind: 'pwm' },
  { dev: 'pump', label: 'Pump', kind: 'switch' },
  { dev: 'buzzer', label: 'Buzzer', kind: 'switch' },
];
const manualEls = {};
function buildManual() {
  const host = $('manual');
  for (const d of DEVICES) {
    const label = document.createElement('label');
    label.textContent = d.label;
    label.htmlFor = `m-${d.dev}`;
    host.append(label);
    if (d.kind === 'pwm') {
      const input = Object.assign(document.createElement('input'), { type: 'range', min: 0, max: 1, step: 0.1, id: `m-${d.dev}` });
      const out = document.createElement('output');
      out.className = 'mono';
      input.addEventListener('input', () => { out.textContent = `${Math.round(input.value * 100)}%`; });
      input.addEventListener('change', () => send(d.dev, Number(input.value)));
      host.append(input, out);
      manualEls[d.dev] = { input, out };
    } else {
      const btn = Object.assign(document.createElement('button'), { type: 'button', className: 'switch', id: `m-${d.dev}` });
      btn.addEventListener('click', () => send(d.dev, btn.getAttribute('aria-pressed') === 'true' ? 0 : 1));
      host.append(btn, document.createElement('span'));
      manualEls[d.dev] = { btn };
    }
  }
}
async function send(dev, val) {
  try { await api('/api/cmd', { dev, val }); } catch (e) { alertLocal(e.message); }
}
function renderManual() {
  if (!state.act) return;
  for (const d of DEVICES) {
    const v = state.act[d.dev];
    const m = manualEls[d.dev];
    if (m.input && document.activeElement !== m.input) { m.input.value = v; m.out.textContent = `${Math.round(v * 100)}%`; }
    if (m.btn) { m.btn.setAttribute('aria-pressed', String(v === 1)); m.btn.textContent = v === 1 ? 'On' : 'Off'; }
  }
}

const FAULTS = [
  ['heat', 'Heat source'], ['gas_leak', 'Gas leak'], ['dht_bias', 'Temp sensor +3 °C'], ['dht_drift', 'Temp sensor drift'],
  ['dht_stuck', 'Temp sensor stuck'], ['dht_nan', 'Temp sensor dead'], ['ultra_noise', 'Noisy level sensor'],
  ['pump_dry', 'Pump dry run'], ['outage', 'WiFi outage (5 min)'], ['clear', 'Clear all'],
];
function buildFaults() {
  for (const [fault, label] of FAULTS) {
    const b = Object.assign(document.createElement('button'), { type: 'button', textContent: label });
    b.addEventListener('click', async () => {
      try {
        await api('/api/inject', { fault, duration_s: fault === 'outage' ? 300 : fault === 'dht_drift' ? 3600 : 600 });
        alertLocal(`Injected: ${label}`, 'info');
      } catch (e) { alertLocal(e.message); }
    });
    $('faults').append(b);
  }
}

// ---------- alerts ----------

const localAlerts = [];
function alertLocal(text, level = 'warn') {
  localAlerts.unshift({ ts: state?.ts ?? Date.now(), level, text, local: true });
  renderAlerts();
}
function renderAlerts() {
  const list = $('alerts');
  const items = [...localAlerts.slice(0, 5), ...(state?.alerts ?? [])].sort((a, b) => b.ts - a.ts).slice(0, 25);
  if (!items.length) return;
  list.replaceChildren(...items.map((a) => {
    const li = document.createElement('li');
    li.className = a.level;
    const ic = document.createElement('span'); ic.className = 'ic'; ic.textContent = a.level === 'critical' ? '■' : a.level === 'warn' ? '▲' : '●';
    const text = document.createElement('span');
    const lv = document.createElement('span'); lv.className = 'lv'; lv.textContent = a.level === 'critical' ? 'Critical' : a.level === 'warn' ? 'Warning' : 'Info';
    text.append(lv, a.text);
    const time = document.createElement('time'); time.textContent = fmtTime(a.ts);
    li.append(ic, text, time);
    return li;
  }));
}

// ---------- twin health ----------

function renderModel() {
  const th = state.thermal;
  const m = state.metrics;
  const rows = [
    ['Thermal model', th.fitted ? `learned from ${th.samples} min of data` : 'using starting guess (needs 2 h of data)'],
    ['Parameters', Object.entries(th.params).map(([k, v]) => `${k}=${v}`).join('  ')],
    ['1-min fit error', th.rmse1 == null ? '--' : `${th.rmse1.toFixed(3)} °C`],
    ['Messages', `${m.telemetry} received · ${m.replayed} replayed · ${m.lost} lost · ${m.invalid} invalid`],
    ['Command latency', m.latency.n ? `median ${m.latency.p50} ms · p95 ${m.latency.p95} ms (n=${m.latency.n})` : '--'],
    ['Comfort', `${(state.comfort.violationDegMin / 60).toFixed(1)} °C·h above limit over ${(state.comfort.occupiedMin / 60).toFixed(1)} occupied h`],
  ];
  $('model').replaceChildren(...rows.flatMap(([k, v]) => {
    const dt = document.createElement('dt'); dt.textContent = k;
    const dd = document.createElement('dd'); dd.textContent = v;
    return [dt, dd];
  }));
}

// ---------- charts ----------

let chartQueued = false;
function scheduleCharts() {
  if (chartQueued) return;
  chartQueued = true;
  requestAnimationFrame(() => { chartQueued = false; renderCharts(); });
}

function renderCharts() {
  if (!history.length) return;
  const pts = (k) => history.map((r) => [r.ts, r[k]]);
  const last = history.at(-1).ts;
  const pred = state?.thermal?.prediction;
  const horizon = pred?.plan?.horizon ?? pred?.horizon;
  const forecast = horizon ? [[pred.ts, history.at(-1).t_best], ...horizon.map((t, i) => [pred.ts + (i + 1) * 60_000, t])] : [];
  const xMax = forecast.length ? forecast.at(-1)[0] : last;
  const xMin = Math.max(history[0].ts, last - rangeMin * 60_000);
  const series = [
    { name: 'Measured', short: 'Measured', color: C.s1, points: pts('t_meas') },
    { name: 'Twin estimate', short: 'Twin', color: C.s2, points: pts('t_est') },
    { name: 'Outdoor', short: 'Outdoor', color: C.s3, points: pts('t_out') },
  ];
  if (forecast.length) series.push({ name: '15-min forecast', short: 'Forecast', color: C.s2, dash: true, points: forecast });
  tempChart.render({ series, refs: state ? [{ y: state.policies.tMax, label: `comfort limit ${state.policies.tMax} °C` }] : [], xMin, xMax, nowX: last });
  fanChart.render({ series: [{ name: 'Fan duty', color: C.s1, step: true, area: true, points: pts('fan') }], xMin, xMax, label: 'Fan duty' });
  $('temp-sub').textContent = `Fan duty below. Policy: ${state?.policies.fan ?? '--'}. The twin plans 15 minutes ahead and starts the fan early at low speed.`;
  tankChart.render({ series: [{ name: 'Water level', color: C.s1, area: true, points: pts('lvl') }], refs: [{ y: 18, label: 'auto stop 90%' }, { y: 4, label: 'auto start 20%' }], xMin, xMax: last });
}

function renderTank() {
  const t = state.tank;
  $('tank-sub').textContent = t.levelCm == null ? 'No reading yet.'
    : `${t.levelCm.toFixed(1)} cm · rate ${t.rateCmPerMin ?? 0} cm/min${t.learnedFillCmPerMin ? ` · pump fills ${t.learnedFillCmPerMin} cm/min` : ''}${t.dryRun ? ' · DRY RUN detected' : ''}`;
}

let energyKey = '';
function renderEnergy() {
  const e = state.energy;
  const names = { esp32: 'ESP32', gas_sensor: 'Gas heater', fan: 'Fan', pump: 'Pump', light1: 'Living light', light2: 'Kitchen light', buzzer: 'Buzzer' };
  const items = Object.entries(e.byDeviceWh).map(([k, v]) => ({ label: names[k] ?? k, value: v })).sort((a, b) => b.value - a.value);
  $('energy-sub').textContent = `${e.measuredWh.toFixed(2)} Wh measured since ${e.sinceTs ? new Date(e.sinceTs).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) : '--'}, split by device model.`;
  const key = items.map((i) => i.value.toFixed(2)).join();
  if (key === energyKey) return;
  energyKey = key;
  hBars($('chart-energy'), { items, unit: 'Wh', fmt: (v) => v.toFixed(2), label: 'Energy by device' });
}

$('range').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  rangeMin = Number(b.dataset.min);
  for (const x of $('range').querySelectorAll('button')) x.setAttribute('aria-pressed', String(x === b));
  loadHistory();
});
addEventListener('resize', () => { scheduleCharts(); energyKey = ''; if (state) renderEnergy(); });

// ---------- what-if ----------

$('whatif-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const out = $('whatif-out');
  out.replaceChildren(Object.assign(document.createElement('p'), { className: 'hint', textContent: 'Replaying…' }));
  const tMax = Number($('wi-tmax').value);
  try {
    const r = await api('/api/whatif', {
      minutes: Number($('wi-min').value),
      scenarios: [
        { name: 'Baseline', fan: { policy: 'thermostat', tMax }, light: { policy: 'photocell' } },
        { name: 'Timer lights', fan: { policy: 'thermostat', tMax }, light: { policy: 'timer' } },
        { name: 'EcoTwin', fan: { policy: 'predictive', tMax }, light: { policy: 'smart' } },
      ],
    });
    renderWhatIf(r);
  } catch (err) {
    out.replaceChildren(Object.assign(document.createElement('p'), { className: 'hint', textContent: err.message }));
  }
});

function renderWhatIf(r) {
  const out = $('whatif-out');
  out.replaceChildren();
  const names = r.results.map((x) => x.name);
  const energy = document.createElement('div');
  const h1 = Object.assign(document.createElement('h3'), { textContent: 'Energy (Wh)' });
  const c1 = document.createElement('div'); c1.className = 'chart';
  energy.append(h1, c1);
  const comfort = document.createElement('div');
  const h2 = Object.assign(document.createElement('h3'), { textContent: 'Discomfort (°C·min above limit, occupied)' });
  const c2 = document.createElement('div'); c2.className = 'chart';
  comfort.append(h2, c2);
  out.append(energy, comfort);
  const base = r.results[0];
  const wrap = document.createElement('div'); wrap.className = 'table-wrap';
  const t = document.createElement('table');
  const head = t.createTHead().insertRow();
  for (const h of ['Policy', 'Fan Wh', 'Light Wh', 'Total Wh', 'vs baseline', 'Fan-on min', 'Discomfort °C·min']) {
    const th = document.createElement('th'); th.textContent = h; head.append(th);
  }
  const body = t.createTBody();
  for (const x of r.results) {
    const row = body.insertRow();
    const saving = base.totalWh > 0 ? (1 - x.totalWh / base.totalWh) * 100 : 0;
    const cells = [x.name, x.fanWh.toFixed(2), x.lightWh.toFixed(2), (x.fanWh + x.lightWh).toFixed(2), x === base ? '–' : `${saving >= 0 ? '−' : '+'}${Math.abs(saving).toFixed(0)}%`, x.fanOnMin, x.violationDegMin.toFixed(0)];
    cells.forEach((c, i) => { const td = row.insertCell(); td.textContent = c; if (i === 4 && saving > 0 && x !== base) td.className = 'delta-good'; });
  }
  wrap.append(t);
  const note = Object.assign(document.createElement('p'), { className: 'hint', textContent: `Replayed ${Math.round(r.minutes / 60)} h of recorded occupancy, daylight and weather through the learned thermal model. Model-based estimate.` });
  out.append(wrap, note);
  // Draw after the whole layout exists, so the charts measure their final width.
  stackedBars(c1, {
    categories: names,
    stacks: [
      { name: 'Fan', color: C.s1, values: r.results.map((x) => x.fanWh) },
      { name: 'Lights', color: C.s2, values: r.results.map((x) => x.lightWh) },
    ],
    unit: 'Wh', yFmt: (v) => v.toFixed(2), label: 'Energy per policy',
  });
  stackedBars(c2, {
    categories: names,
    stacks: [{ name: 'Discomfort', color: C.s3, values: r.results.map((x) => x.violationDegMin) }],
    unit: '°C·min', yFmt: (v) => v.toFixed(0), label: 'Discomfort per policy',
  });

}

buildManual();
buildFaults();
connect();
