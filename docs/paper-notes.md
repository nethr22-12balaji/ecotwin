# EcoTwin: paper notes (IMRAD)

Working material for writing the paper. Numbers come from `experiments/results/REPORT.md` (simulation, 5 seeds, mean ± SD).
Re-run `npm run experiments` after any code change and update the numbers here. Add the hardware numbers from week 2 where marked **[HW]**.

**Working title:** *EcoTwin: A Low-Cost, Edge-Resilient Digital Twin for Energy-Aware Smart Homes with Model-Based Sensor Fault Detection*

## Abstract (draft, ~200 words)

Digital twins promise energy savings and predictive maintenance in buildings, but most published systems target commercial buildings, rely on costly sensing, or are dashboards without a predictive model. We present EcoTwin, a digital twin of a miniature smart home built from an ESP32 and commodity sensors costing under ₹3,500. The twin identifies a grey-box thermal model of the room online, forecasts temperature 15 minutes ahead, and uses a model-predictive fan controller that exploits the cubic fan power law. A model-based detector combining CUSUM on the prediction residual with an absolute-humidity consistency check separates sensor faults from real disturbances, and a virtual sensor replaces faulty readings. Safety functions run on the node, which buffers data during network outages and replays it on reconnection, and send-on-delta telemetry reduces traffic. In simulation over five seeds, the twin's 15-minute forecast error was 0.133 °C (40% below persistence). Predictive fan control used 26% less energy than a thermostat at equal comfort, and up to 79% less at a small comfort cost. Occupancy- and daylight-aware lighting saved 28%. All injected sensor faults were detected with zero false alarms over 15 days. No data was lost in outages of up to 15 minutes, and telemetry traffic fell by 63%. **[HW: add one sentence on the physical prototype's measured latency and calibration.]**

**Keywords:** digital twin, smart home, IoT, ESP32, MQTT, model predictive control, fault detection, edge computing, energy efficiency

## 1. Introduction

**Paragraph plan**
1. Homes use a large share of electricity. In India, cooling (fans) and water pumping are everyday loads. Automation helps, but most smart homes are reactive rule systems.
2. A digital twin is a virtual model kept in sync with a physical system that can *predict* and *test* (cite Grieves; Kritzinger et al. distinguish digital model, shadow and twin by data-flow direction).
3. The gap (cite the reviews): building DTs are mostly commercial, BIM-based and expensive; low-cost ESP32/MQTT smart homes are monitoring dashboards without a model; fault-tolerant twin work needs redundant sensors; resilience to network loss is rarely evaluated.
4. **Contributions** (number these in the paper):
   1. A complete open low-cost twin (hardware < ₹3,500) with a live two-way mirror, online-identified thermal model and 15-minute forecast.
   2. A predictive fan controller using the fan affinity law, evaluated against a thermostat with an explicit energy–comfort trade-off.
   3. A single-sensor fault detector (CUSUM + absolute-humidity consistency) that distinguishes sensor faults from real disturbances, with a model-based virtual sensor.
   4. An edge-resilient design (local safety rules, buffered replay, send-on-delta), quantified under outages.
   5. A reproducible evaluation harness (seeded simulator, closed loop) and a what-if sandbox.

## 2. Related work

| Work | What it does | Gap EcoTwin addresses |
|---|---|---|
| Corssac & Wickboldt, arXiv 2212.14238 | Smart-home twin proof of concept; heating simulation | No fault detection, outage handling, or quantitative evaluation |
| Low-cost ESP32/MQTT homes (Zenodo 19120352; EAI IoT; IIETA) | Cheap monitoring/control | No predictive model; not twins in the strict sense |
| DT reviews: Energy & Built Environment 2024; Applied Sciences 2023; Energy Informatics | Thermal comfort and energy DTs | Mostly commercial, BIM-based; weak energy prediction; few sensors |
| Fault-tolerant IoT twins, arXiv 2505.24047 | Twin replaces failed sensor | Needs triplicated sensors |
| Hybrid DT + LSTM anomaly detection (CEUR Vol-4155) | Physics + deep learning | Heavy compute; EcoTwin is lightweight |
| Local-first practice (Home Assistant, ESPHome) | Offline automations | Not evaluated; no twin resynchronisation |

