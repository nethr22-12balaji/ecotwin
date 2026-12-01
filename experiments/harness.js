// Headless closed loop: simulated house -> node logic -> twin engine -> commands -> node.
// No MQTT, runs a simulated day in seconds. Used by the experiments and the integration tests.
// Commands reach the node one simulated second after they are issued.

import { House } from '../simulator/house.js';
import { NodeLogic } from '../simulator/node-logic.js';
import { createRng } from '../simulator/rng.js';
import { TwinEngine } from '../backend/twin/engine.js';

export function createLoop({
  seed = 42,
  start = '2026-12-01T00:00',
  mode = 'delta',
  policies = {},
  control = true,
  store = null,
  initial = {},
  engine: existingEngine = null,
  onSecond = null, // (reading, node, house) after each 1-second sample, for experiments
} = {}) {
  // Whole seconds, so the simulated clock lands exactly on minute boundaries.
  const startMs = Math.floor((typeof start === 'number' ? start : new Date(start).getTime()) / 1000) * 1000;
  const house = new House({ rng: createRng(seed), startMs, initial });
  const node = new NodeLogic({ mode });
  let queue = [];
  const engine = existingEngine ?? new TwinEngine({ store, policies, control });
  // While the loop runs, the engine lives on simulated time and talks to the in-process node.
  const saved = { now: engine.now, sendCommand: engine.sendCommand };
  engine.now = () => house.timeMs;
  engine.sendCommand = (cmd) => queue.push(cmd);

  let offlineUntil = 0;
  const truth = [];
  const scheduled = []; // [{atMs, fn}]

  const online = () => house.timeMs >= offlineUntil;

  function deliver(kind, msg) {
    if (!online()) { node.bufferMessage(kind, msg); return; }
    if (kind === 'telemetry') engine.ingestTelemetry(msg, house.timeMs);
    if (kind === 'event') engine.ingestEvent(msg, house.timeMs);
    if (kind === 'ack') engine.ingestAck(msg, house.timeMs);
  }

  function reconnect() {
    engine.setStatus('online', house.timeMs);
    for (const { topicKey, msg } of node.drainBuffer()) deliver(topicKey, { ...msg, replay: true });
  }

  function stepSecond() {
    // Like the real node: on reconnect, replay the buffer before sending anything new.
    if (offlineUntil && house.timeMs >= offlineUntil) { offlineUntil = 0; reconnect(); }
    // Commands issued last second arrive now (only while online).
    if (queue.length && online()) {
      const q = queue; queue = [];
      for (const cmd of q) deliver('ack', { ...node.handleCommand(cmd, lastReading), ts: house.timeMs });
    }

    house.step(node.act, 1);
    const reading = house.sense(node.act);
    lastReading = reading;
    for (const ev of node.runEdgeRules(reading)) deliver('event', { ts: house.timeMs, ...ev });
    const why = node.publishReason(reading, house.timeMs);
    if (why) deliver('telemetry', node.buildTelemetry(reading, house.timeMs, why));
    onSecond?.(reading, node, house);

    const minute = Math.floor(house.timeMs / 60_000);
    if (minute !== lastMinute) {
      lastMinute = minute;
      engine.setOutdoor(house.outdoorT(), house.timeMs, 'sim');
      truth.push(house.truth());
    }
    while (scheduled.length && scheduled[0].atMs <= house.timeMs) scheduled.shift().fn();
  }
  let lastReading = null;
  let lastMinute = Math.floor(startMs / 60_000);

  engine.setOutdoor(house.outdoorT(), house.timeMs, 'sim');
  engine.setStatus('online', house.timeMs);

  return {
    house, node, engine, truth,
    runSeconds(n) { for (let i = 0; i < n; i++) stepSecond(); },
    runMinutes(n) { this.runSeconds(n * 60); },
    runHours(n) { this.runSeconds(n * 3600); },
    // Schedule something at an absolute sim time or `inMin` minutes from now.
    at(inMin, fn) {
      scheduled.push({ atMs: house.timeMs + inMin * 60_000, fn });
      scheduled.sort((a, b) => a.atMs - b.atMs);
    },
    // Give the engine back its real clock and command channel, and return the state to resume from.
    detach() {
      for (const cmd of queue) deliver('ack', { ...node.handleCommand(cmd, lastReading), ts: house.timeMs });
      queue = [];
      engine.now = saved.now;
      engine.sendCommand = saved.sendCommand;
      return { house: house.snapshot(), node: node.snapshot() };
    },
    outage(durationS) {
      offlineUntil = house.timeMs + durationS * 1000;
      engine.setStatus('offline', house.timeMs);
    },
  };
}
