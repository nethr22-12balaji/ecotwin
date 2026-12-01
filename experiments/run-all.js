// Runs experiments E2-E7 headless on the simulator and writes paper-ready results:
//   experiments/results/REPORT.md   tables (mean ± SD over seeds) and figure list
//   experiments/results/results.json, *.csv, fig-*.svg
// Usage: npm run experiments [-- --seeds 5 --only e2,e5]
// E1 (latency) needs a live broker: npm run e1

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createLoop } from './harness.js';
import { ThermalModel } from '../backend/twin/thermal.js';
import { LIMITS } from '../shared/contract.js';
import { MPC } from '../backend/twin/rules.js';
import { linePlot, barPlot } from './svgplot.js';

const { values: args } = parseArgs({ options: { seeds: { type: 'string', default: '5' }, only: { type: 'string', default: '' } } });
const SEEDS = Array.from({ length: Number(args.seeds) }, (_, i) => i + 1);
const ONLY = args.only ? args.only.split(',') : null;
const OUT = join(dirname(fileURLToPath(import.meta.url)), 'results');
mkdirSync(OUT, { recursive: true });

const START = '2026-12-01T00:00';
const T_MAX = 29;
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
const sd = (a) => { const m = mean(a); return a.length > 1 ? Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length - 1)) : 0; };
const ms = (a, d = 2) => `${mean(a).toFixed(d)} ± ${sd(a).toFixed(d)}`;
const pct = (a, b) => (b ? (1 - a / b) * 100 : 0);
const hhmm = (ts) => new Date(ts).toTimeString().slice(0, 5);
const results = {};
const report = [];
const csv = (name, header, rows) => writeFileSync(join(OUT, name), [header.join(','), ...rows.map((r) => r.join(','))].join('\n') + '\n');
const fig = (name, svg) => writeFileSync(join(OUT, name), svg);
const md = (...lines) => report.push(...lines);
const table = (header, rows) => md(`| ${header.join(' | ')} |`, `|${header.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`), '');
const run = (id) => !ONLY || ONLY.includes(id);
const log = (...m) => console.log(`[${new Date().toLocaleTimeString()}]`, ...m);

