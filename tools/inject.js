// Injects a fault or test condition into the virtual ESP32 (simulator only).
// Usage: npm run inject -- <fault> [duration_s] [--param key=value]
//   e.g. npm run inject -- gas_leak 120
//        npm run inject -- dht_drift 3600 --param rate=5
//        npm run inject -- outage 300
//        npm run inject -- clear

import mqtt from 'mqtt';
import { parseArgs } from 'node:util';
import { topics, DEFAULT_NODE } from '../shared/contract.js';
import { FAULTS } from '../simulator/house.js';

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    broker: { type: 'string', default: process.env.MQTT_URL ?? 'mqtt://localhost:1883' },
    node: { type: 'string', default: DEFAULT_NODE },
    param: { type: 'string', multiple: true, default: [] },
  },
});

const ALL = { ...FAULTS, outage: 'WiFi drops; node keeps running and buffers telemetry', clear: 'Remove all active faults' };
const [fault, duration = '300'] = positionals;

if (!ALL[fault]) {
  console.log('Usage: npm run inject -- <fault> [duration_s] [--param key=value]\n');
  for (const [name, desc] of Object.entries(ALL)) console.log(`  ${name.padEnd(12)} ${desc}`);
  process.exit(fault ? 2 : 0);
}

const params = Object.fromEntries(args.param.map((p) => {
  const [k, v] = p.split('=');
  return [k, Number.isNaN(Number(v)) ? v : Number(v)];
}));

const client = mqtt.connect(args.broker, { clientId: `ecotwin-inject-${process.pid}` });
client.on('connect', () => {
  const req = { fault, duration_s: Number(duration), params };
  client.publish(topics(args.node).simInject, JSON.stringify(req), { qos: 1 }, () => {
    console.log(`sent: ${JSON.stringify(req)}`);
    client.end();
  });
});
