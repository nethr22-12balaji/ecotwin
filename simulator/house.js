// Physics model of the miniature house: the "real world" the virtual ESP32 senses.
// Steps in 1-second increments of simulated time. Pure and deterministic for a given seed.

import { LIMITS } from '../shared/contract.js';
import { absoluteHumidity, relativeHumidity } from '../shared/physics.js';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const round = (v, step) => Math.round(v / step) * step;
const r1 = (v) => Number(round(v, 0.1).toFixed(1));
const r2 = (v) => Number(round(v, 0.01).toFixed(2));

// Chance someone is home, by hour of day (index 0..23).
const P_HOME = [
  0.97, 0.97, 0.97, 0.97, 0.97, 0.97, 0.9, 0.9, 0.85, 0.3, 0.25, 0.25,
  0.3, 0.3, 0.25, 0.25, 0.4, 0.85, 0.9, 0.9, 0.9, 0.9, 0.95, 0.97,
];

export const FAULTS = {
  dht_stuck: 'DHT22 keeps reporting its last value',
  dht_nan: 'DHT22 read fails (t and rh become null)',
  dht_drift: 'DHT22 temperature drifts upward (param rate, degC per hour, default 3)',
  dht_bias: 'DHT22 temperature offset (param offset, degC, default 3)',
  ultra_noise: 'HC-SR04 returns random echoes 20% of the time',
  pump_dry: 'Pump runs but moves no water (dry run)',
  gas_leak: 'Gas concentration ramps up',
  heat: 'Heat source in the room (hair dryer / lamp test)',
};

export class House {
  constructor({ rng, startMs = Date.now(), initial = {} }) {
    this.rng = rng;
    this.timeMs = startMs;
    this.T = initial.T ?? 28;
    // Moisture is tracked as absolute humidity, so RH reacts instantly to temperature like real air.
    this.ah = absoluteHumidity(this.T, initial.rh ?? 62);
    this.level = initial.level ?? 12; // cm of water
    this.gas = 380;
    this.cloud = 0.85;
    this.present = true;
    this.usageLeftS = 0;
    this.pirHoldS = 0;
    this.overflowS = 0;
    this.faults = new Map(); // name -> { untilMs, params, state }
    this.lastDht = null;     // DHT22 only refreshes every 2 s
  }

  // Everything needed to resume this house elsewhere (e.g. after a warm-up in another process).
  snapshot() {
    const { rng, faults, ...fields } = this;
    return { ...fields, faults: [...faults.entries()], rng: rng.getState() };
  }

  static restore(snap, rng) {
    const house = new House({ rng, startMs: snap.timeMs });
    const { faults, rng: rngState, ...fields } = snap;
    Object.assign(house, fields);
    house.faults = new Map(faults);
    rng.setState(rngState);
    return house;
  }

  hour() {
    const d = new Date(this.timeMs);
    return d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600;
  }

  outdoorT(h = this.hour()) {
    return 27 + 4 * Math.sin((2 * Math.PI * (h - 9)) / 24); // ~23 degC at 3am, ~31 degC at 3pm
  }

  daylight(h = this.hour()) {
    return h >= 6 && h <= 18 ? Math.sin((Math.PI * (h - 6)) / 12) : 0;
  }

  rhTrue() {
    return clamp(relativeHumidity(this.T, this.ah), 5, 100);
  }

  asleep() {
    const h = this.hour();
    return this.present && (h < 6 || h >= 23);
  }

  inject(name, durationS, params = {}) {
    if (!FAULTS[name]) throw new Error(`unknown fault "${name}"`);
    this.faults.set(name, { untilMs: this.timeMs + durationS * 1000, params, state: {} });
  }

  clearFaults() {
    this.faults.clear();
  }

  activeFaults() {
    return [...this.faults.keys()];
  }