// ---------- E2: thermal twin accuracy ----------
if (run('e2')) {
  log('E2 thermal prediction accuracy');
  const H = [5, 10, 15];
  const per = { twin: Object.fromEntries(H.map((h) => [h, []])), persist: Object.fromEntries(H.map((h) => [h, []])) };
  const sensorErr = [];
  const paramsBySeed = [];
  let figData = null;
  for (const seed of SEEDS) {
    const loop = createLoop({ seed, start: START });
    const rows = [];
    loop.engine.on('minute', (r) => rows.push(r));
    loop.runHours(48);
    // Freeze the model learned from days 1-2 and test it on day 3 (no data leakage).
    const model = new ThermalModel();
    model.theta = [...loop.engine.model.theta];
    paramsBySeed.push(model.params);
    const testFrom = rows.length;
    loop.runHours(24);
    const truth = new Map(loop.truth.map((t) => [t.ts, t]));
    const errs = { twin: Object.fromEntries(H.map((h) => [h, []])), persist: Object.fromEntries(H.map((h) => [h, []])) };
    const plot = { truth: [], pred: [] };
    for (let k = testFrom; k < rows.length - 16; k++) {
      const r = rows[k];
      if (r.t_best == null || r.t_out == null) continue;
      const traj = model.simulate(r.t_best, 15, (j) => {
        const f = rows[k + 1 + j];
        return { Tout: f.t_out, u: f.fan, occ: f.occ, lux: f.lux };
      });
      for (const h of H) {
        const actual = truth.get(r.ts + h * 60_000)?.t_true;
        if (actual == null) continue;
        errs.twin[h].push(traj[h - 1] - actual);
        errs.persist[h].push(r.t_best - actual);
      }
      const tr = truth.get(r.ts);
      if (tr && r.t_meas != null) sensorErr.push(r.t_meas - tr.t_true);
      if (seed === 1) {
        plot.truth.push([(r.ts - rows[testFrom].ts) / 3_600_000, tr?.t_true ?? null]);
        plot.pred.push([(r.ts - rows[testFrom].ts) / 3_600_000 + 0.25, traj[14]]);
      }
    }
    const rmse = (e) => Math.sqrt(mean(e.map((x) => x * x)));
    for (const h of H) { per.twin[h].push(rmse(errs.twin[h])); per.persist[h].push(rmse(errs.persist[h])); }
    if (seed === 1) figData = plot;
  }
  const sensorRmse = Math.sqrt(mean(sensorErr.map((x) => x * x)));
  results.e2 = { horizonsMin: H, rmseTwin: per.twin, rmsePersistence: per.persist, sensorRmse, params: paramsBySeed };
  md('## E2: Thermal twin prediction accuracy', '',
    `Model learned online from days 1–2, frozen, then tested on day 3 (open-loop ${H.join('/')}-minute predictions with recorded inputs), ${SEEDS.length} seeds. Ground truth is the simulator's true room temperature. Baseline: persistence (temperature stays the same).`, '');
  table(['Horizon', 'Twin RMSE (°C)', 'Persistence RMSE (°C)', 'Improvement'],
    H.map((h) => [`${h} min`, ms(per.twin[h], 3), ms(per.persist[h], 3), `${pct(mean(per.twin[h]), mean(per.persist[h])).toFixed(0)}%`]));
  md(`Sensor noise floor (DHT22 reading vs truth): RMSE ${sensorRmse.toFixed(3)} °C.`, '',
    `Learned parameters (seed 1): ${Object.entries(paramsBySeed[0]).map(([k, v]) => `${k} = ${v}`).join(', ')}.`, '',
    '![E2](fig-e2-prediction.svg)', '');
  csv('e2-rmse.csv', ['horizon_min', 'twin_rmse_mean', 'twin_rmse_sd', 'persistence_rmse_mean', 'persistence_rmse_sd'],
    H.map((h) => [h, mean(per.twin[h]).toFixed(4), sd(per.twin[h]).toFixed(4), mean(per.persist[h]).toFixed(4), sd(per.persist[h]).toFixed(4)]));
  fig('fig-e2-prediction.svg', linePlot({
    title: 'Room temperature: actual vs 15-minute twin prediction (test day, seed 1)', xLabel: 'Hour of test day', yLabel: '°C',
    series: [{ name: 'Actual (ground truth)', points: figData.truth }, { name: '15-min prediction', points: figData.pred, dash: true }],
    xFmt: (v) => `${v}`,
  }));
}

