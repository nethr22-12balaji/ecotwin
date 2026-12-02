// EcoTwin MQTT contract: the single source of truth for topics, payloads and limits.
// The ESP32 firmware, the virtual ESP32 and the twin backend must all agree with this file.
// Human-readable version: docs/topic-contract.md. Change both together.

export const CONTRACT_VERSION = 1;
export const DEFAULT_NODE = 'node1';

export function topics(node = DEFAULT_NODE) {
  const base = `ecotwin/${node}`;
  return {
    telemetry: `${base}/telemetry`, // node -> twin, QoS 0 (QoS 1 when replaying)
    event: `${base}/event`,         // node -> twin, QoS 1
    cmd: `${base}/cmd`,             // twin -> node, QoS 1
    ack: `${base}/ack`,             // node -> twin, QoS 1
    status: `${base}/status`,       // "online" | "offline", retained, used as Last Will
    simInject: `${base}/sim/inject`, // tools -> virtual ESP32 only (fault injection)
    simTruth: `${base}/sim/truth`,   // virtual ESP32 only -> experiments (ground truth)
  };
}

export const TWIN_STATE_TOPIC = 'ecotwin/twin/state';
// Laptop clock, epoch ms, retained, every 10 s. The ESP32 uses it when NTP (internet) is unavailable.
export const TIME_TOPIC = 'ecotwin/time';

// Actuators the node exposes. "pwm" takes 0..1, "switch" takes 0 or 1.
export const DEVICES = {
  fan: { kind: 'pwm', ratedMw: 1500 },
  pump: { kind: 'switch', ratedMw: 1200 },
  light1: { kind: 'pwm', ratedMw: 60 },
  light2: { kind: 'pwm', ratedMw: 60 },
  buzzer: { kind: 'switch', ratedMw: 100 },
};

// Send-on-delta thresholds (F7). A telemetry message is published when any
// field moves by at least this much since the last published message.
export const DELTA = {
  t: 0.2,     // degC
  rh: 1.0,    // %RH
  lux: 0.05,  // normalised 0..1
  gas: 50,    // raw ADC counts
  lvl: 0.5,   // cm
  p_mw: 150,  // mW
};
export const HEARTBEAT_MS = 30_000;

export const LIMITS = {
  gasAlarmRaw: 1500,   // MQ-2 raw ADC (0..4095) that triggers the local alarm
  gasClearRaw: 1200,   // hysteresis: alarm clears below this
  tankHeightCm: 20,    // usable water height of the tank container
  tankSensorCm: 25,    // HC-SR04 mounting height above the tank floor
  tankCutoffPct: 95,   // node switches the pump off locally above this
  offlineBuffer: 600,  // telemetry messages the node keeps while offline
};

export const EVENT_TYPES = [
  'boot',
  'gas_alarm',
  'gas_clear',
  'pump_cutoff',
  'buffer_overflow',
];

// ---------- validation (used by monitor, backend and tests) ----------

const TELEMETRY_FIELDS = {
  t: { nullable: true, min: -10, max: 80 },
  rh: { nullable: true, min: 0, max: 100 },
  lux: { min: 0, max: 1 },
  gas: { min: 0, max: 4095 },
  lvl: { nullable: true, min: -5, max: LIMITS.tankSensorCm },
  pir: { min: 0, max: 1, integer: true },
  p_mw: { min: 0, max: 20000 },
};

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

export function validateTelemetry(msg) {
  const errors = [];
  if (!msg || typeof msg !== 'object') return ['payload is not a JSON object'];
  if (!Number.isInteger(msg.ts) || msg.ts < 1_600_000_000_000) errors.push('ts must be epoch milliseconds');
  if (!Number.isInteger(msg.seq) || msg.seq < 0) errors.push('seq must be a non-negative integer');
  for (const [key, rule] of Object.entries(TELEMETRY_FIELDS)) {
    const v = msg[key];
    if (v === null && rule.nullable) continue;
    if (!isNum(v)) { errors.push(`${key} must be a number${rule.nullable ? ' or null' : ''}`); continue; }
    if (v < rule.min || v > rule.max) errors.push(`${key}=${v} outside ${rule.min}..${rule.max}`);
    if (rule.integer && !Number.isInteger(v)) errors.push(`${key} must be an integer`);
  }
  if (msg.rssi !== undefined && msg.rssi !== null && !(Number.isInteger(msg.rssi) && msg.rssi >= -120 && msg.rssi <= 0)) {
    errors.push('rssi must be an integer dBm between -120 and 0');
  }
  if (!msg.act || typeof msg.act !== 'object') {
    errors.push('act must be an object of actuator states');
  } else {
    for (const [dev, spec] of Object.entries(DEVICES)) {
      const v = msg.act[dev];
      if (!isNum(v) || v < 0 || v > 1) errors.push(`act.${dev} must be 0..1`);
      else if (spec.kind === 'switch' && v !== 0 && v !== 1) errors.push(`act.${dev} must be 0 or 1`);
    }
  }
  return errors;
}

export function validateCommand(msg) {
  const errors = [];
  if (!msg || typeof msg !== 'object') return ['payload is not a JSON object'];
  if (typeof msg.id !== 'string' || !msg.id) errors.push('id must be a non-empty string');
  const spec = DEVICES[msg.dev];
  if (!spec) errors.push(`unknown device "${msg.dev}"`);
  else if (!isNum(msg.val) || msg.val < 0 || msg.val > 1) errors.push('val must be 0..1');
  else if (spec.kind === 'switch' && msg.val !== 0 && msg.val !== 1) errors.push('val must be 0 or 1 for a switch');
  return errors;
}

export function tankPercent(lvlCm) {
  if (lvlCm == null) return null;
  return Math.max(0, Math.min(100, (lvlCm / LIMITS.tankHeightCm) * 100));
}
