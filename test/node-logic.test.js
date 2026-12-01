import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NodeLogic } from '../simulator/node-logic.js';
import { HEARTBEAT_MS, LIMITS } from '../shared/contract.js';

const base = { t: 28, rh: 60, lux: 0.4, gas: 400, lvl: 10, pir: 0, p_mw: 1200 };
const T0 = 1764570000000;

function publishFirst(node) {
  const why = node.publishReason(base, T0);
  node.buildTelemetry(base, T0, why);
  return why;
}

test('delta mode: small changes are suppressed, big ones sent', () => {
  const n = new NodeLogic();
  assert.equal(publishFirst(n), 'first');
  assert.equal(n.publishReason({ ...base, t: 28.1 }, T0 + 1000), null);
  assert.equal(n.publishReason({ ...base, t: 28.2 }, T0 + 2000), 'delta');
});

test('delta mode: PIR edge, null reading and actuator change are sent', () => {
  const n = new NodeLogic();
  publishFirst(n);
  assert.equal(n.publishReason({ ...base, pir: 1 }, T0 + 1000), 'change');
  assert.equal(n.publishReason({ ...base, t: null }, T0 + 1000), 'delta');
  n.act.fan = 0.5;
  assert.equal(n.publishReason(base, T0 + 1000), 'change');
});

test('delta mode: heartbeat after silence', () => {
  const n = new NodeLogic();
  publishFirst(n);
  assert.equal(n.publishReason(base, T0 + HEARTBEAT_MS - 1), null);
  assert.equal(n.publishReason(base, T0 + HEARTBEAT_MS), 'heartbeat');
});

test('fixed mode sends every sample', () => {
  const n = new NodeLogic({ mode: 'fixed' });
  publishFirst(n);
  assert.equal(n.publishReason(base, T0 + 1000), 'fixed');
});

test('gas alarm forces fan and buzzer, rejects fan commands, restores after clearing', () => {
  const n = new NodeLogic();
  n.handleCommand({ id: '1', dev: 'fan', val: 0.3 }, base);
  const ev = n.runEdgeRules({ ...base, gas: LIMITS.gasAlarmRaw });
  assert.deepEqual(ev.map((e) => e.type), ['gas_alarm']);
  assert.equal(n.act.fan, 1);
  assert.equal(n.act.buzzer, 1);

  const ack = n.handleCommand({ id: '2', dev: 'fan', val: 0 }, base);
  assert.equal(ack.ok, false);
  assert.equal(ack.reason, 'gas_alarm_override');

  assert.deepEqual(n.runEdgeRules({ ...base, gas: 1300 }), []); // hysteresis band
  const clear = n.runEdgeRules({ ...base, gas: 500 });
  assert.deepEqual(clear.map((e) => e.type), ['gas_clear']);
  assert.equal(n.act.fan, 0); // the last request made during the alarm
  assert.equal(n.act.buzzer, 0);
});

test('pump: refused when full, cut off locally at the limit', () => {
  const n = new NodeLogic();
  const full = { ...base, lvl: LIMITS.tankHeightCm };
  assert.equal(n.handleCommand({ id: '1', dev: 'pump', val: 1 }, full).reason, 'tank_full');
  assert.equal(n.handleCommand({ id: '2', dev: 'pump', val: 1 }, base).ok, true);
  const ev = n.runEdgeRules(full);
  assert.deepEqual(ev.map((e) => e.type), ['pump_cutoff']);
  assert.equal(n.act.pump, 0);
});

test('offline buffer drops oldest when full', () => {
  const n = new NodeLogic();
  for (let i = 0; i < LIMITS.offlineBuffer + 5; i++) n.bufferMessage('telemetry', { seq: i });
  const items = n.drainBuffer();
  assert.equal(items.length, LIMITS.offlineBuffer);
  assert.equal(items[0].msg.seq, 5);
  assert.equal(n.stats.dropped, 5);
  assert.equal(n.buffer.length, 0);
});