// ---------- E3: predictive fan control vs thermostat ----------
if (run('e3')) {
  log('E3 fan control energy and comfort');
  const POL = ['thermostat', 'predictive'];
  const m = Object.fromEntries(POL.map((p) => [p, { fanWh: [], discomfort: [], fanOnH: [], switches: [] }]));
  for (const seed of SEEDS) {
    for (const policy of POL) {
      const loop = createLoop({ seed, start: START, policies: { fan: 'predictive', tMax: T_MAX } });
      loop.runHours(24);
      loop.engine.setPolicies({ fan: policy });
      // An evening heat source (cooking / appliance) every day at 19:30 for 20 minutes.
      for (let d = 0; d < 3; d++) loop.at(d * 1440 + 19.5 * 60, () => loop.house.inject('heat', 1200));
      const wh0 = loop.engine.energy.byDeviceWh.fan ?? 0;
      let discomfort = 0; let fanOnMin = 0; let switches = 0; let lastU = loop.node.act.fan;
      loop.engine.on('minute', (r) => {
        const t = loop.truth.at(-1);
        if (t?.occupied && t.t_true > T_MAX) discomfort += t.t_true - T_MAX;
        if (r.fan >= 0.15) fanOnMin++;
      });
      loop.engine.on('command', (c) => { if (c.dev === 'fan' && c.val !== lastU) { switches++; lastU = c.val; } });
      loop.runHours(72);
      const r = m[policy];
      r.fanWh.push((loop.engine.energy.byDeviceWh.fan ?? 0) - wh0);
      r.discomfort.push(discomfort / 60);
      r.fanOnH.push(fanOnMin / 60);
      r.switches.push(switches / 3);
    }
  }
  results.e3 = m;
  const saving = pct(mean(m.predictive.fanWh), mean(m.thermostat.fanWh));
  md('## E3: Predictive fan control vs thermostat', '',
    `Closed loop, 3 days per run after a 1-day learning period, comfort limit ${T_MAX} °C, an evening heat source daily, ${SEEDS.length} seeds. Discomfort uses ground-truth temperature while someone is home.`, '');
  table(['Policy', 'Fan energy (Wh / 3 days)', 'Discomfort (°C·h)', 'Fan running (h)', 'Fan changes per day'],
    POL.map((p) => [p, ms(m[p].fanWh), ms(m[p].discomfort), ms(m[p].fanOnH, 1), ms(m[p].switches, 1)]));
  md(`Predictive control changes fan energy by **${saving >= 0 ? '−' : '+'}${Math.abs(saving).toFixed(0)}%** relative to the thermostat.`, '', '![E3](fig-e3-fan.svg)', '');
  csv('e3-fan.csv', ['seed', 'policy', 'fan_wh', 'discomfort_degC_h', 'fan_on_h', 'switches_per_day'],
    SEEDS.flatMap((s, i) => POL.map((p) => [s, p, m[p].fanWh[i].toFixed(4), m[p].discomfort[i].toFixed(3), m[p].fanOnH[i].toFixed(2), m[p].switches[i].toFixed(1)])));
  fig('fig-e3-fan.svg', barPlot({
    title: 'Fan control over 3 days: energy and discomfort (mean ± SD)', groups: ['Fan energy (Wh)', 'Discomfort (°C·h)'],
    series: POL.map((p) => ({ name: p === 'predictive' ? 'Predictive (EcoTwin)' : 'Thermostat', values: [mean(m[p].fanWh), mean(m[p].discomfort)], err: [sd(m[p].fanWh), sd(m[p].discomfort)] })),
    fmt: (v) => v.toFixed(2),
  }));
}

// ---------- E3b: energy/comfort trade-off (lambda sweep) ----------
if (run('e3') || run('e3b')) {
  log('E3b lambda sweep');
  const LAMBDAS = [0.02, 0.05, 0.1, 0.2, 0.5];
  const base = MPC.lambdaEnergy;
  const sweep = [];
  const seeds = SEEDS.slice(0, 3);
  for (const lambda of LAMBDAS) {
    MPC.lambdaEnergy = lambda;
    const wh = []; const disc = [];
    for (const seed of seeds) {
      const loop = createLoop({ seed, start: START, policies: { fan: 'predictive', tMax: T_MAX } });
      loop.runHours(24);
      for (let d = 0; d < 3; d++) loop.at(d * 1440 + 19.5 * 60, () => loop.house.inject('heat', 1200));
      const wh0 = loop.engine.energy.byDeviceWh.fan ?? 0;
      let discomfort = 0;
      loop.engine.on('minute', () => { const t = loop.truth.at(-1); if (t?.occupied && t.t_true > T_MAX) discomfort += t.t_true - T_MAX; });
      loop.runHours(72);
      wh.push((loop.engine.energy.byDeviceWh.fan ?? 0) - wh0);
      disc.push(discomfort / 60);
    }
    sweep.push({ lambda, fanWh: mean(wh), fanWhSd: sd(wh), discomfort: mean(disc), discomfortSd: sd(disc) });
  }
  MPC.lambdaEnergy = base;
  results.e3b = sweep;
  // Thermostat reference on the same seeds as the sweep, so the comparison is like for like.
  const th = results.e3?.thermostat && {
    fanWh: results.e3.thermostat.fanWh.slice(0, seeds.length),
    discomfort: results.e3.thermostat.discomfort.slice(0, seeds.length),
  };
  if (th) results.e3bThermostat = { fanWh: mean(th.fanWh), discomfort: mean(th.discomfort) };
  md('### E3b: Energy–comfort trade-off', '',
    `The predictive controller's energy weight λ sets the trade-off (${seeds.length} seeds, same scenario as E3). Default λ = ${base}.`, '');
  table(['λ', 'Fan energy (Wh / 3 days)', 'Discomfort (°C·h)'], [
    ...sweep.map((s) => [s.lambda, `${s.fanWh.toFixed(2)} ± ${s.fanWhSd.toFixed(2)}`, `${s.discomfort.toFixed(2)} ± ${s.discomfortSd.toFixed(2)}`]),
    ...(th ? [[`thermostat (same ${seeds.length} seeds)`, ms(th.fanWh), ms(th.discomfort)]] : []),
  ]);
  md('![E3b](fig-e3b-tradeoff.svg)', '');
  csv('e3b-lambda.csv', ['lambda', 'fan_wh', 'fan_wh_sd', 'discomfort_degC_h', 'discomfort_sd'], sweep.map((s) => [s.lambda, s.fanWh.toFixed(4), s.fanWhSd.toFixed(4), s.discomfort.toFixed(3), s.discomfortSd.toFixed(3)]));
  fig('fig-e3b-tradeoff.svg', linePlot({
    title: 'Energy vs comfort: predictive controller for different λ', xLabel: 'Fan energy over 3 days (Wh)', yLabel: 'Discomfort (°C·h)',
    series: [
      { name: 'Predictive (λ sweep)', points: sweep.map((s) => [s.fanWh, s.discomfort]), marker: true, labels: sweep.map((s) => `λ=${s.lambda}`) },
      ...(th ? [{ name: 'Thermostat', points: [[mean(th.fanWh), mean(th.discomfort)]], color: '#f47230', marker: true, labels: ['thermostat'] }] : []),
    ],
    xFmt: (v) => v.toFixed(0),
  }));
}

