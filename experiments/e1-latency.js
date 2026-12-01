// E1: twin -> node -> twin command round-trip latency over MQTT.
// Run while the backend (npm start or npm run hw) and the node are running:
//   npm run e1 [-- --n 200 --label hardware-wifi]
// Toggles the kitchen light (harmless) n times and records each round trip.
// Results are appended to experiments/results/e1-latency.csv and summarised on screen.

import mqtt from 'mqtt';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { topics, DEFAULT_NODE } from '../shared/contract.js';

const { values: args } = parseArgs({
  options: {
    broker: { type: 'string', default: process.env.MQTT_URL ?? 'mqtt://localhost:1883' },
    node: { type: 'string', default: DEFAULT_NODE },
    n: { type: 'string', default: '200' },
    gap: { type: 'string', default: '250' },
    label: { type: 'string', default: 'run' },
  },
});

const N = Number(args.n);
const T = topics(args.node);
const OUT = join(dirname(fileURLToPath(import.meta.url)), 'results');
mkdirSync(OUT, { recursive: true });
const file = join(OUT, 'e1-latency.csv');
if (!existsSync(file)) appendFileSync(file, 'label,i,rtt_ms,ok\n');

const client = mqtt.connect(args.broker, { clientId: `ecotwin-e1-${process.pid}` });
const rtts = [];
let lost = 0;

function once(i) {
  return new Promise((resolve) => {
    const cmd = { id: `e1-${randomUUID().slice(0, 6)}`, dev: 'light2', val: i % 2 ? 0.2 : 0.4, ts: Date.now() };
    const timer = setTimeout(() => { client.off('message', onMsg); lost++; resolve(); }, 3000);
    function onMsg(topic, payload) {
      if (topic !== T.ack) return;
      const ack = JSON.parse(payload.toString());
      if (ack.id !== cmd.id) return;
      clearTimeout(timer);
      client.off('message', onMsg);
      const rtt = Date.now() - cmd.ts;
      rtts.push(rtt);
      appendFileSync(file, `${args.label},${i},${rtt},${ack.ok ? 1 : 0}\n`);
      resolve();
    }
    client.on('message', onMsg);
    client.publish(T.cmd, JSON.stringify(cmd), { qos: 1 });
  });
}

client.on('connect', async () => {
  await client.subscribeAsync(T.ack, { qos: 1 });
  console.log(`E1: ${N} commands to ${args.node} via ${args.broker} (label "${args.label}")`);
  console.log('Note: switch the dashboard lights policy to Manual first, or the automation may fight the test.');
  for (let i = 0; i < N; i++) {
    await once(i);
    await new Promise((r) => setTimeout(r, Number(args.gap)));
    if ((i + 1) % 50 === 0) console.log(`  ${i + 1}/${N}`);
  }
  const v = [...rtts].sort((a, b) => a - b);
  const q = (p) => v[Math.min(v.length - 1, Math.floor(p * v.length))];
  const mean = v.reduce((a, b) => a + b, 0) / (v.length || 1);
  console.log(`\nreceived ${v.length}/${N} acks (${lost} timed out)`);
  console.log(`round trip: mean ${mean.toFixed(1)} ms, median ${q(0.5)} ms, p95 ${q(0.95)} ms, max ${v.at(-1)} ms`);
  console.log(`saved to ${file}`);
  client.end();
});
