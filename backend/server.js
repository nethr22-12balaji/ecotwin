// EcoTwin backend: MQTT bridge + twin engine + REST API + live WebSocket + dashboard hosting.
//
//   npm start                 simulator demo: embedded broker + virtual ESP32 at 60x + dashboard
//   npm run hw                real hardware: embedded broker on port 1883, Open-Meteo weather
//   node backend/server.js --help
//
// Dashboard: http://localhost:8080

import { createServer as createHttp } from 'node:http';
import { createServer as createTcp } from 'node:net';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, extname, normalize } from 'node:path';
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { rmSync, writeFileSync } from 'node:fs';
import { createLoop } from '../experiments/harness.js';
import mqtt from 'mqtt';
import { WebSocketServer } from 'ws';
import { Aedes } from 'aedes';
import { topics, DEFAULT_NODE, validateCommand, TIME_TOPIC } from '../shared/contract.js';
import { TwinEngine } from './twin/engine.js';
import { whatIf, runScenario } from './twin/whatif.js';
import { Store, TABLES } from './db.js';
import { startOpenMeteo } from './weather.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = join(ROOT, 'web');

const { values: args } = parseArgs({
  options: {
    port: { type: 'string', default: '8080' },
    broker: { type: 'string', default: 'mqtt://localhost:1883' },
    'embedded-broker': { type: 'boolean', default: false },
    'mqtt-port': { type: 'string', default: '1883' },
    node: { type: 'string', default: DEFAULT_NODE },
    db: { type: 'string', default: join(ROOT, 'data', 'ecotwin.db') },
    'reset-db': { type: 'boolean', default: false },
    weather: { type: 'string', default: 'auto' },
    sim: { type: 'boolean', default: false },
    speed: { type: 'string', default: '60' },
    seed: { type: 'string', default: '42' },
    warmup: { type: 'string', default: '24' },
    help: { type: 'boolean', default: false },
  },
});

if (args.help) {
  console.log(`Options:
  --port 8080             dashboard / API port
  --embedded-broker       run the MQTT broker inside this process (port --mqtt-port, default 1883)
  --broker URL            external broker to use instead (default mqtt://localhost:1883)
  --sim                   also start the virtual ESP32
  --speed 60              simulator speed when --sim is used
  --warmup 24             hours of history the simulator fast-forwards through first
  --weather auto|sim|openmeteo|none   outdoor temperature source (auto = sim with --sim, else openmeteo)
  --db path               SQLite file (default data/ecotwin.db)
  --reset-db              delete the database first`);
  process.exit(0);
}

const T = topics(args.node);
const weather = args.weather === 'auto' ? (args.sim ? 'sim' : 'openmeteo') : args.weather;

// ---------- broker ----------

let brokerUrl = args.broker;
if (args['embedded-broker']) {
  const aedes = await Aedes.createBroker();
  const tcp = createTcp(aedes.handle);
  const port = Number(args['mqtt-port']);
  await new Promise((resolve, reject) => {
    tcp.once('error', (err) => reject(err.code === 'EADDRINUSE'
      ? new Error(`MQTT port ${port} is in use. Stop the other broker or use --mqtt-port.`) : err));
    tcp.listen(port, '0.0.0.0', resolve);
  });
  brokerUrl = `mqtt://localhost:${port}`;
  console.log(`MQTT broker on 0.0.0.0:${port} (ESP32 connects to this laptop's IP)`);
}

// ---------- twin ----------

if (args['reset-db']) for (const ext of ['', '-wal', '-shm']) rmSync(args.db + ext, { force: true });
const store = new Store(args.db);
const client = mqtt.connect(brokerUrl, { clientId: `ecotwin-backend-${process.pid}` });

const engine = new TwinEngine({
  store,
  sendCommand: (cmd) => client.publish(T.cmd, JSON.stringify(cmd), { qos: 1 }),
});

const publishTime = () => client.connected && client.publish(TIME_TOPIC, String(Date.now()), { retain: true });
setInterval(publishTime, 10_000).unref();

