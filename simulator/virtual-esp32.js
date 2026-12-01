// Virtual ESP32: behaves like the real node on the MQTT network, driven by the house physics model.
// Usage: npm run sim -- [--speed 60] [--mode delta|fixed] [--seed 42] [--start 2026-12-01T06:00] [--broker mqtt://localhost:1883]
//
// Two MQTT connections are used on purpose:
//   node client  - exactly what the real ESP32 does (telemetry, events, commands, Last Will)
//   sim client   - out-of-band control: fault injection in, ground truth out. It stays up during
//                  a simulated WiFi outage so experiments can still be controlled and scored.

import mqtt from 'mqtt';
import { parseArgs } from 'node:util';
import { topics, DEFAULT_NODE } from '../shared/contract.js';
import { createRng } from './rng.js';
import { House, FAULTS } from './house.js';
import { NodeLogic } from './node-logic.js';
import { readFileSync } from 'node:fs';

const { values: args } = parseArgs({
  options: {
    broker: { type: 'string', default: process.env.MQTT_URL ?? 'mqtt://localhost:1883' },
    node: { type: 'string', default: DEFAULT_NODE },
    speed: { type: 'string', default: '1' },
    mode: { type: 'string', default: 'delta' },
    seed: { type: 'string', default: '42' },
    start: { type: 'string' },
    'truth-every': { type: 'string', default: '10' },
    warmup: { type: 'string', default: '0' },
    resume: { type: 'string' },
    quiet: { type: 'boolean', default: false },
  },
});

const speed = Number(args.speed);
if (!(speed > 0 && speed <= 3600)) throw new Error('--speed must be between 0 and 3600');
const truthEveryS = Number(args['truth-every']);
// --warmup H: start H hours in the past and fast-forward to now, so the twin has history to learn from.
const warmupH = Number(args.warmup);
const startMs = args.start ? new Date(args.start).getTime() : Date.now() - warmupH * 3_600_000;
if (Number.isNaN(startMs)) throw new Error(`--start "${args.start}" is not a valid date`);

const T = topics(args.node);
const rng = createRng(Number(args.seed));
// --resume file.json: continue a house that was warmed up elsewhere (the backend does this).
const snap = args.resume ? JSON.parse(readFileSync(args.resume, 'utf8')) : null;
const house = snap ? House.restore(snap.house, rng) : new House({ rng, startMs });
const node = snap ? NodeLogic.restore(snap.node) : new NodeLogic({ mode: args.mode });

let outageUntilMs = 0;
let bootSent = Boolean(snap);
let lastReading = null;
const log = (...m) => { if (!args.quiet) console.log(`[${new Date(house.timeMs).toLocaleTimeString()}]`, ...m); };

// ---------- node connection (what the real ESP32 does) ----------

const nodeClient = mqtt.connect(args.broker, {
  clientId: `ecotwin-${args.node}`,
  clean: true,
  reconnectPeriod: 1000,
  queueQoSZero: false, // the node keeps its own buffer instead of mqtt.js's hidden queue
  will: { topic: T.status, payload: 'offline', qos: 1, retain: true },
});

const online = () => nodeClient.connected && house.timeMs >= outageUntilMs;

function send(topicKey, msg, qos = 0) {
  if (online()) {
    nodeClient.publish(T[topicKey], JSON.stringify(msg), { qos });
  } else {
    node.bufferMessage(topicKey, msg);
  }
}

nodeClient.on('connect', () => {
  nodeClient.publish(T.status, 'online', { qos: 1, retain: true });
  nodeClient.subscribe(T.cmd, { qos: 1 });
  if (!bootSent) {
    bootSent = true;
    send('event', { ts: house.timeMs, type: 'boot', mode: node.mode, fw: 'virtual-esp32' }, 1);
  }
  const backlog = node.drainBuffer();
  if (backlog.length) {
    log(`reconnected, replaying ${backlog.length} buffered messages`);
    for (const { topicKey, msg } of backlog) {
      nodeClient.publish(T[topicKey], JSON.stringify({ ...msg, replay: true }), { qos: 1 });
    }
  }
  log(`connected to ${args.broker} as ${args.node} (${node.mode} mode, speed x${speed})`);
});

nodeClient.on('message', (topic, payload) => {
  if (topic !== T.cmd) return;
  let cmd;
  try { cmd = JSON.parse(payload.toString()); } catch { cmd = null; }
  const ack = node.handleCommand(cmd, lastReading);
  send('ack', { ...ack, ts: house.timeMs }, 1);
  log(`cmd ${cmd?.dev}=${cmd?.val} -> ${ack.ok ? 'ok' : `rejected (${ack.reason})`}`);
});

