// The digital twin. Consumes node telemetry/events/acks, keeps the mirrored state, runs the models
// once per simulated minute and issues commands. It has no networking of its own, so the same
// engine runs live (backend/server.js) and headless at high speed (experiments/).

import { EventEmitter } from 'node:events';
import { validateTelemetry, LIMITS } from '../../shared/contract.js';
import { absoluteHumidity } from '../../shared/physics.js';
import { ThermalModel, STEP_S } from './thermal.js';
import { TempFaultDetector, LevelFilter } from './faults.js';
import { TankTwin } from './tank.js';
import { EnergyLedger } from './energy.js';
import {
  DEFAULT_POLICIES, validatePolicies, fanThermostat, fanPredictive,
  lightPhotocell, lightTimer, lightSmart, tankAuto, MPC,
} from './rules.js';

const MIN_MS = STEP_S * 1000;
const OBSERVER_GAIN = 0.15;
const FIT_EVERY_MIN = 30;
const FIT_WINDOW = 48 * 60;
const OCCUPIED_HOLD_MIN = 15;

const pctOf = (v) => `${Math.round(v * 100)}%`;

// Plain-language reasons shown on the dashboard's autopilot panel.
function lightReason(policy, want, occupied, lux, cur) {
  if (policy === 'timer') return want ? 'Evening timer: lights on' : 'Evening timer: lights off';
  if (policy === 'photocell') return want ? 'Dark outside: lights on' : 'Daylight: lights off';
  if (!occupied) return 'No motion for 5 min: lights off';
  if (!want) return `Enough daylight (${pctOf(Math.max(0, lux - 0.12 * cur))}): lights off`;
  return `Motion, daylight ${pctOf(Math.max(0, lux - 0.12 * cur))}: dimmed to ${pctOf(want)}`;
}

function fanReason(p, u, occ, tNow, prediction, plan) {
  if (p.fan === 'off') return 'Fan policy is off';
  if (p.fan === 'thermostat') return `Thermostat: room at ${tNow.toFixed(1)} °C`;
  if (!occ) return 'Room is empty: fan off';
  const peakNoFan = prediction?.noFan ? Math.max(...prediction.noFan) : null;
  if (u === 0) {
    return peakNoFan != null && peakNoFan > p.tMax
      ? `Forecast ${peakNoFan.toFixed(1)} °C, but the fan would barely help`
      : `Forecast stays under ${p.tMax} °C: fan off`;
  }
  const peak = plan?.plan ? Math.max(...plan.plan) : null;
  return peakNoFan != null && peak != null
    ? `Forecast ${peakNoFan.toFixed(1)} °C without fan: ${pctOf(u)} holds ${peak.toFixed(1)} °C`
    : `Fan set to ${pctOf(u)}`;
}

export class TwinEngine extends EventEmitter {
  constructor({ store = null, sendCommand = () => {}, policies = {}, now = Date.now, control = true } = {}) {
    super();
    this.store = store;
    this.sendCommand = sendCommand;
    this.now = now;
    this.control = control;
    this.policies = { ...DEFAULT_POLICIES, ...policies };

    this.model = new ThermalModel();
    this.tempFaults = new TempFaultDetector();
    this.levelFilter = new LevelFilter();
    this.tank = new TankTwin();
    this.energy = new EnergyLedger();

    this.latest = null;
    this.minute = null;
    this.outdoor = { t: null, ts: null, source: null };
    this.tEst = null;        // observer estimate of room temperature
    this.prev = null;        // inputs held over the previous minute
    this.fitBuf = [];
    this.lastFitMinute = null;
    this.prediction = null;
    this.lastMotionTs = null;
    this.gasAlarm = false;
    this.node = { status: 'unknown', statusRx: null, lastRx: null, onlineSince: null };
    this.seen = {};          // field -> ts of the last non-null reading (sensor health)
    this.decisions = [];     // the twin's recent commands, with the reason for each
    this.savings = null;     // estimated savings vs baseline rules (set by the server)
    this.counts = { telemetry: 0, replayed: 0, invalid: 0, lost: 0, events: 0 };
    this.maxSeq = -1;
    this.pending = new Map();
    this.lastCommanded = {};
    this.latencies = [];
    this.cmdCounter = 0;
    this.alerts = [];
    this.comfort = { occupiedMin: 0, violationDegMin: 0 };
  }