> Verify every reference (authors, year, venue) before citing. Add 8–12 more: MQTT, send-on-delta (Miskowicz), CUSUM (Page 1954), grey-box RC building models, MPC for HVAC, fan affinity laws, occupancy-based lighting control.

## 3. Methods

### 3.1 System architecture
Figure: `docs/figures/architecture.svg`. Three layers: ESP32 node (edge), MQTT broker on the LAN, twin on a laptop (Node.js), and a browser dashboard over WebSocket. Topic contract: `docs/topic-contract.md`.

### 3.2 Hardware
Figure: `docs/figures/hardware-block.svg`. Table of parts and pins: `docs/hardware.md` §1–2.
- Sensors: DHT22, HC-SR501 PIR, LDR, MQ-2, HC-SR04, INA219. Actuators: DC fan (PWM via L9110S/IRLZ44N), pump via relay, 2 PWM LEDs, buzzer.
- Power: 2S Li-ion (7.4 V, 19.2 Wh) → BMS → buck 5 V. Budget: ~1.4 W average, ~5.3 W peak, ~11–12 h runtime. The MQ-2 heater is ~54% of average power.
- Cost table **[HW: fill in actual prices paid]**.

### 3.3 Node firmware (edge)
- Samples at 1 Hz (DHT22 every 2 s). Send-on-delta thresholds: 0.2 °C, 1 %RH, 0.05 lux, 50 ADC (gas), 0.5 cm, 150 mW; 30 s heartbeat.
- Local rules: gas ≥ 1500 → buzzer + fan 100% (clear < 1200, hysteresis); pump off at ≥ 95% tank.
- Offline: MQTT Last Will marks the node offline; 600-message ring buffer replayed in order with a `replay` flag on reconnection.
- Clock: NTP, or the twin's retained `ecotwin/time` when there is no internet.

### 3.4 Thermal model (F2)
Discrete grey-box (first-order RC) model, Δt = 1 min:

  T[k+1] = T[k] + a(T_out − T[k]) − b·u_e[k](T[k] − T_out) + c·occ[k] + d·L[k] + e

where u_e = u if u ≥ 0.15 (fan stall) else 0; occ = PIR motion in the last 15 min; L = LDR reading (solar proxy); T_out from Open-Meteo.
Identified by ridge least squares on a rolling 48 h window, refitted every 30 min. Fits are rejected unless a > 0 and b ≥ 0 (physical plausibility). b is held at its prior until ≥ 30 fan-on minutes exist (identifiability: the fan term cannot be learned without excitation).
State estimate: Luenberger-style observer T̂ ← T̂⁻ + L(y − T̂⁻), L = 0.15.

### 3.5 Predictive fan control
Every minute, for u ∈ {0, 0.2, …, 1}, simulate 15 steps and minimise

  J(u) = Σ_k w·max(0, T̂_k − T_max)² + λ·P_rated·u_e³·Δt

The fan affinity law (P ∝ n³) makes an early, gentle start cheaper than a late full-speed one. Hysteresis: step ≥ 0.2, minimum dwell 5 min. Off when unoccupied. Baseline: bang-bang thermostat (on at T_max, off at T_max − 0.5 °C, occupied only).