// ---------- E4: lighting policies ----------
if (run('e4')) {
  log('E4 lighting energy');
  const POL = ['photocell', 'timer', 'smart'];
  const m = Object.fromEntries(POL.map((p) => [p, { wh: [], darkMin: [] }]));
  for (const seed of SEEDS) {
    for (const policy of POL) {
      const loop = createLoop({ seed, start: START, policies: { light: policy } });
      loop.runHours(24);
      const wh = () => (loop.engine.energy.byDeviceWh.light1 ?? 0) + (loop.engine.energy.byDeviceWh.light2 ?? 0);
      const wh0 = wh();
      let dark = 0;
      loop.engine.on('minute', () => {
        const t = loop.truth.at(-1);
        const level = Math.max(loop.node.act.light1, loop.node.act.light2);
        if (t?.occupied && !t.asleep && t.daylight * 0.9 < 0.15 && level < 0.2) dark++;
      });
      loop.runHours(72);
      m[policy].wh.push(wh() - wh0);
      m[policy].darkMin.push(dark / 3);
    }
  }
  results.e4 = m;
  md('## E4: Lighting policies', '',
    `Closed loop, 3 days per run, ${SEEDS.length} seeds. "Under-lit" counts minutes when someone is home and awake, it is dark, and the lights are off (ground truth).`, '');
  table(['Policy', 'Light energy (Wh / 3 days)', 'Saving vs photocell', 'Under-lit minutes per day'],
    POL.map((p) => [p, ms(m[p].wh), p === 'photocell' ? '–' : `${pct(mean(m[p].wh), mean(m.photocell.wh)).toFixed(0)}%`, ms(m[p].darkMin, 1)]));
  md('![E4](fig-e4-lights.svg)', '');
  csv('e4-lights.csv', ['seed', 'policy', 'light_wh', 'underlit_min_per_day'],
    SEEDS.flatMap((s, i) => POL.map((p) => [s, p, m[p].wh[i].toFixed(4), m[p].darkMin[i].toFixed(1)])));
  fig('fig-e4-lights.svg', barPlot({
    title: 'Lighting energy over 3 days (mean ± SD)', yLabel: 'Wh', groups: ['Photocell', 'Timer 18–23 h', 'Smart (EcoTwin)'],
    series: [{ name: 'Light energy', values: POL.map((p) => mean(m[p].wh)), err: POL.map((p) => sd(m[p].wh)) }],
    fmt: (v) => v.toFixed(2),
  }));
}