  // ---------- inputs ----------

  ingestTelemetry(msg, rxMs = this.now()) {
    const errors = validateTelemetry(msg);
    if (errors.length) { this.counts.invalid++; return { ok: false, errors }; }
    this.store?.insertTelemetry(msg, rxMs);
    this.node.lastRx = rxMs;
    if (msg.replay) this.counts.replayed++;
    this.counts.telemetry++;
    if (msg.seq > this.maxSeq + 1 && this.maxSeq >= 0) this.counts.lost += msg.seq - this.maxSeq - 1;
    // A gap filled later by a replayed message was not really lost.
    if (msg.seq < this.maxSeq && msg.replay && this.counts.lost > 0) this.counts.lost--;
    this.maxSeq = Math.max(this.maxSeq, msg.seq);

    if (this.latest && msg.ts < this.latest.ts) return { ok: true, stale: true };

    const m = Math.floor(msg.ts / MIN_MS);
    if (this.minute == null || !this.latest) {
      this.minute = m;
    } else if (m - this.minute > 180) {
      this.prev = null;          // long gap: restart the minute chain
      this.minute = m;
    } else {
      while (this.minute < m) { this.onMinute(this.minute, Boolean(msg.replay)); this.minute++; }
    }

    this.latest = msg;
    for (const f of ['t', 'rh', 'lux', 'gas', 'lvl', 'pir', 'p_mw']) if (msg[f] != null) this.seen[f] = msg.ts;
    if (msg.pir) this.lastMotionTs = msg.ts;

    const { level, event } = this.levelFilter.update(msg.lvl);
    if (event) this.alert(msg.ts, event.type === 'sensor_fault' ? 'warn' : 'info', event, 'Water-level sensor');
    for (const ev of this.tank.update(msg.ts, level, msg.act.pump === 1)) {
      this.alert(msg.ts, 'warn', ev, 'Pump is running but the tank is not filling (dry run)');
    }
    this.energy.update(msg.ts, msg.p_mw, msg.act);

    if (this.control && !msg.replay) this.fastRules(msg);
    this.emit('telemetry', msg);
    return { ok: true };
  }

  ingestEvent(ev, rxMs = this.now()) {
    this.counts.events++;
    this.store?.insertEvent(ev, rxMs, 'node');
    if (ev.type === 'boot') this.maxSeq = -1;
    if (ev.type === 'gas_alarm') { this.gasAlarm = true; this.alert(ev.ts, 'critical', ev, `Gas detected (${ev.value}). Node sounded the alarm and started the fan`, false); }
    if (ev.type === 'gas_clear') { this.gasAlarm = false; this.alert(ev.ts, 'info', ev, 'Gas level back to normal', false); }
    if (ev.type === 'pump_cutoff') this.alert(ev.ts, 'warn', ev, 'Node cut the pump at 95% (safety limit)', false);
    if (ev.type === 'buffer_overflow') this.alert(ev.ts, 'warn', ev, 'Node offline buffer overflowed; some readings lost', false);
    this.emit('event', ev);
  }

  ingestAck(ack, rxMs = this.now()) {
    const p = this.pending.get(ack.id);
    if (!p) return;
    this.pending.delete(ack.id);
    const latencyMs = rxMs - p.ts;
    this.latencies.push(latencyMs);
    if (this.latencies.length > 1000) this.latencies.shift();
    this.store?.ackCommand(ack.id, rxMs, ack.ok, ack.reason ?? null);
    if (!ack.ok && ack.reason !== 'gas_alarm_override') {
      this.alert(ack.ts ?? this.latest?.ts, 'warn', { type: 'cmd_rejected', ...ack }, `Node rejected ${ack.dev}=${ack.val}: ${ack.reason}`);
    }
    this.emit('ack', { ...ack, latencyMs });
  }

