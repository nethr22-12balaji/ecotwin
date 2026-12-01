// Local MQTT broker (Aedes). Replaces Mosquitto so nothing needs installing.
// Usage: npm run broker [-- --port 1883]

import { createServer } from 'node:net';
import { Aedes } from 'aedes';
import { parseArgs } from 'node:util';

const { values: args } = parseArgs({
  options: { port: { type: 'string', default: process.env.MQTT_PORT ?? '1883' } },
});
const port = Number(args.port);

const broker = await Aedes.createBroker();
const server = createServer(broker.handle);

const time = () => new Date().toLocaleTimeString();
broker.on('client', (c) => console.log(`[${time()}] + ${c.id}`));
broker.on('clientDisconnect', (c) => console.log(`[${time()}] - ${c.id}`));
broker.on('clientError', (c, err) => console.log(`[${time()}] ! ${c.id}: ${err.message}`));

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${port} is already in use. Is another broker (Mosquitto?) running?`);
    process.exit(1);
  }
  throw err;
});

server.listen(port, '0.0.0.0', () => {
  console.log(`EcoTwin broker listening on mqtt://0.0.0.0:${port}`);
  console.log('The ESP32 connects to this laptop\'s LAN IP on the same port.');
});

process.on('SIGINT', () => broker.close(() => server.close(() => process.exit(0))));