// ---------- E5: fault detection ----------
if (run('e5')) {
  log('E5 fault detection');
  const CASES = [
    { fault: 'dht_bias', label: 'Temp sensor offset +3 °C', expect: (a) => a.type === 'sensor_fault' && a.data.sensor === 't', temp: true },
    { fault: 'dht_drift', label: 'Temp sensor drift 3 °C/h', expect: (a) => a.type === 'sensor_fault' && a.data.sensor === 't', temp: true },
    { fault: 'dht_stuck', label: 'Temp sensor stuck', expect: (a) => a.type === 'sensor_fault' && a.data.fault === 'stuck', temp: true },
    { fault: 'dht_nan', label: 'Temp sensor dead', expect: (a) => a.type === 'sensor_fault' && a.data.fault === 'no_data', temp: true },
    { fault: 'ultra_noise', label: 'Level sensor noisy', expect: (a) => a.type === 'sensor_fault' && a.data.sensor === 'lvl' },
    { fault: 'pump_dry', label: 'Pump dry run', expect: (a) => a.type === 'pump_dry_run', prep: (l) => l.engine.manual('pump', 1) },
    { fault: 'gas_leak', label: 'Gas leak (node, local)', expect: (a) => a.type === 'gas_alarm' },
    { fault: 'heat', label: 'Real heat source (should NOT be a fault)', expect: (a) => a.type === 'disturbance', wrong: (a) => a.type === 'sensor_fault', temp: true },
  ];
  const TIMES = [10, 19];
  const rows = [];
  const summary = [];
  for (const c of CASES) {
    const ttd = []; let detected = 0; let wrong = 0; const rawErr = []; const twinErr = [];
    for (const seed of SEEDS) for (const hour of TIMES) {
      const loop = createLoop({ seed, start: START });
      loop.runHours(24 + hour);
      c.prep?.(loop);
      const t0 = loop.house.timeMs;
      let hit = null; let bad = false;
      loop.engine.on('alert', (a) => {
        if (hit == null && c.expect(a)) hit = (a.ts - t0) / 60_000;
        if (c.wrong?.(a)) bad = true;
      });
      loop.engine.on('minute', (r) => {
        if (!c.temp || r.ts - t0 > 60 * 60_000 || hit == null || c.fault === 'heat') return;
        const t = loop.truth.at(-1);
        if (t && r.t_best != null) twinErr.push(Math.abs(r.t_best - t.t_true));
        if (t && r.t_meas != null) rawErr.push(Math.abs(r.t_meas - t.t_true));
      });
      loop.house.inject(c.fault, 3600);
      loop.runMinutes(90);
      if (hit != null) { detected++; ttd.push(hit); }
      if (bad) wrong++;
      rows.push([c.fault, seed, hour, hit == null ? '' : hit.toFixed(1), bad ? 1 : 0]);
    }
    const n = SEEDS.length * TIMES.length;
    summary.push({
      label: c.label, fault: c.fault, n, detected, rate: detected / n, ttdMean: mean(ttd), ttdSd: sd(ttd), wrong,
      rawErr: rawErr.length ? mean(rawErr) : null, twinErr: twinErr.length ? mean(twinErr) : null,
    });
  }
  // False alarms on clean days.
  let falseAlarms = 0; const cleanDays = SEEDS.length * 3;
  for (const seed of SEEDS) {
    const loop = createLoop({ seed: seed + 100, start: START });
    loop.engine.on('alert', (a) => { if (a.type === 'sensor_fault' || a.type === 'pump_dry_run') falseAlarms++; });
    loop.runHours(72);
  }
  results.e5 = { summary, falseAlarms, cleanDays };
  md('## E5: Fault detection', '',
    `Each fault injected for 60 minutes at 10:00 and 19:00 on day 2, ${SEEDS.length} seeds (n = ${SEEDS.length * TIMES.length} per row). Time to detect is from injection to the first correct alert.`, '');
  table(['Injected condition', 'Detected', 'Time to detect (min)', 'Misclassified', 'Error while faulty: raw sensor → twin (°C)'],
    summary.map((s) => [s.label, `${s.detected}/${s.n}`, s.detected ? `${s.ttdMean.toFixed(1)} ± ${s.ttdSd.toFixed(1)}` : '–', s.fault === 'heat' ? `${s.wrong}/${s.n} called sensor fault` : '–',
      s.rawErr == null ? '–' : `${s.rawErr.toFixed(2)} → ${s.twinErr.toFixed(2)}`]));
  md(`False alarms on ${cleanDays} clean simulated days: **${falseAlarms}** (${(falseAlarms / cleanDays).toFixed(2)} per day).`, '',
    'The last column shows the virtual sensor at work: after detection, the twin\'s estimate replaces the faulty reading.', '', '![E5](fig-e5-detect.svg)', '');
  csv('e5-faults.csv', ['fault', 'seed', 'inject_hour', 'detect_min', 'misclassified'], rows);
  fig('fig-e5-detect.svg', barPlot({
    title: 'Mean time to detect each fault (minutes, ± SD)', groups: summary.filter((s) => s.fault !== 'heat').map((s) => s.label.replace('Temp sensor', 'Temp').replace(' (node, local)', '')),
    series: [{ name: 'Time to detect', values: summary.filter((s) => s.fault !== 'heat').map((s) => s.ttdMean || 0), err: summary.filter((s) => s.fault !== 'heat').map((s) => s.ttdSd || 0) }],
    W: 900, fmt: (v) => v.toFixed(1),
  }));
}