  setStatus(status, rxMs = this.now()) {
    const changed = status !== this.node.status;
    const wasOffline = this.node.status === 'offline';
    this.node.status = status;
    this.node.statusRx = rxMs;
    if (changed) this.node.onlineSince = status === 'online' ? rxMs : null;
    if (changed && this.node.statusRx) {
      const ts = this.latest?.ts ?? rxMs;
      if (status === 'offline') this.alert(ts, 'warn', { type: 'node_offline' }, 'Node went offline. It keeps running local safety rules and buffers readings');
      if (status === 'online' && wasOffline) this.alert(ts, 'info', { type: 'node_online' }, 'Node back online');
    }
    this.emit('status', status);
  }

  setOutdoor(t, ts, source) {
    this.outdoor = { t, ts, source };
  }

  setPolicies(p) {
    const errors = validatePolicies(p);
    if (errors.length) return { ok: false, errors };
    this.policies = { ...this.policies, ...p };
    this.emit('policies', this.policies);
    return { ok: true, policies: this.policies };
  }

  // A command from the dashboard. Switches that device group to manual so automation leaves it alone.
  manual(dev, val) {
    const group = dev === 'fan' ? 'fan' : dev.startsWith('light') ? 'light' : dev === 'pump' ? 'tank' : null;
    if (group && this.policies[group] !== 'manual') this.setPolicies({ [group]: 'manual' });
    return this.command(dev, val, 'user', true, 'Set from the dashboard');
  }

  // ---------- helpers ----------

  occupied(ts, holdMin) {
    return this.lastMotionTs != null && ts - this.lastMotionTs <= holdMin * 60_000;
  }

  tempHealthy() {
    return this.tempFaults.status === 'ok';
  }

  // Best temperature right now: the sensor when healthy, otherwise the twin (virtual sensor).
  tBest() {
    if (this.tempHealthy() && this.latest?.t != null) return this.latest.t;
    return this.tEst;
  }

  outdoorAt() {
    return this.outdoor.t ?? this.tBest();
  }

  command(dev, val, source, force = false, reason = '') {
    const nowWall = this.now();
    const last = this.lastCommanded[dev];
    if (!force) {
      if (this.latest?.act?.[dev] === val) return null;
      if (last && last.val === val && nowWall - last.at < 15_000) return null;
    }
    const cmd = { id: `${source[0]}${(++this.cmdCounter).toString(36)}`, dev, val, ts: nowWall };
    this.pending.set(cmd.id, cmd);
    this.lastCommanded[dev] = { val, at: nowWall };
    this.store?.insertCommand(cmd, source, this.latest?.ts ?? null);
    this.sendCommand(cmd);
    this.decisions.unshift({ ts: this.latest?.ts ?? nowWall, dev, val, source, reason });
    if (this.decisions.length > 30) this.decisions.pop();
    this.emit('command', { ...cmd, source, reason });
    return cmd;
  }

  alert(ts, level, ev, text, store = true) {
    const a = { ts, level, type: ev.type, text: text ?? ev.type, data: ev };
    this.alerts.unshift(a);
    if (this.alerts.length > 50) this.alerts.pop();
    if (store) this.store?.insertEvent({ ts, ...ev }, this.now(), 'twin');
    this.emit('alert', a);
  }

  // ---------- rules that react to every message (lights, pump) ----------

  fastRules(msg) {
    const p = this.policies;
    const ts = msg.ts;
    const occupied = this.occupied(ts, p.lightHoldMin);
    const hour = new Date(ts).getHours() + new Date(ts).getMinutes() / 60;

    if (p.light !== 'manual') {
      for (const dev of ['light1', 'light2']) {
        const cur = msg.act[dev];
        let want = 0;
        if (p.light === 'photocell') want = lightPhotocell({ lux: msg.lux, currentLevel: cur });
        if (p.light === 'timer') want = lightTimer({ hour });
        if (p.light === 'smart') want = lightSmart({ lux: msg.lux, currentLevel: cur, occupied, target: p.lightTarget });
        if (want !== cur) this.command(dev, want, 'auto', false, lightReason(p.light, want, occupied, msg.lux, cur));
      }
    }

    if (p.tank === 'auto') {
      const s = this.tank.summary();
      const want = tankAuto({ pct: s.pct, pumpOn: msg.act.pump === 1, low: p.tankLowPct, high: p.tankHighPct, dryRun: s.dryRun });
      if (want !== msg.act.pump) {
        const why = s.dryRun ? 'Dry run detected: pump stopped' : want ? `Tank at ${Math.round(s.pct ?? 0)}%: refilling` : `Tank at ${Math.round(s.pct ?? 0)}%: full`;
        this.command('pump', want, 'auto', false, why);
      }
    }
  }