  step(act, dt = 1) {
    const { rng } = this;
    const h = this.hour();

    // Occupancy: two-state Markov chain whose steady state matches P_HOME for this hour.
    const p = P_HOME[Math.floor(h)];
    const tau = 1800;
    if (this.present && rng.next() < ((1 - p) / tau) * dt) this.present = false;
    else if (!this.present && rng.next() < (p / tau) * dt) this.present = true;

    // PIR (HC-SR501 style): motion retriggers a 4 s high pulse.
    const motionRate = this.present ? (this.asleep() ? 0.002 : 0.25) : 0;
    if (rng.next() < motionRate * dt) this.pirHoldS = 4;
    else this.pirHoldS = Math.max(0, this.pirHoldS - dt);

    // Clouds drift slowly.
    this.cloud = clamp(this.cloud + rng.normal(0, 0.003) * dt, 0.35, 1);

    // Thermal: first-order RC room coupled to outdoors, with people, sun, heater and fan.
    const Tout = this.outdoorT(h);
    const fanU = act.fan >= 0.15 ? act.fan : 0; // small DC fans stall below ~15% duty
    const people = this.present ? (this.asleep() ? 0.15 : 0.4) / 3600 : 0;
    const solar = (this.daylight(h) * this.cloud * 1.5) / 3600; // roof and walls absorb sun
    // A hair dryer / lamp: strong at first, saturating about 12 degC above outdoors.
    const heater = this.faults.has('heat') ? Math.max(0, 0.008 * (1 - (this.T - Tout) / 12)) : 0;
    const envelope = (Tout - this.T) / 7200; // thermal mass: ~2 h time constant
    const ventilation = (fanU * (this.T - Tout)) / 400;
    this.T += (envelope + people + solar + heater - ventilation) * dt;

    const ahOutdoor = 17.5 + 1.0 * Math.sin((2 * Math.PI * (h - 14)) / 24);
    const breathing = this.present ? 0.4 / 3600 : 0;
    this.ah += ((ahOutdoor - this.ah) / 3600 + breathing) * dt + rng.normal(0, 0.002);

    // Water tank: household use drains it, the pump fills it.
    if (this.usageLeftS > 0) {
      this.level -= 0.04 * dt;
      this.usageLeftS -= dt;
    } else if (this.present && !this.asleep() && rng.next() < dt / 900) {
      this.usageLeftS = rng.uniform(30, 120);
    }
    if (act.pump === 1 && !this.faults.has('pump_dry')) this.level += 0.06 * dt;
    if (this.level > LIMITS.tankHeightCm) {
      this.overflowS += dt;
      this.level = LIMITS.tankHeightCm;
    }
    this.level = Math.max(0, this.level);

    // Gas: background plus an optional leak ramp.
    const leaking = this.faults.has('gas_leak');
    this.gas = leaking ? Math.min(2600, this.gas + 30 * dt) : Math.max(380, this.gas - 20 * dt);

    // Drift accumulates while the fault is active.
    const drift = this.faults.get('dht_drift');
    if (drift) drift.state.offset = (drift.state.offset ?? 0) + ((drift.params.rate ?? 3) / 3600) * dt;

    this.timeMs += dt * 1000;
    for (const [name, f] of this.faults) if (this.timeMs >= f.untilMs) this.faults.delete(name);
  }

  // What the ESP32's sensors would read right now, including sensor faults.
  sense(act) {
    const { rng } = this;

    const nowS = Math.floor(this.timeMs / 1000);
    if (!this.lastDht || nowS % 2 === 0) {
      let t = this.T + rng.normal(0, 0.08);
      let rh = this.rhTrue() + rng.normal(0, 0.4);
      const bias = this.faults.get('dht_bias');
      if (bias) t += bias.params.offset ?? 3;
      const drift = this.faults.get('dht_drift');
      if (drift) t += drift.state.offset ?? 0;
      const stuck = this.faults.get('dht_stuck');
      if (stuck) {
        stuck.state.hold ??= this.lastDht ?? { t: r1(t), rh: r1(rh) };
        this.lastDht = stuck.state.hold;
      } else if (this.faults.has('dht_nan')) {
        this.lastDht = { t: null, rh: null };
      } else {
        this.lastDht = { t: r1(t), rh: r1(clamp(rh, 0, 100)) };
      }
    }

    const light = Math.max(act.light1, act.light2);
    const lux = r2(clamp(this.daylight() * this.cloud * 0.9 + 0.12 * light + rng.normal(0, 0.01), 0, 1));

    // HC-SR04 measures distance from above; the firmware converts it to water level.
    let distance = LIMITS.tankSensorCm - this.level + rng.normal(0, 0.25);
    if (this.faults.has('ultra_noise') && rng.next() < 0.2) distance = rng.uniform(2, 400);
    const lvl = distance < 2 || distance > LIMITS.tankSensorCm + 5 ? null : r1(LIMITS.tankSensorCm - distance);

    const gas = Math.round(clamp(this.gas + rng.normal(0, 12), 0, 4095));

    const fanU = act.fan >= 0.15 ? act.fan : 0;
    const p_mw = Math.round(
      450 + 750 +                     // ESP32 + MQ-2 heater
      1500 * fanU ** 3 +              // fan power ~ speed^3
      act.pump * (1200 + 350) +       // pump + relay coil
      60 * (act.light1 + act.light2) +
      100 * act.buzzer +
      rng.normal(0, 20),
    );

    // WiFi signal strength, a slow deterministic wobble (no random draw, so seeded runs are unchanged).
    const rssi = Math.round(-58 + 4 * Math.sin(this.timeMs / 600_000));
    return { ...this.lastDht, lux, gas, lvl, pir: this.pirHoldS > 0 ? 1 : 0, p_mw: Math.max(0, p_mw), rssi };
  }

  // Ground truth for scoring experiments. Never visible to the twin in a real deployment.
  truth() {
    return {
      ts: this.timeMs,
      t_true: Number(this.T.toFixed(3)),
      t_out: Number(this.outdoorT().toFixed(2)),
      rh_true: Number(this.rhTrue().toFixed(2)),
      ah_true: Number(this.ah.toFixed(3)),
      lvl_true: Number(this.level.toFixed(2)),
      gas_true: Math.round(this.gas),
      occupied: this.present ? 1 : 0,
      asleep: this.asleep() ? 1 : 0,
      daylight: Number((this.daylight() * this.cloud).toFixed(3)),
      overflow_s: this.overflowS,
      faults: this.activeFaults(),
    };
  }
}