nodeClient.on('error', (err) => console.error('node mqtt error:', err.message));

function startOutage(durationS) {
  outageUntilMs = house.timeMs + durationS * 1000;
  nodeClient.options.reconnectPeriod = 0;
  // Drop the socket without a DISCONNECT packet, like WiFi vanishing, so the broker fires the Last Will.
  nodeClient.stream?.destroy();
  log(`WiFi outage for ${durationS} s (simulated)`);
}

function endOutageIfDue() {
  if (outageUntilMs && house.timeMs >= outageUntilMs) {
    outageUntilMs = 0;
    nodeClient.options.reconnectPeriod = 1000;
    nodeClient.reconnect();
    log('WiFi back, reconnecting');
  }
}

// ---------- sim control connection (out of band) ----------

const simClient = mqtt.connect(args.broker, { clientId: `ecotwin-${args.node}-simctl`, clean: true });
simClient.on('connect', () => simClient.subscribe(T.simInject, { qos: 1 }));
simClient.on('message', (_topic, payload) => {
  let req;
  try { req = JSON.parse(payload.toString()); } catch { return log('inject: payload is not JSON'); }
  const durationS = Number(req.duration_s ?? 300);
  if (req.fault === 'clear') { house.clearFaults(); outageUntilMs = Math.min(outageUntilMs, house.timeMs); return log('faults cleared'); }
  if (req.fault === 'outage') return startOutage(durationS);
  if (!FAULTS[req.fault]) return log(`inject: unknown fault "${req.fault}"`);
  house.inject(req.fault, durationS, req.params ?? {});
  log(`fault injected: ${req.fault} for ${durationS} s`);
});

// ---------- main loop ----------

function stepOneSecond() {
  house.step(node.act, 1);
  const reading = house.sense(node.act);
  lastReading = reading;

  for (const ev of node.runEdgeRules(reading)) {
    send('event', { ts: house.timeMs, ...ev }, 1);
    log(`edge rule: ${ev.type} (${ev.value})`);
  }

  const why = node.publishReason(reading, house.timeMs);
  if (why) send('telemetry', node.buildTelemetry(reading, house.timeMs, why), online() ? 0 : 1);

  const nowS = Math.floor(house.timeMs / 1000);
  if (simClient.connected && nowS % truthEveryS === 0) {
    simClient.publish(T.simTruth, JSON.stringify(house.truth()));
  }
  endOutageIfDue();
}

const TICK_MS = 50;
const warmEnd = startMs + warmupH * 3_600_000;
let warming = warmupH > 0;
let wallStart = Date.now();
let simStart = house.timeMs;
if (warming) log(`fast-forwarding ${warmupH} h of history...`);
setInterval(() => {
  if (!nodeClient.connected && warming) return;
  if (warming) {
    for (let i = 0; i < 600 && house.timeMs < warmEnd; i++) stepOneSecond();
    if (house.timeMs >= warmEnd) {
      warming = false;
      wallStart = Date.now();
      simStart = house.timeMs;
      console.log(`virtual ESP32: warm-up done, now running at ${speed}x`);
    }
    return;
  }
  const target = simStart + (Date.now() - wallStart) * speed;
  let steps = 0;
  while (house.timeMs + 1000 <= target && steps < 5000) { stepOneSecond(); steps++; }
}, TICK_MS);

setInterval(() => {
  const s = node.stats;
  const saved = s.samples ? (100 * (1 - s.published / s.samples)).toFixed(1) : '0.0';
  const tr = house.truth();
  log(
    `T=${lastReading?.t ?? '--'}C lvl=${lastReading?.lvl ?? '--'}cm gas=${lastReading?.gas} ` +
    `occ=${tr.occupied} fan=${node.act.fan} pump=${node.act.pump} | ` +
    `sent ${s.published}/${s.samples} samples (${saved}% saved), buffer=${node.buffer.length}` +
    (tr.faults.length ? ` | faults: ${tr.faults.join(',')}` : ''),
  );
}, 10_000);

function shutdown() {
  nodeClient.publish(T.status, 'offline', { qos: 1, retain: true }, () => {
    nodeClient.end(); simClient.end(); process.exit(0);
  });
  setTimeout(() => process.exit(0), 1000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
