import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateTelemetry, validateCommand, tankPercent } from '../shared/contract.js';

const good = {
  ts: 1764570000000, seq: 0, t: 28.4, rh: 61.2, lux: 0.42, gas: 401, lvl: 12.3, pir: 1, p_mw: 1250,
  act: { fan: 0.5, pump: 0, light1: 1, light2: 0, buzzer: 0 },
};

test('valid telemetry passes', () => {
  assert.deepEqual(validateTelemetry(good), []);
});

test('failed DHT22 read (null t/rh) is allowed', () => {
  assert.deepEqual(validateTelemetry({ ...good, t: null, rh: null }), []);
});

test('telemetry errors are reported', () => {
  const errs = validateTelemetry({ ...good, ts: 5, lux: 2, pir: 0.5, act: { ...good.act, pump: 0.5 } });
  assert.equal(errs.length, 4);
});

test('commands are validated per device kind', () => {
  assert.deepEqual(validateCommand({ id: 'a', dev: 'fan', val: 0.3 }), []);
  assert.equal(validateCommand({ id: 'a', dev: 'pump', val: 0.3 }).length, 1);
  assert.equal(validateCommand({ id: 'a', dev: 'heater', val: 1 }).length, 1);
  assert.equal(validateCommand({ dev: 'fan', val: 1 }).length, 1);
});

test('tank percent is clamped', () => {
  assert.equal(tankPercent(10), 50);
  assert.equal(tankPercent(30), 100);
  assert.equal(tankPercent(null), null);
});
