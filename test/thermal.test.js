import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ThermalModel, ridgeSolve, MIN_FAN_SAMPLES } from '../backend/twin/thermal.js';
import { createRng } from '../simulator/rng.js';

// Synthetic data from known parameters, with a little noise.
function synth(theta, n, { fanEvery = 5, seed = 1 } = {}) {
  const rng = createRng(seed);
  const m = new ThermalModel();
  m.theta = theta;
  const out = [];
  let T = 28;
  for (let k = 0; k < n; k++) {
    const Tout = 26 + 3 * Math.sin(k / 200);
    const u = k % fanEvery === 0 ? 0.6 : 0;
    const occ = k % 7 < 4 ? 1 : 0;
    const lux = Math.max(0, Math.sin(k / 300));
    const Tnext = m.step(T, Tout, u, occ, lux) + rng.normal(0, 0.005);
    out.push({ T, Tout, u, occ, lux, Tnext });
    T = Tnext;
  }
  return out;
}

test('ridgeSolve recovers a linear system', () => {
  const X = [[1, 0], [0, 1], [1, 1], [2, 1]];
  const y = X.map(([a, b]) => 3 * a - 2 * b);
  const t = ridgeSolve(X, y, 0);
  assert.ok(Math.abs(t[0] - 3) < 1e-9 && Math.abs(t[1] + 2) < 1e-9);
});

test('fit recovers known parameters', () => {
  const truth = [0.02, 0.2, 0.006, 0.01, 0.005];
  const m = new ThermalModel();
  assert.ok(m.fit(synth(truth, 2000)));
  truth.forEach((v, i) => assert.ok(Math.abs(m.theta[i] - v) < 0.25 * Math.abs(v) + 0.002, `theta[${i}] ${m.theta[i]} vs ${v}`));
});

test('fan term stays at its prior until the fan has run enough', () => {
  const m = new ThermalModel();
  const prior = m.theta[1];
  const data = synth([0.02, 0.2, 0.006, 0.01, 0], 600, { fanEvery: 10_000 });
  assert.ok(data.filter((s) => s.u > 0).length < MIN_FAN_SAMPLES);
  m.fit(data);
  assert.equal(m.theta[1], prior);
});

test('negative occupant or solar gain is clamped to zero', () => {
  const m = new ThermalModel();
  assert.ok(m.fit(synth([0.02, 0.2, 0.006, -0.02, 0], 2000)));
  assert.equal(m.theta[3], 0);
  assert.ok(m.theta[2] >= 0);
});