  // ---------- the once-a-minute twin step ----------

  onMinute(minuteIdx, replay) {
    const L = this.latest;
    const ts = (minuteIdx + 1) * MIN_MS;
    const p = this.policies;
    const u = L.act.fan;
    const occ = this.occupied(ts, OCCUPIED_HOLD_MIN) ? 1 : 0;
    const tOut = this.outdoorAt();

    // 1. What did the twin expect this minute?
    const tPred = this.tEst != null && this.prev && this.prev.Tout != null
      ? this.model.step(this.tEst, this.prev.Tout, this.prev.u, this.prev.occ, this.prev.lux)
      : null;
    const expectedChange = tPred != null ? tPred - this.tEst : 0;

    // 2. Check the sensor against it.
    const fd = this.tempFaults.update({ ts, t: L.t, rh: L.rh, tPred, expectedChange });
    const quietDisturbance = fd.event?.type === 'disturbance' && this.lastDisturbanceAlert != null && ts - this.lastDisturbanceAlert < 30 * MIN_MS;
    if (fd.event?.type === 'disturbance' && !quietDisturbance) this.lastDisturbanceAlert = ts;
    if (fd.event && !quietDisturbance) {
      const e = fd.event;
      const text = e.type === 'sensor_fault'
        ? `Temperature sensor fault (${e.fault}). The twin's estimate now replaces the reading`
        : e.type === 'sensor_recovered' ? 'Temperature sensor readings are plausible again'
        : `Room temperature changed unexpectedly (${e.residual > 0 ? '+' : ''}${e.residual} °C) but humidity agrees, so it is real: a heat source?`;
      this.alert(ts, e.type === 'sensor_fault' ? 'warn' : 'info', e, text);
    }
    const healthy = this.tempHealthy();

    // 3. Update the twin's estimate (observer when healthy, open loop when the sensor is faulty).
    if (healthy && L.t != null) {
      this.tEst = tPred == null || fd.disturbance ? L.t : tPred + OBSERVER_GAIN * (L.t - tPred);
    } else if (tPred != null) {
      this.tEst = tPred;
    }

    // 4. Learn: store this transition and refit every 30 minutes.
    const usable = healthy && L.t != null && !fd.disturbance && this.tempFaults.lastDisturbance !== ts;
    if (this.prev?.valid && usable) {
      this.fitBuf.push({ ...this.prev, Tnext: L.t });
      if (this.fitBuf.length > FIT_WINDOW) this.fitBuf.shift();
    }
    this.prev = { T: L.t, Tout: tOut, u, occ, lux: L.lux, valid: usable && tOut != null };
    if (this.lastFitMinute == null || minuteIdx - this.lastFitMinute >= FIT_EVERY_MIN) {
      this.lastFitMinute = minuteIdx;
      this.model.fit(this.fitBuf, ts);
    }

    // 5. Predict the next 15 minutes.
    const tNow = this.tBest();
    const inputs = () => ({ Tout: tOut, occ, lux: L.lux });
    let planU = u;
    let fanPlan = null;
    if (tNow != null && tOut != null) {
      const keep = this.model.simulate(tNow, MPC.horizon, (k) => ({ ...inputs(k), u }));
      const noFan = this.model.simulate(tNow, MPC.horizon, (k) => ({ ...inputs(k), u: 0 }));
      this.prediction = { ts, u, horizon: keep, noFan };
    }

    // 6. Decide the fan.
    if (this.control && !replay && !this.gasAlarm && tNow != null) {
      if (p.fan === 'off') planU = 0;
      if (p.fan === 'thermostat') planU = fanThermostat({ tNow, occupied: occ === 1, currentU: u, tMax: p.tMax });
      if (p.fan === 'predictive' && tOut != null) {
        fanPlan = fanPredictive({ model: this.model, tNow, inputs, occupied: occ === 1, currentU: u, tMax: p.tMax });
        planU = fanPlan.u;
        if (this.prediction) this.prediction.plan = { u: planU, horizon: fanPlan.plan };
      }
      // Minimum dwell: avoid wearing the motor/relay with frequent changes (turning off when the room
      // empties is always allowed).
      const dwellOk = p.fan !== 'predictive' || this.lastFanChange == null || occ === 0
        || ts - this.lastFanChange >= MPC.dwellMin * MIN_MS;
      if (p.fan !== 'manual' && planU !== u && dwellOk) {
        this.command('fan', planU, 'auto', false, fanReason(p, planU, occ, tNow, this.prediction, fanPlan));
        this.lastFanChange = ts;
      }
    }

    // 7. Comfort bookkeeping (uses the twin's best temperature).
    if (occ && tNow != null) {
      this.comfort.occupiedMin++;
      this.comfort.violationDegMin += Math.max(0, tNow - p.tMax);
    }

    const row = {
      ts, t_meas: L.t, t_est: this.tEst, t_best: tNow, t_out: tOut, rh: L.rh,
      ah: L.t != null && L.rh != null ? absoluteHumidity(L.t, L.rh) : null,
      residual: fd.residual, cusum: fd.cusum, t_health: healthy ? 'ok' : this.tempFaults.type,
      pred5: this.prediction?.horizon?.[4] ?? null,
      pred10: this.prediction?.horizon?.[9] ?? null,
      pred15: this.prediction?.horizon?.[14] ?? null,
      occ, occ_light: this.occupied(ts, p.lightHoldMin) ? 1 : 0, lux: L.lux,
      fan: u, light1: L.act.light1, light2: L.act.light2, pump: L.act.pump,
      lvl: this.tank.summary().levelCm, lvl_health: this.levelFilter.status,
      energy_wh: this.energy.summary().measuredWh, fan_policy: p.fan, light_policy: p.light,
      replay: replay ? 1 : 0,
    };
    this.store?.insertTwin(row);
    this.emit('minute', row);
  }

