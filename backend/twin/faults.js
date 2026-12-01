// Sensor fault detection (F5).
//
// Temperature (DHT22), checked once per minute:
//   1. no_data  - the sensor returns null for 2+ minutes
//   2. stuck    - identical readings for 10+ minutes while the twin expects the room to change
//   3. residual - two-sided CUSUM on (measured − twin prediction). When it fires, absolute humidity
//                 decides the cause: real air keeps its moisture when it heats up, so a jump in the
//                 absolute humidity computed from the sensor's (t, rh) pair means the temperature
//                 reading is wrong (sensor fault). A stable value means the room really changed
//                 (an unmodelled heat source), which is reported as a disturbance, not a fault.
//
// Water level (HC-SR04), checked per reading: Hampel filter rejects echoes far from the recent median.
// Too many rejections in a window marks the sensor as noisy.

import { absoluteHumidity } from '../../shared/physics.js';

export const TEMP_DEFAULTS = {
  k: 0.2,              // CUSUM slack, degC per minute
  h: 2.0,              // CUSUM alarm threshold, degC·min
  ahJumpPct: 6,        // absolute-humidity change that marks a temperature-sensor fault...
  ahNoiseRh: 60,       // ...plus this/RH %, because the DHT22's RH noise matters more in dry air
  stuckMinutes: 10,
  stuckExpectedChange: 0.4,
  noDataMinutes: 2,
  recoverMinutes: 5,
  recoverResidual: 2.0,
};

export class TempFaultDetector {
  constructor(opts = {}) {
    this.o = { ...TEMP_DEFAULTS, ...opts };
    this.reset();
  }

  reset() {
    this.sPos = 0;
    this.sNeg = 0;
    this.nullRun = 0;
    this.sameRun = 0;
    this.sameExpected = 0;
    this.lastT = null;
    this.ahHistory = [];   // [{ts, ah}] while healthy, for the baseline
    this.ahRecent = [];    // last 3 minutes, averaged to tame RH noise
    this.status = 'ok';    // ok | fault
    this.suspect = null;   // residual alarm raised, waiting for humidity evidence
    this.type = null;
    this.since = null;
    this.goodRun = 0;
    this.lastDisturbance = null;
  }

  ahBaseline() {
    if (!this.ahHistory.length) return null;
    const v = this.ahHistory.map((x) => x.ah).sort((a, b) => a - b);
    return v[Math.floor(v.length / 2)];
  }

  // Called once per minute. tPred is the twin's one-minute-ahead prediction (null before it has one).
  update({ ts, t, rh, tPred, expectedChange = 0 }) {
    const o = this.o;
    const out = { residual: null, cusum: Math.max(this.sPos, this.sNeg), ah: null, event: null };

    if (t == null) {
      this.nullRun++;
      this.goodRun = 0;
      if (this.status === 'ok' && this.nullRun >= o.noDataMinutes) return this.raise(ts, 'no_data', out);
      return out;
    }
    this.nullRun = 0;

    const ahNow = rh != null ? absoluteHumidity(t, rh) : null;
    if (ahNow != null) { this.ahRecent.push(ahNow); if (this.ahRecent.length > 3) this.ahRecent.shift(); }
    const ah = ahNow == null ? null : this.ahRecent.reduce((a, b) => a + b, 0) / this.ahRecent.length;
    const ahLimit = o.ahJumpPct + (rh ? o.ahNoiseRh / rh : 0);
    out.ah = ahNow;

    // Stuck: exact repeats while the model says the room should have moved.
    if (this.lastT !== null && t === this.lastT) {
      this.sameRun++;
      this.sameExpected += expectedChange;
    } else {
      this.sameRun = 0;
      this.sameExpected = 0;
    }
    this.lastT = t;

    if (tPred == null) return out;
    const r = t - tPred;
    out.residual = r;

    if (this.status === 'fault') {
      // Recover after several consecutive plausible minutes. The twin has been running open loop
      // during the fault, so its prediction may have wandered: humidity consistency is the main
      // test, with only a loose bound on the residual.
      const base = this.ahBaseline();
      const ahOk = ah == null || base == null || Math.abs(ah - base) / base * 100 < ahLimit;
      const plausible = this.type === 'stuck' ? t !== this.faultValue
        : this.type === 'no_data' ? true
        : Math.abs(r) < o.recoverResidual && ahOk;
      this.goodRun = plausible ? this.goodRun + 1 : 0;
      if (this.goodRun >= o.recoverMinutes) {
        out.event = { type: 'sensor_recovered', sensor: 't', fault: this.type };
        this.status = 'ok';
        this.type = null;
        this.since = null;
        this.sPos = this.sNeg = 0;
        this.sameRun = 0;
        this.sameExpected = 0;
      }
      return out;
    }

    if (this.sameRun >= o.stuckMinutes && Math.abs(this.sameExpected) >= o.stuckExpectedChange) {
      return this.raise(ts, 'stuck', out);
    }

    // After the residual alarm, collect 3 fresh humidity readings before deciding the cause.
    if (this.suspect) {
      if (ahNow != null) this.suspect.ahs.push(ahNow);
      out.suspect = true;
      if (this.suspect.ahs.length < 3 && ts - this.suspect.ts < 5 * 60_000) return out;
      const { ahs, r: r0 } = this.suspect;
      this.suspect = null;
      this.sPos = this.sNeg = 0;
      const base = this.ahBaseline();
      const avg = ahs.length ? ahs.reduce((a, b) => a + b, 0) / ahs.length : null;
      const jump = avg != null && base != null ? Math.abs(avg - base) / base * 100 : 0;
      if (jump >= ahLimit) return this.raise(ts, r0 > 0 ? 'reads_high' : 'reads_low', out, { ahJumpPct: Number(jump.toFixed(1)) });
      out.event = { type: 'disturbance', sensor: 't', residual: Number(r0.toFixed(2)), ahJumpPct: Number(jump.toFixed(1)) };
      this.lastDisturbance = ts;
      out.disturbance = true;
      return out;
    }

    this.sPos = Math.max(0, this.sPos + r - o.k);
    this.sNeg = Math.max(0, this.sNeg - r - o.k);
    out.cusum = Math.max(this.sPos, this.sNeg);

    if (out.cusum > o.h) {
      this.suspect = { ts, r, ahs: ahNow != null ? [ahNow] : [] };
      out.suspect = true;
      return out;
    }

    if (ah != null) {
      this.ahHistory.push({ ts, ah });
      while (this.ahHistory.length && this.ahHistory[0].ts < ts - 60 * 60_000) this.ahHistory.shift();
    }
    return out;
  }

