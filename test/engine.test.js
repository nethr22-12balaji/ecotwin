import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLoop } from '../experiments/harness.js';
import { whatIf } from '../backend/twin/whatif.js';
import { Store } from '../backend/db.js';

// One shared day of history keeps the suite fast; each test then branches its own loop.
const warm = (opts = {}) => {
  const loop = createLoop({ seed: 7, start: '2026-12-01T00:00', ...opts });
  loop.runHours(24);
  return loop;
};

test('twin learns a thermal model that predicts 15 minutes ahead within 0.3 degC', () => {
  const loop = warm();
  const rows = [];
  loop.engine.on('minute', (r) => rows.push(r));
  loop.runHours(12);
  const truth = new Map(loop.truth.map((t) => [t.ts, t.t_true]));
  let se = 0; let n = 0;
  for (const r of rows) {
    const actual = truth.get(r.ts + 15 * 60_000);
    if (actual != null && r.pred15 != null) { se += (r.pred15 - actual) ** 2; n++; }
  }
  assert.ok(loop.engine.model.fitted);
  assert.ok(n > 500);
  assert.ok(Math.sqrt(se / n) < 0.3, `RMSE ${Math.sqrt(se / n)}`);
});

test('no false sensor alarms on a normal day', () => {
  const loop = createLoop({ seed: 3, start: '2026-12-01T00:00' });
  const faults = [];
  loop.engine.on('alert', (a) => { if (a.type === 'sensor_fault') faults.push(a); });
  loop.runHours(36);
  assert.deepEqual(faults, []);
});

test('temperature sensor offset is flagged and the virtual sensor takes over', () => {
  const loop = warm();
  loop.runHours(18);
  loop.house.inject('dht_bias', 1800);
  loop.runMinutes(10);
  const s = loop.engine.getState();
  assert.equal(s.sensors.t.health, 'reads_high');
  assert.equal(s.sensors.t.virtual, true);
  assert.ok(Math.abs(s.sensors.t.best - loop.house.T) < 1, `twin ${s.sensors.t.best} vs true ${loop.house.T}`);
});

test('a real heat source is a disturbance, not a sensor fault', () => {
  const loop = warm();
  loop.runHours(18);
  const types = [];
  loop.engine.on('alert', (a) => types.push(a.type));
  loop.house.inject('heat', 1800);
  loop.runMinutes(30);
  assert.ok(types.includes('disturbance'));
  assert.ok(!types.includes('sensor_fault'), types.join(','));
});

test('dead sensor, stuck sensor, dry pump and noisy level sensor are all detected', () => {
  for (const [fault, expect, prep] of [
    ['dht_nan', 'no_data'], ['dht_stuck', 'stuck'], ['ultra_noise', 'noisy'],
    ['pump_dry', 'pump_dry_run', (l) => l.engine.manual('pump', 1)],
  ]) {
    const loop = warm();
    loop.runHours(19);
    prep?.(loop);
    const seen = [];
    loop.engine.on('alert', (a) => seen.push(a.data.fault ?? a.type));
    loop.house.inject(fault, 3600);
    loop.runMinutes(60);
    assert.ok(seen.includes(expect), `${fault}: ${seen.join(',')}`);
  }
});

test('auto pump keeps the tank between the limits without overflow', () => {
  const loop = warm();
  loop.runHours(24);
  assert.equal(loop.house.overflowS, 0);
  assert.ok(loop.house.level > 2, `level ${loop.house.level}`);
});

test('outage: node buffers, twin marks it offline, then receives every message', () => {
  const loop = warm();
  const before = loop.engine.counts.telemetry;
  loop.outage(300);
  assert.equal(loop.engine.node.status, 'offline');
  loop.runMinutes(10);
  const s = loop.engine.getState();
  assert.equal(s.node.status, 'online');
  assert.ok(s.metrics.replayed > 0);
  assert.equal(s.metrics.lost, 0);
  assert.ok(loop.engine.counts.telemetry > before);
});

test('gas leak: the node alarms locally even while offline', () => {
  const loop = warm();
  loop.outage(600);
  loop.house.inject('gas_leak', 300);
  loop.runMinutes(2);
  assert.equal(loop.node.gasAlarm, true);
  assert.equal(loop.node.act.buzzer, 1);
  assert.equal(loop.node.act.fan, 1);
  loop.runMinutes(10);
  assert.equal(loop.engine.gasAlarm, false); // the replayed gas_clear reached the twin
  assert.ok(loop.engine.alerts.some((a) => a.type === 'gas_alarm'));
});

test('send-on-delta sends far fewer messages than fixed-rate sampling', () => {
  const loop = createLoop({ seed: 5, start: '2026-12-01T00:00' });
  loop.runHours(6);
  const { samples, published } = loop.node.stats;
  assert.ok(published / samples < 0.6, `${published}/${samples}`);
});

test('what-if replay: predictive fan uses less energy than the thermostat', () => {
  const store = new Store(':memory:');
  const loop = createLoop({ seed: 7, start: '2026-12-01T00:00', store });
  loop.runHours(48);
  const last = store.lastTs();
  const rows = store.twinRange(last - 24 * 3_600_000, last);
  const r = whatIf({
    rows, model: loop.engine.model,
    scenarios: [
      { name: 'thermostat', fan: { policy: 'thermostat', tMax: 29 }, light: { policy: 'photocell' } },
      { name: 'ecotwin', fan: { policy: 'predictive', tMax: 29 }, light: { policy: 'smart' } },
    ],
  });
  assert.ok(r.ok);
  const [base, eco] = r.results;
  assert.ok(eco.fanWh < base.fanWh, `${eco.fanWh} vs ${base.fanWh}`);
  assert.ok(eco.lightWh < base.lightWh, `${eco.lightWh} vs ${base.lightWh}`);
  store.close();
});
