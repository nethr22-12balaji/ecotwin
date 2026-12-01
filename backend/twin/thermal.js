// Grey-box thermal model of the room (F2), identified online by least squares.
//
//   T[k+1] = T[k] + a·(Tout − T) − b·u·(T − Tout) + c·occ + d·lux + e        (one step = 1 minute)
//
//   a  envelope coupling to outdoors      b  fan ventilation effect (u = PWM duty, 0 below stall)
//   c  heat from occupants                d  solar gain (LDR as a proxy)        e  unmodelled offset

export const STEP_S = 60;
export const FAN_STALL = 0.15;
const NAMES = ['a', 'b', 'c', 'd', 'e'];

// Generic starting point before enough data exists. Deliberately not tuned to the simulator.
const PRIOR = [0.01, 0.1, 0.003, 0.01, 0];
const FAN_TERM = 1;
// The fan effect can only be learned from minutes when the fan actually ran. Until there are
// this many, b stays at its current value and only the other terms are fitted.
export const MIN_FAN_SAMPLES = 30;

export function regressors(T, Tout, u, occ, lux) {
  const ue = u >= FAN_STALL ? u : 0;
  return [Tout - T, -ue * (T - Tout), occ, lux, 1];
}

// Solve (XᵀX + λI)θ = Xᵀy by Gaussian elimination with partial pivoting.
export function ridgeSolve(X, y, lambda = 1e-6) {
  const n = X[0].length;
  const A = Array.from({ length: n }, () => new Array(n + 1).fill(0));
  for (let r = 0; r < X.length; r++) {
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) A[i][j] += X[r][i] * X[r][j];
      A[i][n] += X[r][i] * y[r];
    }
  }
  for (let i = 0; i < n; i++) A[i][i] += lambda * X.length;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    if (Math.abs(A[c][c]) < 1e-12) return null;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k <= n; k++) A[r][k] -= f * A[c][k];
    }
  }
  return A.map((row, i) => row[n] / row[i]);
}

export class ThermalModel {
  constructor() {
    this.theta = [...PRIOR];
    this.fitted = false;
    this.samples = 0;
    this.rmse1 = null;   // one-step (1 min) fit error
    this.fittedAt = null;
  }

  get params() {
    return Object.fromEntries(NAMES.map((k, i) => [k, Number(this.theta[i].toPrecision(4))]));
  }

  step(T, Tout, u, occ, lux) {
    const x = regressors(T, Tout, u, occ, lux);
    let dT = 0;
    for (let i = 0; i < x.length; i++) dT += this.theta[i] * x[i];
    return T + dT;
  }

  // Roll the model forward. `inputs(k)` returns {Tout, u, occ, lux} for step k (0-based).
  simulate(T0, steps, inputs) {
    const out = [];
    let T = T0;
    for (let k = 0; k < steps; k++) {
      const { Tout, u, occ, lux } = inputs(k);
      T = this.step(T, Tout, u, occ, lux);
      out.push(T);
    }
    return out;
  }

  // samples: [{T, Tout, u, occ, lux, Tnext}] at 1-minute spacing.
  fit(samples, nowTs = null) {
    if (samples.length < 120) return false;
    const X = samples.map((s) => regressors(s.T, s.Tout, s.u, s.occ, s.lux));
    const y = samples.map((s) => s.Tnext - s.T);
    const fanSamples = samples.filter((s) => s.u >= FAN_STALL).length;

    // Least squares with some terms held at fixed values (fixed: Map index -> value).
    const solveFixed = (fixed) => {
      const free = [0, 1, 2, 3, 4].filter((i) => !fixed.has(i));
      const Xr = X.map((x) => free.map((i) => x[i]));
      const yr = y.map((v, r) => v - [...fixed].reduce((acc, [i, val]) => acc + val * X[r][i], 0));
      const t = ridgeSolve(Xr, yr);
      if (!t) return null;
      const th = [];
      for (let i = 0; i < 5; i++) th[i] = fixed.has(i) ? fixed.get(i) : t[free.indexOf(i)];
      return th;
    };

    const fixed = new Map();
    if (fanSamples < MIN_FAN_SAMPLES) fixed.set(FAN_TERM, this.theta[FAN_TERM]);
    let theta = solveFixed(fixed);
    // Occupants and sun can only add heat: a negative c or d is clamped to 0 and the rest refitted.
    for (const i of [2, 3]) {
      if (theta && theta[i] < 0) { fixed.set(i, 0); theta = solveFixed(fixed); }
    }
    this.fanSamples = fanSamples;
    // Reject physically impossible fits: heat must flow toward outdoors, the fan cannot add heat.
    if (!theta || theta[0] <= 0 || theta[1] < 0 || theta.some((v) => !Number.isFinite(v))) return false;
    this.theta = theta;
    this.fitted = true;
    this.samples = samples.length;
    this.fittedAt = nowTs;
    let se = 0;
    for (let r = 0; r < X.length; r++) {
      let p = 0;
      for (let i = 0; i < theta.length; i++) p += theta[i] * X[r][i];
      se += (p - y[r]) ** 2;
    }
    this.rmse1 = Math.sqrt(se / X.length);
    return true;
  }
}