  raise(ts, type, out, extra = {}) {
    this.status = 'fault';
    this.type = type;
    this.since = ts;
    this.faultValue = this.lastT;
    // A slow fault (drift) was already creeping in before detection: forget the last 30 minutes.
    this.ahHistory = this.ahHistory.filter((x) => x.ts < ts - 30 * 60_000);
    this.ahRecent = [];
    this.goodRun = 0;
    out.event = { type: 'sensor_fault', sensor: 't', fault: type, ...extra };
    return out;
  }
}

export class LevelFilter {
  // minDevCm must exceed how far the level moves during the window while pumping (~1.5 cm), or real
  // readings get rejected during a fill.
  constructor({ window = 7, nSigma = 3, minDevCm = 3.0, noisyRate = 0.1, rateWindow = 40 } = {}) {
    Object.assign(this, { window, nSigma, minDevCm, noisyRate, rateWindow });
    this.recent = [];
    this.flags = [];
    this.status = 'ok';
    this.rejected = 0;
  }

  // Returns the accepted level (cm) or null if the reading was rejected / missing.
  update(lvl) {
    let accepted = lvl;
    let rejected = lvl == null;
    if (lvl != null && this.recent.length >= 3) {
      const sorted = [...this.recent].sort((a, b) => a - b);
      const med = sorted[Math.floor(sorted.length / 2)];
      const mad = [...this.recent.map((v) => Math.abs(v - med))].sort((a, b) => a - b)[Math.floor(sorted.length / 2)];
      const limit = Math.max(this.minDevCm, this.nSigma * 1.4826 * mad);
      if (Math.abs(lvl - med) > limit) { rejected = true; accepted = null; this.rejected++; }
    }
    if (accepted != null) {
      this.recent.push(accepted);
      if (this.recent.length > this.window) this.recent.shift();
    }
    this.flags.push(rejected ? 1 : 0);
    if (this.flags.length > this.rateWindow) this.flags.shift();
    const rate = this.flags.reduce((a, b) => a + b, 0) / this.flags.length;

    let event = null;
    if (this.status === 'ok' && this.flags.length >= 10 && rate >= this.noisyRate) {
      this.status = 'noisy';
      event = { type: 'sensor_fault', sensor: 'lvl', fault: 'noisy', rejectRate: Number(rate.toFixed(2)) };
    } else if (this.status === 'noisy' && rate < this.noisyRate / 3) {
      this.status = 'ok';
      event = { type: 'sensor_recovered', sensor: 'lvl', fault: 'noisy' };
    }
    return { level: accepted, event };
  }
}