### 3.6 Lighting (F3) and tank (F4)
- Smart lighting: on only if motion in the last 5 min; level = (target − daylight)/0.12, where daylight = LDR − 0.12·current level (removes the LED's own light from the reading). Baselines: photocell (dusk-to-dawn), timer 18–23 h.
- Tank: level from HC-SR04 with a Hampel filter (median ± max(3 cm, 3·1.4826·MAD)); fill rate by least squares over 5 min; auto pump 20% → 90%; dry run if pumping ≥ 60 s with rate < 0.01 cm/s.

### 3.7 Fault detection and virtual sensor (F5)
- No data: null readings ≥ 2 min. Stuck: identical readings ≥ 10 min while the model expects ≥ 0.4 °C change.
- Residual r = y − T̂⁻; two-sided CUSUM S⁺ = max(0, S⁺ + r − k), S⁻ likewise; k = 0.2 °C, h = 2.0 °C·min.
- **Classification (key idea):** when CUSUM fires, collect 3 more minutes. Compute absolute humidity AH(T, RH) (Magnus formula). Real air keeps its moisture when heated, so AH stays constant. A temperature-sensor error makes the computed AH jump. If |ΔAH| ≥ 6% + 60/RH % (the second term allows for RH sensor noise in dry air) → sensor fault, else → real disturbance.
- While faulty, control uses T̂ propagated open-loop (virtual sensor). Recovery after 5 plausible minutes.

### 3.8 Evaluation method
- Seeded physics simulator (`simulator/house.js`): RC room with 2 h envelope time constant, solar and occupant gains, fan ventilation, Magnus-consistent humidity, occupancy Markov chain matched to an hourly schedule, tank use events, sensor noise/quantisation like the real parts.
- Closed loop with the *same* twin code as the live system (`experiments/harness.js`), 5 seeds, 1 learning day + 3 test days. Ground truth comes from the simulator.
- Hardware validation **[HW]**: E1 latency over WiFi, calibration table (`docs/hardware.md` §7), manual heat/gas/outage tests.

## 4. Results

**E2: forecast accuracy** (fig-e2-prediction.svg)

| Horizon | Twin RMSE | Persistence RMSE | Improvement |
|---|---|---|---|
| 5 min | 0.088 ± 0.005 °C | 0.112 ± 0.005 °C | 21% |
| 10 min | 0.108 ± 0.007 °C | 0.163 ± 0.012 °C | 34% |
| 15 min | 0.133 ± 0.010 °C | 0.221 ± 0.017 °C | 40% |

Sensor noise floor: 0.086 °C.

**E3: fan control** (fig-e3-fan.svg, fig-e3b-tradeoff.svg)

| Controller | Fan energy (Wh/3 d) | Discomfort (°C·h) |
|---|---|---|
| Thermostat (5 seeds) | 21.96 ± 3.58 | 14.07 ± 3.93 |
| Predictive, λ = 0.2 (5 seeds) | 4.51 ± 0.91 (−79%) | 15.70 ± 3.82 |

Trade-off on matched seeds (3): thermostat 23.90 Wh / 16.77 °C·h; λ = 0.02 → 17.65 Wh (**−26%**) / 17.08 °C·h (+2%, within SD); λ = 0.2 → 5.12 Wh (−79%) / 18.33 °C·h (+9%).
Fan changes per day: thermostat 7.9, predictive 29.1 (with 5-min dwell).

**E4: lighting** (fig-e4-lights.svg)

| Policy | Wh / 3 days | Saving | Under-lit min/day |
|---|---|---|---|
| Photocell | 5.16 ± 0.07 | – | 0.0 |
| Timer 18–23 h | 1.80 ± 0.00 | 65% | 87.2 ± 18.9 |
| Smart (EcoTwin) | 3.74 ± 0.26 | 28% | 0.8 ± 0.5 |

**E5: fault detection** (fig-e5-detect.svg), n = 10 per fault

| Fault | Detected | Time to detect | Error raw → twin |
|---|---|---|---|
| Offset +3 °C | 10/10 | 3.0 min | 3.00 → 0.33 °C |
| Drift 3 °C/h | 9/10 | 32.0 ± 5.5 min | 2.27 → 0.48 °C |
| Stuck | 10/10 | 19.2 ± 2.4 min | 0.57 → 0.13 °C |
| Dead (no data) | 10/10 | 2.0 min | – |
| Noisy level sensor | 10/10 | 0.4 min | – |
| Pump dry run | 10/10 | 1.0 min | – |
| Gas leak (local) | 10/10 | 0.6 min | – |
| Real heat source | 10/10 as disturbance | 6.0 min | 0/10 misclassified as a fault |

False alarms: 0 in 15 clean days.

**E6: outages**: send-on-delta recovered 100% of readings for outages ≤ 15 min, 85.9% at 30 min, 45.2% at 60 min (buffer limit). Fixed-rate: 100% only up to 5 min. Gas alarm while offline: raised locally within the same 1-s sample.

**E7: send-on-delta**: 1321 vs 3600 messages/h (−63%), 230 vs 626 kB/h; twin-held temperature error RMSE 0.053 °C (max 0.10 °C).

**E1: latency**: localhost/simulator baseline 2.5 ms mean, 3 ms p95. **[HW: WiFi round trip with the ESP32]**

## 5. Discussion

- **Why prediction saves energy:** cubic fan power plus a 15-min horizon lets the controller run longer at lower speed (fan running hours were almost equal, 14.2 vs 14.6 h, while energy fell ~79%). Honest framing: at equal comfort the saving is ~26%. Larger savings trade some comfort, and λ exposes that choice to the user.
- **Humidity consistency** is a cheap physical prior that lets one sensor (DHT22) check itself, with no redundant hardware. It caught every offset with zero false alarms and never mistook a real heat source for a fault.
- **Edge safety:** the gas alarm does not depend on the network. That is a design requirement for safety, not an optimisation.
- **Energy insight:** the MQ-2 heater is the node's largest load (~54%). Duty-cycling it would extend battery life, but gas detection would then have gaps.
- **Limitations** (say these plainly):
  - Main results are from a calibrated simulator. Hardware validation is limited to a miniature model (**[HW]**).
  - The thermal model is first-order and single-zone. A miniature house has much faster dynamics than a real room.
  - Comfort is measured as degree-hours above a fixed limit, not a full comfort index (PMV).
  - Slow drift is detected late (~32 min, ~1.6 °C error), and 1 of 10 drifts was missed within 90 min. The humidity check assumes the RH channel is healthy.
  - The buffer covers ~15 min of outage in delta mode. PubSubClient publishes at QoS 0, so delivery relies on TCP plus replay.
  - What-if results are model-based estimates.
- **Future work:** multi-zone and multi-node; learning occupancy schedules for pre-cooling before arrival; flash-backed buffer for longer outages; real AC appliances via smart plugs; solar + battery scheduling.

## 6. Conclusion (3–4 sentences)
Restate the problem, what EcoTwin does, the three strongest numbers (−26% fan energy at equal comfort / −28% lighting, all faults detected with 0 false alarms, 100% data recovery for outages ≤ 15 min, −63% traffic), and that it costs under ₹3,500 and is open source.

## Figures and tables checklist

| # | Content | File |
|---|---|---|
| Fig. 1 | System architecture | docs/figures/architecture.svg |
| Fig. 2 | Hardware and power | docs/figures/hardware-block.svg |
| Fig. 3 | Dashboard screenshot | take from the running demo **[HW: with real data]** |
| Fig. 4 | Photo of the model house | **[HW]** |
| Fig. 5 | Forecast vs actual | experiments/results/fig-e2-prediction.svg |
| Fig. 6 | Energy–comfort trade-off | experiments/results/fig-e3b-tradeoff.svg |
| Fig. 7 | Fault detection times | experiments/results/fig-e5-detect.svg |
| Table | Parts and cost | docs/hardware.md |
| Tables | E2–E7 | above |

SVGs open in any browser. For Word/LaTeX, export them as PNG (Inkscape, or open in Edge and screenshot) or PDF.
