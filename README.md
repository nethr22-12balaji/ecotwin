# EcoTwin

A low-cost, edge-resilient digital twin for energy-aware smart homes.

An ESP32 in a miniature two-room house is mirrored by a software twin that **learns** the room's thermal behaviour, **predicts** 15 minutes ahead, **plans** fan use to save energy, **detects** faulty sensors and replaces them with its own estimate, and **keeps the house safe** when the network is down.

## Quick start

Needs Node.js 20+ (no Python, no Mosquitto, no internet required).

```
npm install
npm start            # simulator demo → http://localhost:8080
```

`npm start` runs the MQTT broker, the twin and a virtual ESP32 at 60× speed. It first fast-forwards one simulated day so the twin has already learned the room when the dashboard opens.

With the real hardware (see [docs/hardware.md](docs/hardware.md)):

```
npm run hw           # broker on port 1883 + twin + Open-Meteo weather → http://localhost:8080
```

## Features

| | Feature | Where |
|---|---|---|
| F1 | Live two-way twin: animated floor plan, controls with acknowledgements | `web/`, `backend/server.js` |
| F2 | Grey-box thermal model learned online; 15-min forecast; predictive (MPC) fan control using the fan affinity law | `backend/twin/thermal.js`, `rules.js` |
| F3 | Occupancy + daylight lighting; per-device energy ledger | `rules.js`, `energy.js` |
| F4 | Water-tank twin: rate, time-to-full/empty, auto pump, dry-run detection | `tank.js` |
| F5 | Sensor fault detection (CUSUM + humidity consistency) and virtual sensor | `faults.js`, `engine.js` |
| F6 | Edge safety (gas alarm, pump cutoff) on the node; offline buffer + replay | `simulator/node-logic.js`, `firmware/` |
| F7 | Send-on-delta telemetry | `node-logic.js`, `firmware/` |
| F8 | What-if sandbox: replay recorded days under other policies | `whatif.js` |

## Commands

| Command | What it does |
|---|---|
| `npm start` | Full simulator demo (options: `node backend/server.js --help`) |
| `npm run hw` | Twin for the real ESP32 |
| `npm test` | 34 unit + closed-loop tests |
| `npm run experiments` | Runs E2–E7 on the simulator and writes `experiments/results/REPORT.md`, CSVs and SVG figures (~5 min) |
| `npm run e1 -- --label hardware` | E1: command round-trip latency against a running node |
| `npm run broker` / `sim` / `monitor` / `cmd` / `inject` | Individual pieces, for debugging (see below) |

Debugging with separate pieces:

```
npm run broker
npm run sim -- --speed 60
npm run monitor                 # every MQTT message, checked against the contract
npm run cmd -- fan 0.5          # send one command, print the round trip
npm run inject -- gas_leak 120  # simulator fault injection (npm run inject lists them all)
```

## Layout

```
shared/          MQTT contract (topics, payload rules, thresholds) + psychrometrics
simulator/       house physics, node logic (mirrors the firmware), virtual ESP32
backend/         server (MQTT bridge, REST, WebSocket), SQLite store, weather
backend/twin/    thermal model, fault detection, tank, energy, policies, what-if, engine
web/             dashboard (plain HTML/JS/SVG, no build step, works offline)
firmware/        ecotwin_node (real firmware), hw_test (wiring check)
experiments/     headless harness, E1–E7, results/
docs/            topic contract, hardware guide, paper notes, demo script, figures
```

## Data export

The dashboard links to CSV exports of every table (`/api/export/twin.csv`, `telemetry`, `events`, `commands`).
Use them for hardware-run figures in the paper. Simulator results are in `experiments/results/`.

## Week 2: moving to hardware

1. Build and test the wiring with `firmware/hw_test` ([docs/hardware.md](docs/hardware.md) §4).
2. Copy `firmware/ecotwin_node/config.example.h` → `config.h`, fill in WiFi and the laptop IP, upload.
3. `npm run hw`, open the dashboard. Let it log for 1–2 days so the thermal model learns the real house.
4. Run `npm run e1 -- --label hardware-wifi`, do the calibration checklist, and repeat the heat, gas and outage tests by hand (unplug the router for the outage).
