// Behaviour of the ESP32 node, without any networking: local safety rules (F6),
// send-on-delta telemetry (F7), command handling and the offline buffer.
// The C++ firmware must implement exactly this logic; keep the two in step.

import { DELTA, DEVICES, HEARTBEAT_MS, LIMITS, validateCommand } from '../shared/contract.js';

const FIELDS = Object.keys(DELTA);

export class NodeLogic {
  constructor({ mode = 'delta' } = {}) {
    if (!['delta', 'fixed'].includes(mode)) throw new Error(`mode must be delta or fixed, got "${mode}"`);
    this.mode = mode;
    this.act = Object.fromEntries(Object.keys(DEVICES).map((d) => [d, 0]));
    this.requested = { ...this.act }; // what the twin asked for, restored after an alarm
    this.gasAlarm = false;
    this.seq = 0;
    this.lastPub = null;
    this.lastPubMs = 0;
    this.lastActKey = '';
    this.buffer = [];
    this.stats = { samples: 0, published: 0, buffered: 0, dropped: 0 };
  }

  snapshot() {
    const { buffer, ...rest } = this;
    return structuredClone(rest);
  }

  static restore(snap) {
    const node = new NodeLogic({ mode: snap.mode });
    Object.assign(node, structuredClone(snap));
    return node;
  }

  // Apply a command from the twin. Returns the ack payload (without ts).
  handleCommand(cmd, reading) {
    const errors = validateCommand(cmd);
    if (errors.length) return { id: cmd?.id ?? null, ok: false, reason: errors.join('; ') };
    const { id, dev, val } = cmd;
    const base = { id, dev, val, cmd_ts: cmd.ts ?? null };

    if (this.gasAlarm && (dev === 'fan' || dev === 'buzzer')) {
      this.requested[dev] = val;
      return { ...base, ok: false, reason: 'gas_alarm_override' };
    }
    if (dev === 'pump' && val === 1 && reading?.lvl != null && this.tankPct(reading.lvl) >= LIMITS.tankCutoffPct) {
      return { ...base, ok: false, reason: 'tank_full' };
    }
    this.requested[dev] = val;
    this.act[dev] = val;
    return { ...base, ok: true };
  }

  tankPct(lvl) {
    return (lvl / LIMITS.tankHeightCm) * 100;
  }

  // Local rules that run on the ESP32 itself, with or without a network. Returns events.
  runEdgeRules(reading) {
    const events = [];
    if (!this.gasAlarm && reading.gas >= LIMITS.gasAlarmRaw) {
      this.gasAlarm = true;
      this.act.buzzer = 1;
      this.act.fan = 1;
      events.push({ type: 'gas_alarm', value: reading.gas });
    } else if (this.gasAlarm && reading.gas < LIMITS.gasClearRaw) {
      this.gasAlarm = false;
      this.act.buzzer = this.requested.buzzer;
      this.act.fan = this.requested.fan;
      events.push({ type: 'gas_clear', value: reading.gas });
    }
    if (this.act.pump === 1 && reading.lvl != null && this.tankPct(reading.lvl) >= LIMITS.tankCutoffPct) {
      this.act.pump = 0;
      this.requested.pump = 0;
      events.push({ type: 'pump_cutoff', value: reading.lvl });
    }
    return events;
  }

  // Decide whether this sample is worth sending. Returns a reason string or null.
  publishReason(reading, nowMs) {
    this.stats.samples++;
    if (this.mode === 'fixed') return 'fixed';
    if (!this.lastPub) return 'first';
    const actKey = JSON.stringify(this.act);
    if (actKey !== this.lastActKey) return 'change';
    if (reading.pir !== this.lastPub.pir) return 'change';
    for (const f of FIELDS) {
      const a = reading[f];
      const b = this.lastPub[f];
      if ((a === null) !== (b === null)) return 'delta';
      // Small tolerance: 28.2 - 28.0 is 0.19999... in floating point.
      if (a !== null && Math.abs(a - b) >= DELTA[f] - 1e-9) return 'delta';
    }
    if (nowMs - this.lastPubMs >= HEARTBEAT_MS) return 'heartbeat';
    return null;
  }

  buildTelemetry(reading, nowMs, reason) {
    const msg = { ts: nowMs, seq: this.seq++, ...reading, act: { ...this.act }, why: reason };
    this.lastPub = reading;
    this.lastPubMs = nowMs;
    this.lastActKey = JSON.stringify(this.act);
    this.stats.published++;
    return msg;
  }

  // Keep a message while offline. Drops the oldest when full, like a ring buffer on the ESP32.
  bufferMessage(topicKey, msg) {
    if (this.buffer.length >= LIMITS.offlineBuffer) {
      this.buffer.shift();
      this.stats.dropped++;
    }
    this.buffer.push({ topicKey, msg });
    this.stats.buffered++;
  }

  drainBuffer() {
    const items = this.buffer;
    this.buffer = [];
    return items;
  }
}
