# EcoTwin MQTT contract (v1)

Every part of EcoTwin talks through these topics: the ESP32 firmware, the virtual ESP32 and the twin backend.
The machine-readable version is [`shared/contract.js`](../shared/contract.js). If you change one, change both.

Node id is `node1`. All timestamps (`ts`) are **epoch milliseconds**. The ESP32 gets real time from NTP
(`configTime(19800, 0, "pool.ntp.org")` for IST). If the network has no internet, the node sets its clock from `ecotwin/time` instead.

## Topics

| Topic | Direction | QoS | Retained | Payload |
|---|---|---|---|---|
| `ecotwin/node1/telemetry` | node → twin | 0 (1 when replaying) | no | Sensor readings + actuator states |
| `ecotwin/node1/event` | node → twin | 1 | no | Something happened on the node |
| `ecotwin/node1/cmd` | twin → node | 1 | no | Set one actuator |
| `ecotwin/node1/ack` | node → twin | 1 | no | Result of a command |
| `ecotwin/node1/status` | node → broker | 1 | **yes** | `online` / `offline` (also the MQTT Last Will) |
| `ecotwin/time` | twin → node | 0 | yes | Laptop clock (epoch ms) every 10 s. Used when NTP is unreachable |
| `ecotwin/node1/sim/inject` | tools → simulator | 1 | no | Simulator only: fault injection |
| `ecotwin/node1/sim/truth` | simulator → tools | 0 | no | Simulator only: ground truth for experiments |

## Telemetry

```json
{
  "ts": 1796128200000, "seq": 41,
  "t": 28.4, "rh": 61.2, "lux": 0.42, "gas": 401, "lvl": 12.3, "pir": 1, "p_mw": 1250,
  "act": { "fan": 0.5, "pump": 0, "light1": 1, "light2": 0, "buzzer": 0 },
  "why": "delta"
}
```

| Field | Unit / range | Sensor | Notes |
|---|---|---|---|
| `t` | °C, 1 decimal, or `null` | DHT22 | `null` when the read fails (NaN). Never send a stale value as fresh |
| `rh` | %RH, 1 decimal, or `null` | DHT22 | Same rule as `t` |
| `lux` | 0..1, 2 decimals | LDR | `analogRead / 4095`, brighter = higher |
| `gas` | 0..4095 raw ADC | MQ-2 | Through a voltage divider to stay under 3.3 V |
| `lvl` | cm of water, 1 decimal, or `null` | HC-SR04 | `lvl = 25 − distance_cm`. `null` if distance < 2 cm or > 30 cm |
| `pir` | 0 or 1 | PIR | Current output |
| `p_mw` | mW | INA219 | Total 5 V rail power. Estimate from duty × rated power if no INA219 |
| `act` | 0..1 per device | — | What the node is actually driving right now |
| `seq` | integer | — | +1 per telemetry message; lets the twin count lost messages |
| `rssi` | dBm, integer, optional | ESP32 WiFi | Signal strength, for the node health panel |
| `why` | `first` `delta` `change` `heartbeat` `fixed` | — | Why this message was sent |
| `replay` | `true` (optional) | — | Present only on messages sent from the offline buffer |

## Send-on-delta (F7)

Sample every 1 s (DHT22 every 2 s). Publish when **any** of these is true, compared with the last *published* message:

| Rule | Threshold |
|---|---|
| First message after boot | — |
| Any actuator changed, or PIR changed | — |
| A value became `null` or stopped being `null` | — |
| `t` moved | ≥ 0.2 °C |
| `rh` moved | ≥ 1.0 %RH |
| `lux` moved | ≥ 0.05 |
| `gas` moved | ≥ 50 |
| `lvl` moved | ≥ 0.5 cm |
| `p_mw` moved | ≥ 150 mW |
| Nothing sent for | 30 s (heartbeat) |

Fixed mode (the experiment baseline) publishes every sample.

## Commands and acks

```json
cmd: { "id": "c42", "dev": "fan", "val": 0.45, "ts": 1796148768034 }
ack: { "id": "c42", "dev": "fan", "val": 0.45, "cmd_ts": 1796148768034, "ok": true, "ts": 1796128381000 }
```

Devices: `fan`, `light1`, `light2` take 0..1 (PWM duty). `pump`, `buzzer` take 0 or 1.
The ack echoes `cmd_ts` so the twin can measure round-trip latency with its own clock.

Rejections (`ok: false`) and their `reason`:

| Reason | When |
|---|---|
| `gas_alarm_override` | Fan or buzzer command during a gas alarm. The value is remembered and applied when the alarm clears |
| `tank_full` | Pump on requested while the tank is at or above 95% |
| validation message | Unknown device or value out of range |

## Local rules on the node (F6)

These run on the ESP32 whether or not WiFi is up:

1. **Gas alarm:** `gas ≥ 1500` → buzzer on, fan 100%, OLED alert, event `gas_alarm`. Clears when `gas < 1200` → event `gas_clear`, fan and buzzer go back to the last requested values.
2. **Tank cutoff:** pump on and level ≥ 95% (19 cm) → pump off, event `pump_cutoff`.

## Events

```json
{ "ts": 1796128504000, "type": "gas_alarm", "value": 1514 }
```

Types: `boot`, `gas_alarm`, `gas_clear`, `pump_cutoff`, `buffer_overflow`.

## Offline behaviour (F6)

- Connect with Last Will `ecotwin/node1/status` = `offline`, QoS 1, retained. Publish `online` (retained) after every connect.
- While disconnected, keep telemetry and events in a ring buffer of 600 messages (oldest dropped first).
- After reconnecting, publish the buffer in order with `"replay": true` at QoS 1, then continue normally.
