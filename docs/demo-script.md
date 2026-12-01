# EcoTwin demo script (8–10 minutes)

For the project review / viva. Practise it twice. Every step works with the simulator alone, so you have a full fallback if the hardware misbehaves on the day.

## Before you start (5 minutes before)

- [ ] Laptop on charger, sleep disabled, notifications off.
- [ ] Hardware run: `npm run hw`, ESP32 powered, OLED shows `W+ M+`. Simulator run: `npm start` (warms up in ~2 s).
- [ ] Dashboard open at http://localhost:8080, browser zoom so the floor plan and tiles fit on screen.
- [ ] Second tab: `experiments/results/REPORT.md` (or the paper figures) for the results part.
- [ ] Hardware: unlit lighter ready for the gas test, hair dryer or desk lamp for the heat test, phone hotspot as a spare network.

## 1. The problem (1 min, no screen)

"Smart homes today mostly react: a sensor crosses a threshold and something switches. A **digital twin** keeps a live virtual copy that can *predict* what will happen and *test* changes first. Existing twins are built for big commercial buildings and are expensive. Cheap smart-home projects are just dashboards. EcoTwin is a twin for a home that costs under ₹3,500."

## 2. Live mirror (1 min): dashboard top

- Point at the floor plan: "Every reading here is live from the ESP32." Wave at the PIR: the PIR dot turns green and the lights come on if it's dark.
- Cover the LDR: the window turns dark and the light brightens.
- Drag the **Kitchen light** slider: the real LED follows. "Commands are confirmed: the node sends an acknowledgement, and Twin health shows the round-trip time."

## 3. Prediction and predictive control (2 min): Room temperature chart

- "The orange dashed line is the twin's **15-minute forecast**. It learned the room's thermal behaviour itself from the data: these five numbers in Twin health."
- Heat test: point a hair dryer / lamp at the house (simulator: **Test scenarios → Heat source**).
- Watch the forecast rise above the comfort limit. The fan starts **early at low speed**.
- "Fan power grows with the cube of speed, so half speed uses one-eighth the power. Starting early and gently is cheaper than waiting and blasting. In our experiments that saved **26% fan energy at the same comfort**, and up to 79% if you accept slightly warmer rooms."
- Alerts: the twin labels this a **disturbance** (a real heat source), not a sensor fault. "It knows because humidity agreed. That's the next part."

## 4. Fault detection and virtual sensor (2 min)

- Simulator: **Temp sensor +3 °C**. Hardware: hold the DHT22 between your fingers to warm only the sensor. This one may be classed as a disturbance, so the simulator is the reliable version.
- Within ~3 minutes: WARNING "Temperature sensor fault (reads_high)". The temperature tile switches to **virtual sensor**, and the chart shows the measured line jumping while the twin estimate stays on the true value.
- "With one sensor, how do we know it's lying? Real air keeps its moisture when it warms, so absolute humidity stays constant. A broken temperature reading makes the computed moisture jump. That is physically impossible, so it must be the sensor."
- Optional: **Temp sensor dead** (or unplug the DHT22 data wire): detected in 2 minutes.

## 5. Safety without the network (1.5 min)

- Turn off the WiFi / router (simulator: **WiFi outage**). The header shows **node offline** and the banner explains it.
- Gas test: unlit lighter at the MQ-2 for 1–2 s (simulator: **Gas leak**). The buzzer sounds and the fan goes to 100% **with no network**. The OLED shows GAS ALARM.
- Turn WiFi back on: node online, and the buffered readings are replayed (Twin health → "replayed" count). "Nothing was lost: the node kept a buffer and sent it when it reconnected."

## 6. What-if sandbox (1 min)

- Click **Compare policies**. "Before changing anything in the real house, we replay the last day through the twin under three rule sets." Point at the −% column.

## 7. Results summary (1 min): REPORT.md or the paper

Three numbers to say out loud:
- Forecast error **0.13 °C** at 15 minutes, 40% better than assuming no change.
- **26%** less fan energy at equal comfort, **28%** less lighting energy.
- Every injected fault detected, **0 false alarms** in 15 days. **100%** data recovered after outages of up to 15 minutes. **63%** less network traffic.

---

## Likely questions and answers

**Is this really a digital twin, or a dashboard?**
It has all three defining parts: automatic two-way data flow (sensors in, commands out), a model that predicts (thermal model, tank model), and the ability to test changes before applying them (what-if). Kritzinger et al. separate a "digital shadow" (one-way) from a twin (two-way). We are two-way.

**Why a simulator? Aren't the results fake?**
The simulator lets us run 15+ days and 80 fault injections with ground truth in minutes, which is impossible on hardware in a week. The *same twin code* runs against the real ESP32. We label simulator results as simulation and validate on hardware with latency, calibration and the manual heat/gas/outage tests.

**How does the model learn?**
Least squares on the last 48 hours of minute data, refitted every 30 minutes. Five parameters with physical meaning: heat loss to outside, fan cooling, occupant heat, solar gain, offset. Fits that break physics (e.g. a fan that heats) are rejected.

**Why not machine learning / LSTM?**
Five interpretable parameters learn from a day of data, run on an ESP32-class budget, and can't produce physically impossible behaviour. A neural network needs far more data and can't explain itself. It's listed as future work.

**What if the humidity sensor is the broken one?**
Then the consistency check can't separate the cases, and we say so in Limitations. In a DHT22 both readings come from one chip, so a dead chip shows up as no data, which is detected separately.

**Why MQTT?**
Lightweight publish/subscribe designed for small devices. It has a built-in "Last Will" message that tells the twin when the node disappears, and the broker runs locally so nothing depends on the internet.

**What happens if the laptop crashes?**
The node keeps running its safety rules (gas alarm, tank cutoff) and buffers data. Comfort automation pauses until the twin is back. That split is deliberate: safety on the edge, optimisation in the twin.

**What's the biggest energy user?**
The MQ-2 gas sensor heater, about half the node's power. Turning it on and off would save battery but leave gaps in gas detection. That's a safety trade-off we discuss.

**How does it scale to a real house?**
More nodes (one per room) on the same broker with per-room models, smart plugs instead of DC loads, and the same twin code. The contract already includes a node id.
