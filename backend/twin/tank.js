// Water-tank twin (F4): level estimate, fill/drain rate, time-to-full/empty, dry-run detection.

import { LIMITS } from '../../shared/contract.js';

export class TankTwin {
  constructor({ rateWindowS = 300, dryRunAfterS = 60, dryRunMinRate = 0.01 } = {}) {
    Object.assign(this, { rateWindowS, dryRunAfterS, dryRunMinRate });
    this.points = [];          // [{ts, lvl}] accepted readings
    this.pumpOnSince = null;
    this.learnedFill = null;   // cm/s while pumping, learned from data
    this.dryRun = false;
  }

  // Least-squares slope of level over the recent window, cm per second.
  rate(sinceTs = null) {
    const pts = sinceTs == null ? this.points : this.points.filter((p) => p.ts >= sinceTs);
    if (pts.length < 4) return null;
    const t0 = pts[0].ts;
    const n = pts.length;
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (const p of pts) {
      const x = (p.ts - t0) / 1000;
      sx += x; sy += p.lvl; sxx += x * x; sxy += x * p.lvl;
    }
    const den = n * sxx - sx * sx;
    if (den <= 0) return null;
    return (n * sxy - sx * sy) / den;
  }

  update(ts, lvl, pumpOn) {
    const events = [];
    if (lvl != null) {
      this.points.push({ ts, lvl });
      while (this.points.length && this.points[0].ts < ts - this.rateWindowS * 1000) this.points.shift();
    }

    if (pumpOn && this.pumpOnSince == null) this.pumpOnSince = ts;
    if (!pumpOn) { this.pumpOnSince = null; this.dryRun = false; }

    if (pumpOn && this.pumpOnSince != null && ts - this.pumpOnSince >= this.dryRunAfterS * 1000) {
      const r = this.rate(this.pumpOnSince + 10_000);
      if (r != null) {
        if (r < this.dryRunMinRate && !this.dryRun) {
          this.dryRun = true;
          events.push({ type: 'pump_dry_run', rateCmPerMin: Number((r * 60).toFixed(2)) });
        } else if (r >= this.dryRunMinRate) {
          this.learnedFill = this.learnedFill == null ? r : 0.9 * this.learnedFill + 0.1 * r;
        }
      }
    }
    return events;
  }

  summary() {
    const last = this.points.at(-1);
    const level = last?.lvl ?? null;
    const r = this.rate();
    const pct = level == null ? null : Math.max(0, Math.min(100, (level / LIMITS.tankHeightCm) * 100));
    let minutesToFull = null;
    let minutesToEmpty = null;
    if (r != null && level != null) {
      if (r > 0.002) minutesToFull = Math.max(0, (0.9 * LIMITS.tankHeightCm - level) / r / 60);
      if (r < -0.0005) minutesToEmpty = Math.max(0, level / -r / 60);
    }
    return {
      levelCm: level,
      pct: pct == null ? null : Number(pct.toFixed(1)),
      rateCmPerMin: r == null ? null : Number((r * 60).toFixed(3)),
      minutesToFull: minutesToFull == null ? null : Math.round(minutesToFull),
      minutesToEmpty: minutesToEmpty == null ? null : Math.round(minutesToEmpty),
      learnedFillCmPerMin: this.learnedFill == null ? null : Number((this.learnedFill * 60).toFixed(2)),
      dryRun: this.dryRun,
    };
  }
}