  // ---------- output ----------

  latencyStats() {
    const v = [...this.latencies].sort((a, b) => a - b);
    if (!v.length) return { n: 0 };
    const q = (p) => v[Math.min(v.length - 1, Math.floor(p * v.length))];
    return { n: v.length, mean: Math.round(v.reduce((a, b) => a + b, 0) / v.length), p50: q(0.5), p95: q(0.95), max: v.at(-1) };
  }

  getState() {
    const L = this.latest;
    const s = this.tank.summary();
    return {
      ts: L?.ts ?? null,
      node: { ...this.node, seq: this.maxSeq, gasAlarm: this.gasAlarm, rssi: L?.rssi ?? null },
      seen: this.seen,
      decisions: this.decisions.slice(0, 12),
      learning: { minutes: this.fitBuf.length, needed: 120, fitted: this.model.fitted, fanMinutes: this.model.fanSamples ?? 0 },
      savings: this.savings,
      sensors: L ? {
        t: { value: L.t, best: this.tBest(), est: this.tEst, health: this.tempHealthy() ? 'ok' : this.tempFaults.type, virtual: !this.tempHealthy() },
        rh: { value: L.rh },
        lux: { value: L.lux },
        gas: { value: L.gas, alarmAt: LIMITS.gasAlarmRaw },
        lvl: { value: L.lvl, health: this.levelFilter.status },
        pir: { value: L.pir, lastMotionTs: this.lastMotionTs },
        power: { mw: L.p_mw },
      } : null,
      act: L?.act ?? null,
      occupied: L ? this.occupied(L.ts, this.policies.lightHoldMin) : false,
      outdoor: this.outdoor,
      thermal: {
        params: this.model.params, fitted: this.model.fitted, samples: this.model.samples,
        rmse1: this.model.rmse1, fittedAt: this.model.fittedAt, prediction: this.prediction,
      },
      tank: s,
      energy: this.energy.summary(),
      comfort: this.comfort,
      policies: this.policies,
      alerts: this.alerts.slice(0, 20),
      metrics: { ...this.counts, latency: this.latencyStats(), pendingCommands: this.pending.size },
    };
  }
}
