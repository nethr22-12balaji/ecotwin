// Sends one command to the node and waits for its ack, printing the round-trip time.
// Usage: npm run cmd -- <device> <value>     e.g.  npm run cmd -- fan 0.5
// Devices: fan, light1, light2 (0..1), pump, buzzer (0 or 1)

import mqtt from 'mqtt';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { topics, DEFAULT_NODE, DEVICES, validateCommand } from '../shared/contract.js';

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    broker: { type: 'string', default: process.env.MQTT_URL ?? 'mqtt://localhost:1883' },
    node: { type: 'string', default: DEFAULT_NODE },
  },
});

const [dev, rawVal] = positionals;
const cmd = { id: randomUUID().slice(0, 8), dev, val: Number(rawVal), ts: Date.now() };
const errors = validateCommand(cmd);
if (errors.length) {
  console.error(`Invalid command: ${errors.join('; ')}`);
  console.error(`Devices: ${Object.entries(DEVICES).map(([d, s]) => `${d} (${s.kind === 'pwm' ? '0..1' : '0|1'})`).join(', ')}`);
  process.exit(2);
}

const T = topics(args.node);
const client = mqtt.connect(args.broker, { clientId: `ecotwin-cmd-${process.pid}` });

const timeout = setTimeout(() => {
  console.error('No ack within 5 s. Is the node (or virtual ESP32) running and online?');
  client.end();
  process.exit(1);
}, 5000);

client.on('connect', () => {
  client.subscribe(T.ack, { qos: 1 }, () => {
    cmd.ts = Date.now();
    client.publish(T.cmd, JSON.stringify(cmd), { qos: 1 });
  });
});

client.on('message', (_t, payload) => {
  const ack = JSON.parse(payload.toString());
  if (ack.id !== cmd.id) return;
  clearTimeout(timeout);
  const rtt = Date.now() - cmd.ts;
  console.log(ack.ok ? `ok: ${dev} = ${cmd.val}  (round trip ${rtt} ms)` : `rejected: ${ack.reason}  (round trip ${rtt} ms)`);
  client.end(false, () => process.exit(ack.ok ? 0 : 1));
});
