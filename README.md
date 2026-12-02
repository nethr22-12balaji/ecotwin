# EcoTwin

**A low-cost, edge-resilient digital twin for an energy-aware smart home.**

An ESP32 in a miniature two-room house is mirrored by a software twin that:
- **learns** how the room heats and cools,
- **predicts** room temperature 15 minutes ahead,
- **runs the fan early and gently** to save energy,
- **catches faulty sensors** and replaces their readings with its own estimate,
- **keeps the house safe when the network is down.**

The parts cost under ₹3,500, and the system runs on a laptop with no internet connection.

![EcoTwin dashboard: isometric live view of the house, twin autopilot decisions, climate dial, quick controls and energy savings](docs/images/dashboard.png)

## Highlights

Results from closed-loop simulation over 5 random seeds (see [experiments/results/REPORT.md](experiments/results/REPORT.md)):

| | Result |
|---|---|
| 15-minute temperature forecast | 0.133 °C error, 40% better than assuming no change |
| Fan energy vs a thermostat | 26% less at equal comfort; up to 79% less with a small comfort trade-off |
| Lighting energy vs a photocell | 28% less |
| Sensor faults detected | 79 of 80, with 0 false alarms in 15 simulated days |
| Data kept through a WiFi outage | 100% for outages up to 15 minutes |
| Network traffic | 63% fewer messages (send-on-delta) |
| Gas alarm with no network | Raised on the node within 1 second |

## Quick start

Needs [Node.js](https://nodejs.org) 20 or newer. No Python, no separate MQTT broker, no internet.

```
git clone https://github.com/nethr22-12balaji/ecotwin.git
cd ecotwin
npm install
npm start            # simulator demo → http://localhost:8080
```

`npm start` runs the MQTT broker, the twin and a virtual ESP32 at 60× speed. It first fast-forwards one simulated day, so the twin has already learned the room when the page opens. Use **System → Test scenarios** to inject a gas leak, a broken sensor or a WiFi outage, and watch the twin react.

With the real hardware (see [docs/hardware.md](docs/hardware.md)):

```
npm run hw           # MQTT broker on port 1883 + twin + Open-Meteo weather → http://localhost:8080
```

## How it works

```
 Model house ──► ESP32 node ──WiFi/MQTT──► Twin (laptop) ──WebSocket──► Dashboard
 sensors,        local safety,             learns, predicts,            live house,
 fan, pump,      send-on-delta,            decides, detects             controls,
 lights          offline buffer   ◄─────── faults            commands   charts
```

- **ESP32 node:** reads a DHT22, PIR, LDR, MQ-2, HC-SR04 and INA219. It drives a PWM fan, a relay pump, two PWM LEDs and a buzzer. The gas alarm and the tank cut-off run on the board itself.
- **Twin:**
  - a grey-box RC thermal model, identified online by least squares
  - model-predictive fan control, using the cubic fan power law
  - fault detection with CUSUM on the prediction residual, plus an absolute-humidity consistency check that separates real heat sources from broken sensors
  - a virtual sensor, an energy ledger, and a what-if replay sandbox
- **Dashboard:**
  - plain HTML, JS and SVG, with no build step and no CDN
  - an isometric live view of the house
  - a "twin autopilot" panel that explains every decision, plus forecast charts, energy, sensor health and node health

![System architecture](docs/figures/architecture.svg)

## Features

| | Feature | Code |
|---|---|---|
| F1 | Live two-way twin with acknowledged commands | `web/`, `backend/server.js` |
| F2 | Online thermal model, 15-min forecast, predictive (MPC) fan control | `backend/twin/thermal.js`, `rules.js` |
| F3 | Occupancy + daylight lighting, per-device energy ledger | `rules.js`, `energy.js` |
| F4 | Water-tank twin: fill rate, time to full/empty, auto pump, dry-run detection | `tank.js` |
| F5 | Sensor fault detection and virtual sensor | `faults.js`, `engine.js` |
| F6 | Edge safety and offline buffer with replay | `simulator/node-logic.js`, `firmware/` |
| F7 | Send-on-delta telemetry | `node-logic.js`, `firmware/` |
| F8 | What-if sandbox | `whatif.js` |

## Commands

| Command | What it does |
|---|---|
| `npm start` | Full simulator demo (options: `node backend/server.js --help`) |
| `npm run hw` | Twin for the real ESP32 |
| `npm test` | 34 unit and closed-loop tests |
| `npm run experiments` | Runs experiments E2–E7 and writes `experiments/results/` (report, CSVs, SVG figures; ~5 min) |
| `npm run e1 -- --label hardware-wifi` | E1: command round-trip latency against a running node |
| `npm run broker` / `sim` / `monitor` / `cmd` / `inject` | Individual pieces, for debugging |

## Repository layout

```
shared/          MQTT contract (topics, payloads, thresholds) + psychrometrics
simulator/       house physics, node logic (mirrors the firmware), virtual ESP32
backend/         server (MQTT bridge, REST, WebSocket), SQLite store, weather
backend/twin/    thermal model, fault detection, tank, energy, policies, what-if, engine
web/             dashboard (isometric house, charts, pages)
firmware/        ecotwin_node (ESP32 firmware), hw_test (wiring check)
experiments/     headless harness, E1–E7, results/
docs/            topic contract, hardware guide, paper notes, demo script, figures
test/            node:test suites
```

## Hardware

Everything needed to build the physical node is in [docs/hardware.md](docs/hardware.md): parts list, pin map, voltage dividers, power design and budget, assembly order with a test at each step, flashing, troubleshooting and calibration.

To flash: copy `firmware/ecotwin_node/config.example.h` to `config.h`, add your WiFi details and the laptop's IP address, and upload it with the Arduino IDE (ESP32 core 2.x–4.x). `config.h` is ignored by git, so your WiFi password is never committed.

**Safety:** every load runs at 5 V DC, with no mains voltage. Use a protection board for the Li-ion cells.

## Status

Software, firmware, hardware design and simulation experiments are complete. The physical prototype is being built: next come hardware latency (E1), sensor calibration and real-world tests.

## Acknowledgements

Weather data from [Open-Meteo](https://open-meteo.com). MQTT broker: [Aedes](https://github.com/moscajs/aedes). Client: [MQTT.js](https://github.com/mqttjs/MQTT.js).
