import { test } from 'node:test';
import assert from 'node:assert/strict';
import { House } from '../simulator/house.js';
import { createRng } from '../simulator/rng.js';
import { validateTelemetry } from '../shared/contract.js';

const START = new Date('2026-12-01T14:00:00').getTime();
const idle = { fan: 0, pump: 0, light1: 0, light2: 0, buzzer: 0 };
const run = (house, act, seconds) => { for (let i = 0; i < seconds; i++) house.step(act); };

test('same seed gives identical runs', () => {
  const a = new House({ rng: createRng(7), startMs: START });
  const b = new House({ rng: createRng(7), startMs: START });
  run(a, idle, 3600); run(b, idle, 3600);
  assert.deepEqual(a.truth(), b.truth());
});

test('fan cools a room that is warmer than outdoors', () => {
  const still = new House({ rng: createRng(1), startMs: START, initial: { T: 34 } });
  const fan = new House({ rng: createRng(1), startMs: START, initial: { T: 34 } });
  run(still, idle, 900);
  run(fan, { ...idle, fan: 1 }, 900);
  assert.ok(fan.T < still.T - 1, `fan ${fan.T} vs still ${still.T}`);
});

test('fan below stall duty does nothing', () => {
  const a = new House({ rng: createRng(1), startMs: START, initial: { T: 34 } });
  const b = new House({ rng: createRng(1), startMs: START, initial: { T: 34 } });
  run(a, idle, 600);
  run(b, { ...idle, fan: 0.1 }, 600);
  assert.equal(a.T, b.T);
});

test('pump fills the tank; dry-run fault stops it', () => {
  const h = new House({ rng: createRng(3), startMs: START, initial: { level: 5 } });
  h.present = false;
  run(h, { ...idle, pump: 1 }, 60);
  assert.ok(h.level > 8);
  const dry = new House({ rng: createRng(3), startMs: START, initial: { level: 5 } });
  dry.present = false;
  dry.inject('pump_dry', 120);
  run(dry, { ...idle, pump: 1 }, 60);
  assert.ok(dry.level <= 5);
});

test('heat test raises temperature', () => {
  const h = new House({ rng: createRng(2), startMs: START });
  const t0 = h.T;
  h.inject('heat', 300);
  run(h, idle, 300);
  assert.ok(h.T > t0 + 2);
});

test('sensor faults show up in readings and expire', () => {
  const h = new House({ rng: createRng(4), startMs: START });
  h.inject('dht_nan', 10);
  run(h, idle, 2);
  assert.equal(h.sense(idle).t, null);
  run(h, idle, 12);
  assert.equal(h.activeFaults().length, 0);
  run(h, idle, 2);
  assert.notEqual(h.sense(idle).t, null);
});

test('stuck sensor repeats its value while the room changes', () => {
  const h = new House({ rng: createRng(5), startMs: START });
  run(h, idle, 2);
  h.sense(idle);
  h.inject('dht_stuck', 600);
  h.inject('heat', 600);
  run(h, idle, 2);
  const first = h.sense(idle).t;
  run(h, idle, 300);
  assert.equal(h.sense(idle).t, first);
});

test('readings always satisfy the contract over a simulated day', () => {
  const h = new House({ rng: createRng(9), startMs: START });
  h.inject('ultra_noise', 86400);
  for (let i = 0; i < 86400; i += 60) {
    run(h, idle, 60);
    const r = h.sense(idle);
    const errs = validateTelemetry({ ts: h.timeMs, seq: i, ...r, act: idle });
    assert.deepEqual(errs, [], `at step ${i}: ${errs}`);
  }
});