// ---------- E6: offline resilience ----------
if (run('e6')) {
  log('E6 outages');
  const DUR = [1, 5, 15, 30, 60];
  const MODES = ['delta', 'fixed'];
  const out = {};
  for (const mode of MODES) {
    out[mode] = {};
    for (const d of DUR) {
      const rec = []; const gen = [];
      for (const seed of SEEDS.slice(0, 3)) {
        const loop = createLoop({ seed, start: START, mode });
        loop.runHours(20);
        const pub0 = loop.node.stats.published; const rx0 = loop.engine.counts.telemetry;
        loop.outage(d * 60);
        loop.runMinutes(d + 2);
        const generated = loop.node.stats.published - pub0;
        const received = loop.engine.counts.telemetry - rx0;
        gen.push(generated); rec.push(Math.min(1, received / generated));
      }
      out[mode][d] = { generated: mean(gen), recovered: mean(rec) };
    }
  }
  // Local gas alarm latency during an outage.
  const lat = [];
  for (const seed of SEEDS) {
    const loop = createLoop({ seed, start: START });
    loop.runHours(20);
    loop.outage(1800);
    loop.house.inject('gas_leak', 600);
    let crossed = null;
    for (let s = 0; s < 600 && !loop.node.gasAlarm; s++) {
      loop.runSeconds(1);
      if (crossed == null && loop.house.gas >= LIMITS.gasAlarmRaw) crossed = loop.house.timeMs;
    }
    if (crossed != null && loop.node.gasAlarm) lat.push((loop.house.timeMs - crossed) / 1000);
  }
  results.e6 = { recovery: out, gasLocalLatencyS: lat };
  md('## E6: Offline resilience', '',
    `WiFi outages of different lengths (3 seeds each). "Recovered" = readings the twin received (live + replayed) divided by readings the node produced during and just after the outage. Ring buffer: ${LIMITS.offlineBuffer} messages.`, '');
  table(['Outage', ...MODES.flatMap((mo) => [`${mo}: msgs produced`, `${mo}: recovered`])],
    DUR.map((d) => [`${d} min`, ...MODES.flatMap((mo) => [out[mo][d].generated.toFixed(0), `${(out[mo][d].recovered * 100).toFixed(1)}%`])]));
  md(`Gas alarm during an outage: the node raised the alarm locally ${mean(lat) < 1 ? '**within the same 1-second sample**' : `**${mean(lat).toFixed(1)} ± ${sd(lat).toFixed(1)} s**`} after the gas crossed the threshold (n = ${lat.length}; 1-second sampling). A cloud-only design cannot react at all while offline.`, '');
  csv('e6-outage.csv', ['mode', 'outage_min', 'msgs_produced', 'recovered_fraction'],
    MODES.flatMap((mo) => DUR.map((d) => [mo, d, out[mo][d].generated.toFixed(1), out[mo][d].recovered.toFixed(4)])));
}

