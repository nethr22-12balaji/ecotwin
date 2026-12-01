# EcoTwin experiment results

Generated 2026-12-01 19:14 by `npm run experiments`. Simulator seeds: 1, 2, 3, 4, 5. All values are mean ± standard deviation across seeds.

> These results come from the physics-based simulator, not the physical model house. Label them as simulation results in the paper, and add the hardware measurements (E1 latency, calibration) from week 2 separately.

## E2: Thermal twin prediction accuracy

Model learned online from days 1–2, frozen, then tested on day 3 (open-loop 5/10/15-minute predictions with recorded inputs), 5 seeds. Ground truth is the simulator's true room temperature. Baseline: persistence (temperature stays the same).

| Horizon | Twin RMSE (°C) | Persistence RMSE (°C) | Improvement |
|---|---|---|---|
| 5 min | 0.088 ± 0.005 | 0.112 ± 0.005 | 21% |
| 10 min | 0.108 ± 0.007 | 0.163 ± 0.012 | 34% |
| 15 min | 0.133 ± 0.010 | 0.221 ± 0.017 | 40% |

Sensor noise floor (DHT22 reading vs truth): RMSE 0.086 °C.

Learned parameters (seed 1): a = 0.02173, b = 0.254, c = 0.004936, d = 0.007421, e = 0.01662.

![E2](fig-e2-prediction.svg)

## E3: Predictive fan control vs thermostat

Closed loop, 3 days per run after a 1-day learning period, comfort limit 29 °C, an evening heat source daily, 5 seeds. Discomfort uses ground-truth temperature while someone is home.

| Policy | Fan energy (Wh / 3 days) | Discomfort (°C·h) | Fan running (h) | Fan changes per day |
|---|---|---|---|---|
| thermostat | 21.96 ± 3.58 | 14.07 ± 3.93 | 14.6 ± 2.4 | 7.9 ± 1.6 |
| predictive | 4.51 ± 0.91 | 15.70 ± 3.82 | 14.2 ± 2.2 | 29.1 ± 7.6 |

Predictive control changes fan energy by **−79%** relative to the thermostat.

![E3](fig-e3-fan.svg)

### E3b: Energy–comfort trade-off

The predictive controller's energy weight λ sets the trade-off (3 seeds, same scenario as E3). Default λ = 0.2.

| λ | Fan energy (Wh / 3 days) | Discomfort (°C·h) |
|---|---|---|
| 0.02 | 17.65 ± 2.51 | 17.08 ± 1.41 |
| 0.05 | 13.49 ± 2.00 | 17.28 ± 1.34 |
| 0.1 | 8.68 ± 1.11 | 17.71 ± 1.36 |
| 0.2 | 5.12 ± 0.49 | 18.33 ± 1.36 |
| 0.5 | 2.44 ± 0.33 | 19.45 ± 1.41 |
| thermostat (same 3 seeds) | 23.90 ± 3.13 | 16.77 ± 1.47 |

![E3b](fig-e3b-tradeoff.svg)

## E4: Lighting policies

Closed loop, 3 days per run, 5 seeds. "Under-lit" counts minutes when someone is home and awake, it is dark, and the lights are off (ground truth).

| Policy | Light energy (Wh / 3 days) | Saving vs photocell | Under-lit minutes per day |
|---|---|---|---|
| photocell | 5.16 ± 0.07 | – | 0.0 ± 0.0 |
| timer | 1.80 ± 0.00 | 65% | 87.3 ± 18.9 |
| smart | 3.74 ± 0.26 | 28% | 0.8 ± 0.5 |

![E4](fig-e4-lights.svg)

## E5: Fault detection

Each fault injected for 60 minutes at 10:00 and 19:00 on day 2, 5 seeds (n = 10 per row). Time to detect is from injection to the first correct alert.

| Injected condition | Detected | Time to detect (min) | Misclassified | Error while faulty: raw sensor → twin (°C) |
|---|---|---|---|---|
| Temp sensor offset +3 °C | 10/10 | 3.0 ± 0.0 | – | 3.00 → 0.33 |
| Temp sensor drift 3 °C/h | 9/10 | 32.0 ± 5.5 | – | 2.27 → 0.48 |
| Temp sensor stuck | 10/10 | 19.2 ± 2.4 | – | 0.57 → 0.13 |
| Temp sensor dead | 10/10 | 2.0 ± 0.0 | – | – |
| Level sensor noisy | 10/10 | 0.4 ± 0.2 | – | – |
| Pump dry run | 10/10 | 1.0 ± 0.0 | – | – |
| Gas leak (node, local) | 10/10 | 0.6 ± 0.0 | – | – |
| Real heat source (should NOT be a fault) | 10/10 | 6.0 ± 0.0 | 0/10 called sensor fault | – |

False alarms on 15 clean simulated days: **0** (0.00 per day).

The last column shows the virtual sensor at work: after detection, the twin's estimate replaces the faulty reading.

![E5](fig-e5-detect.svg)

## E6: Offline resilience

WiFi outages of different lengths (3 seeds each). "Recovered" = readings the twin received (live + replayed) divided by readings the node produced during and just after the outage. Ring buffer: 600 messages.

| Outage | delta: msgs produced | delta: recovered | fixed: msgs produced | fixed: recovered |
|---|---|---|---|---|
| 1 min | 74 | 100.0% | 180 | 100.0% |
| 5 min | 166 | 100.0% | 420 | 100.0% |
| 15 min | 398 | 100.0% | 1020 | 70.7% |
| 30 min | 766 | 85.9% | 1920 | 37.6% |
| 60 min | 1454 | 45.2% | 3720 | 19.4% |

Gas alarm during an outage: the node raised the alarm locally **within the same 1-second sample** after the gas crossed the threshold (n = 5; 1-second sampling). A cloud-only design cannot react at all while offline.

## E7: Send-on-delta telemetry

24 hours per run, 5 seeds. Reconstruction error compares every 1-second sample with the value the twin holds (last message received).

| Mode | Messages per hour | Bytes per hour | Temp error RMSE (°C) | Max temp error (°C) | Daylight error RMSE | Level error RMSE (cm) |
|---|---|---|---|---|---|---|
| fixed | 3600 ± 0 | 626104 ± 562 | 0.000 ± 0.000 | 0.00 ± 0.00 | 0.000 ± 0.000 | 0.00 ± 0.00 |
| delta | 1321 ± 14 | 229965 ± 2696 | 0.053 ± 0.000 | 0.10 ± 0.00 | 0.011 ± 0.000 | 0.18 ± 0.00 |

Send-on-delta sends **63% fewer messages** while keeping the temperature the twin sees within the 0.2 °C threshold.

![E7](fig-e7-messages.svg)