client.on('connect', () => {
  publishTime();
  client.subscribe([T.telemetry, T.event, T.ack, T.status, T.simTruth], { qos: 1 });
  console.log(`twin connected to ${brokerUrl}`);
});
client.on('error', (err) => console.error('mqtt:', err.message));
client.on('message', (topic, payload) => {
  const text = payload.toString();
  const rx = Date.now();
  if (topic === T.status) return engine.setStatus(text, rx);
  let msg;
  try { msg = JSON.parse(text); } catch { return; }
  if (topic === T.telemetry) engine.ingestTelemetry(msg, rx);
  else if (topic === T.event) engine.ingestEvent(msg, rx);
  else if (topic === T.ack) engine.ingestAck(msg, rx);
  else if (topic === T.simTruth) {
    store.insertTruth(msg);
    if (weather === 'sim') engine.setOutdoor(msg.t_out, msg.ts, 'simulator');
  }
});

if (weather === 'openmeteo') startOpenMeteo(engine);

// ---------- simulator child ----------

let simProc = null;
if (args.sim) {
  // Warm up in-process, in lock-step with the twin, so the model has a day of history to learn from.
  // (Streaming the warm-up over MQTT at thousands of times real speed makes commands arrive late.)
  const simArgs = ['--broker', brokerUrl, '--speed', args.speed, '--seed', args.seed, '--node', args.node, '--quiet'];
  const warmH = Number(args.warmup);
  if (warmH > 0) {
    const t0 = Date.now();
    const loop = createLoop({ engine, seed: Number(args.seed), start: Date.now() - warmH * 3_600_000 });
    loop.runHours(warmH);
    const snapPath = join(dirname(args.db), 'sim-resume.json');
    writeFileSync(snapPath, JSON.stringify(loop.detach()));
    engine.latencies = []; // warm-up latencies are in simulated time; only report real ones
    engine.node = { ...engine.node, status: 'unknown', onlineSince: null, lastRx: null }; // the live node reports its own status
    simArgs.push('--resume', snapPath);
    console.log(`warm-up: simulated ${warmH} h in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  }
  simProc = spawn(process.execPath, [join(ROOT, 'simulator', 'virtual-esp32.js'), ...simArgs],
  { stdio: 'inherit' });
  simProc.on('exit', (code) => console.log(`virtual ESP32 exited (${code})`));
  console.log(`virtual ESP32 running at ${args.speed}x`);
}

// ---------- HTTP API ----------

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png' };

// Route handlers return a plain value for 200, or fail(code, message) for an error.
const STATUS = Symbol('status');
const fail = (code, error) => ({ [STATUS]: code, error });

function send(res, code, body, type = 'application/json') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
}

async function readJson(req) {
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 100_000) throw new Error('body too large');
  }
  return data ? JSON.parse(data) : {};
}

const info = () => ({
  mode: args.sim ? 'simulator' : 'hardware',
  speed: args.sim ? Number(args.speed) : 1,
  weather,
  node: args.node,
  broker: brokerUrl,
});

const routes = {
  'GET /api/info': () => info(),
  'GET /api/state': () => engine.getState(),
  'GET /api/events': () => store.recentEvents(100),
  'GET /api/history': (url) => {
    const last = engine.latest?.ts ?? store.lastTs() ?? Date.now();
    const minutes = Number(url.searchParams.get('minutes') ?? 360);
    const to = Number(url.searchParams.get('to') ?? last);
    const from = Number(url.searchParams.get('from') ?? to - minutes * 60_000);
    return store.twinHistory(from, to, Number(url.searchParams.get('points') ?? 600));
  },
  'POST /api/cmd': async (_url, req) => {
    const { dev, val } = await readJson(req);
    const errors = validateCommand({ id: 'x', dev, val });
    if (errors.length) return fail(400, errors.join('; '));
    const cmd = engine.manual(dev, val);
    return { ok: true, cmd, policies: engine.policies };
  },
  'POST /api/policies': async (_url, req) => {
    const r = engine.setPolicies(await readJson(req));
    return r.ok ? r : fail(400, r.errors.join('; '));
  },
  'POST /api/whatif': async (_url, req) => {
    const body = await readJson(req);
    const last = engine.latest?.ts ?? store.lastTs();
    if (!last) return fail(400, 'No data recorded yet.');
    const minutes = Math.min(Number(body.minutes ?? 24 * 60), 7 * 24 * 60);
    const rows = store.twinRange(last - minutes * 60_000, last).filter((r) => !r.replay);
    if (!Array.isArray(body.scenarios) || !body.scenarios.length) return fail(400, 'scenarios must be a non-empty list');
    const r = whatIf({ rows, model: engine.model, scenarios: body.scenarios.slice(0, 4) });
    return r.ok ? r : fail(400, r.error);
  },
  'POST /api/inject': async (_url, req) => {
    if (!args.sim) return fail(400, 'Fault injection only works with the simulator (--sim).');
    const body = await readJson(req);
    client.publish(T.simInject, JSON.stringify(body), { qos: 1 });
    return { ok: true };
  },
};

const http = createHttp(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    const route = routes[`${req.method} ${url.pathname}`];
    if (route) {
      const out = await route(url, req);
      return out?.[STATUS] ? send(res, out[STATUS], { error: out.error }) : send(res, 200, out);
    }
    const csv = url.pathname.match(/^\/api\/export\/(\w+)\.csv$/);
    if (csv && req.method === 'GET') {
      if (!TABLES.includes(csv[1])) return send(res, 404, { error: `tables: ${TABLES.join(', ')}` });
      res.writeHead(200, { 'Content-Type': 'text/csv', 'Content-Disposition': `attachment; filename="ecotwin-${csv[1]}.csv"` });
      for (const line of store.csv(csv[1])) res.write(line);
      return res.end();
    }
    if (req.method !== 'GET') return send(res, 404, { error: 'not found' });
    const rel = normalize(url.pathname === '/' ? '/index.html' : url.pathname).replace(/^([\\/])+/, '');
    if (rel.startsWith('..')) return send(res, 403, { error: 'forbidden' });
    const body = await readFile(join(WEB, rel));
    return send(res, 200, body, MIME[extname(rel)] ?? 'application/octet-stream');
  } catch (err) {
    if (err.code === 'ENOENT') return send(res, 404, { error: 'not found' });
    if (err instanceof SyntaxError) return send(res, 400, { error: 'body is not valid JSON' });
    console.error(err);
    return send(res, 500, { error: err.message });
  }
});

// ---------- live WebSocket ----------

const wss = new WebSocketServer({ server: http, path: '/ws' });
const broadcast = (type, data) => {
  const msg = JSON.stringify({ type, data });
  for (const ws of wss.clients) if (ws.readyState === 1) ws.send(msg);
};

let stateQueued = false;
const pushState = () => {
  if (stateQueued) return;
  stateQueued = true;
  setTimeout(() => { stateQueued = false; broadcast('state', engine.getState()); }, 250);
};

wss.on('connection', (ws) => {
  ws.send(JSON.stringify({ type: 'hello', data: { info: info(), state: engine.getState() } }));
});
engine.on('telemetry', pushState);
engine.on('status', pushState);
engine.on('policies', pushState);
// Every 30 simulated minutes, estimate what the last 24 h would have cost under basic rules
// (thermostat fan + photocell lights) and publish the saving for the dashboard's energy card.
function updateSavings(ts) {
  const rows = store.twinRange(ts - 24 * 3_600_000, ts).filter((r) => !r.replay);
  if (rows.length < 120) return;
  const actual = runScenario({ rows, model: engine.model, scenario: { name: 'actual' } });
  const base = runScenario({ rows, model: engine.model, scenario: { name: 'baseline', fan: { policy: 'thermostat', tMax: engine.policies.tMax }, light: { policy: 'photocell' } } });
  engine.savings = {
    pct: base.totalWh > 0 ? Math.round((1 - actual.totalWh / base.totalWh) * 100) : 0,
    actualWh: actual.totalWh, baselineWh: base.totalWh, hours: Math.round(rows.length / 60), ts,
  };
}
engine.on('minute', (row) => {
  if (Math.floor(row.ts / 60_000) % 30 === 0 || !engine.savings) updateSavings(row.ts);
  broadcast('minute', row);
  pushState();
});
engine.on('alert', (a) => broadcast('alert', a));
engine.on('ack', (a) => broadcast('ack', a));

http.listen(Number(args.port), () => {
  console.log(`EcoTwin dashboard: http://localhost:${args.port}`);
});

function shutdown() {
  simProc?.kill();
  client.end(true);
  store.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