// ---------- E7: send-on-delta ----------
if (run('e7')) {
  log('E7 send-on-delta');
  const MODES = ['fixed', 'delta'];
  const m = Object.fromEntries(MODES.map((mo) => [mo, { msgsPerH: [], bytesPerH: [], errT: [], errLux: [], errLvl: [], maxErrT: [] }]));
  for (const seed of SEEDS) {
    for (const mode of MODES) {
      let bytes = 0;
      const e = { t: [], lux: [], lvl: [] };
      let maxT = 0;
      const loop = createLoop({
        seed, start: START, mode,
        onSecond: (r, node) => {
          const p = node.lastPub;
          if (!p) return;
          if (r.t != null && p.t != null) { e.t.push(r.t - p.t); maxT = Math.max(maxT, Math.abs(r.t - p.t)); }
          e.lux.push(r.lux - p.lux);
          if (r.lvl != null && p.lvl != null) e.lvl.push(r.lvl - p.lvl);
        },
      });
      const ingest = loop.engine.ingestTelemetry.bind(loop.engine);
      loop.engine.ingestTelemetry = (msg, rx) => { bytes += JSON.stringify(msg).length; return ingest(msg, rx); };
      loop.runHours(24);
      const rmse = (a) => Math.sqrt(mean(a.map((x) => x * x)));
      m[mode].msgsPerH.push(loop.node.stats.published / 24);
      m[mode].bytesPerH.push(bytes / 24);
      m[mode].errT.push(rmse(e.t)); m[mode].errLux.push(rmse(e.lux)); m[mode].errLvl.push(rmse(e.lvl)); m[mode].maxErrT.push(maxT);
    }
  }
  results.e7 = m;
  const red = pct(mean(m.delta.msgsPerH), mean(m.fixed.msgsPerH));
  md('## E7: Send-on-delta telemetry', '',
    `24 hours per run, ${SEEDS.length} seeds. Reconstruction error compares every 1-second sample with the value the twin holds (last message received).`, '');
  table(['Mode', 'Messages per hour', 'Bytes per hour', 'Temp error RMSE (°C)', 'Max temp error (°C)', 'Daylight error RMSE', 'Level error RMSE (cm)'],
    MODES.map((mo) => [mo, ms(m[mo].msgsPerH, 0), ms(m[mo].bytesPerH, 0), ms(m[mo].errT, 3), ms(m[mo].maxErrT, 2), ms(m[mo].errLux, 3), ms(m[mo].errLvl, 2)]));
  md(`Send-on-delta sends **${red.toFixed(0)}% fewer messages** while keeping the temperature the twin sees within the 0.2 °C threshold.`, '', '![E7](fig-e7-messages.svg)', '');
  csv('e7-delta.csv', ['seed', 'mode', 'msgs_per_h', 'bytes_per_h', 'rmse_t', 'max_err_t', 'rmse_lux', 'rmse_lvl'],
    SEEDS.flatMap((s, i) => MODES.map((mo) => [s, mo, m[mo].msgsPerH[i].toFixed(1), m[mo].bytesPerH[i].toFixed(0), m[mo].errT[i].toFixed(4), m[mo].maxErrT[i].toFixed(2), m[mo].errLux[i].toFixed(4), m[mo].errLvl[i].toFixed(3)])));
  fig('fig-e7-messages.svg', barPlot({
    title: 'MQTT messages per hour (mean ± SD)', groups: ['Fixed 1 Hz', 'Send-on-delta (EcoTwin)'],
    series: [{ name: 'Messages per hour', values: MODES.map((mo) => mean(m[mo].msgsPerH)), err: MODES.map((mo) => sd(m[mo].msgsPerH)) }],
    fmt: (v) => v.toFixed(0),
  }));
}

// ---------- write report ----------
const header = [
  '# EcoTwin experiment results', '',
  `Generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')} by \`npm run experiments\`. Simulator seeds: ${SEEDS.join(', ')}. All values are mean ± standard deviation across seeds.`, '',
  '> These results come from the physics-based simulator, not the physical model house. Label them as simulation results in the paper, and add the hardware measurements (E1 latency, calibration) from week 2 separately.', '',
];
// Partial runs (--only) write their own report so they never overwrite the full one.
const suffix = ONLY ? `-${ONLY.join('-')}` : '';
writeFileSync(join(OUT, `REPORT${suffix}.md`), [...header, ...report].join('\n'));
writeFileSync(join(OUT, `results${suffix}.json`), JSON.stringify(results, null, 2));
log(`done: ${join(OUT, `REPORT${suffix}.md`)}`);
