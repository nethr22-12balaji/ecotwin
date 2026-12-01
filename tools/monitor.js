// Prints every EcoTwin MQTT message and checks telemetry/commands against the contract.
// Usage: npm run monitor [-- --topic ecotwin/node1/#] [--truth]
// Ground truth from the simulator is hidden unless --truth is given.

import mqtt from 'mqtt';
import { parseArgs } from 'node:util';
import { validateTelemetry, validateCommand } from '../shared/contract.js';

const { values: args } = parseArgs({
  options: {
    broker: { type: 'string', default: process.env.MQTT_URL ?? 'mqtt://localhost:1883' },
    topic: { type: 'string', default: 'ecotwin/#' },
    truth: { type: 'boolean', default: false },
  },
});

const c = { dim: '\x1b[2m', red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', cyan: '\x1b[36m', reset: '\x1b[0m' };
const client = mqtt.connect(args.broker, { clientId: `ecotwin-monitor-${process.pid}` });
let invalid = 0;

client.on('connect', () => {
  client.subscribe(args.topic);
  console.log(`${c.dim}monitoring ${args.topic} on ${args.broker}${c.reset}`);
});

client.on('message', (topic, payload, packet) => {
  if (topic.endsWith('/sim/truth') && !args.truth) return;
  const text = payload.toString();
  const kind = topic.split('/').pop();
  const time = new Date().toLocaleTimeString();
  let msg = null;
  try { msg = JSON.parse(text); } catch { /* status is plain text */ }

  let errors = [];
  if (kind === 'telemetry') errors = validateTelemetry(msg);
  if (kind === 'cmd') errors = validateCommand(msg);
  if (errors.length) invalid++;

  const colour = kind === 'event' ? c.yellow : kind === 'status' ? (text === 'online' ? c.green : c.red) : kind === 'telemetry' ? c.cyan : '';
  const flags = [packet.retain && 'retained', msg?.replay && 'replay'].filter(Boolean).join(',');
  console.log(`${c.dim}${time}${c.reset} ${colour}${topic}${c.reset}${flags ? ` ${c.dim}[${flags}]${c.reset}` : ''} ${text}`);
  for (const e of errors) console.log(`  ${c.red}contract violation: ${e}${c.reset}`);
});

process.on('SIGINT', () => {
  console.log(`\n${invalid} message(s) violated the contract`);
  client.end();
  process.exit(invalid ? 1 : 0);
});
