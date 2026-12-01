# EcoTwin hardware guide

Everything needed to build the physical node: parts, wiring, power design, assembly order, and calibration.
Written so you can follow it without an electronics background. Work through the steps in order and test after each one.

> **Safety first.** No mains (230 V) anywhere: every load runs from 5 V DC.
> Li-ion cells can catch fire if shorted or over-discharged. Use a 2S BMS/charger board, never leave cells charging unattended, and insulate every joint.
> For the gas test, use the **unlit** gas from a lighter for 1–2 seconds in a ventilated room. Never use a flame near the model.

## 1. Parts

| Part | Qty | Role | Have it? |
|---|---|---|---|
| ESP32 dev board + extension board | 1 | Controller | yes |
| DHT22 | 1 | Temperature + humidity | yes |
| HC-SR501 PIR | 1 | Occupancy | yes |
| LDR + 10 kΩ resistor | 1 | Daylight | yes |
| MQ-2 gas sensor module | 1 | Gas / smoke | yes |
| HC-SR04 ultrasonic | 1 | Tank level | yes |
| 1.3" OLED (SH1106, I2C) | 1 | Local display | yes |
| DC motor + fan blade | 1 | Room fan | yes |
| 5 V relay module, 1 channel | 1 | Pump switch | yes |
| Active buzzer | 1 | Local alarm | yes |
| LEDs + 220 Ω resistors | 2 | Room lights | yes |
| 3.7 V 18650 cells + 2-cell holder | 2 | Battery (7.4 V) | one cell so far |
| Buck converter (LM2596 or MP1584) | 1 | 7.4 V → 5 V | yes |
| Boost converter | 1 | Spare (only for single-cell use) | yes |
| **L9110S motor driver** *or* **IRLZ44N MOSFET** + 1N4007 + 10 kΩ + 100 Ω | 1 | Variable fan speed (PWM) | **buy** |
| **Mini submersible pump 3–5 V** + tubing + 2 containers | 1 | Water tank | **buy** |
| **2S BMS / charger board** + second matched 18650 | 1 | Safe battery | **buy** |
| **1N4007 diodes** | 2 | Flyback protection (motor, pump) | **buy** |
| **INA219 module** | 1 | Measured power (recommended) | **buy** |
| Breadboard, jumper wires, foam board | – | Assembly | partly |

> **Do not use an IRF520 MOSFET module for the fan.** It needs about 10 V on the gate. The ESP32 gives 3.3 V, so the fan barely turns. The IRLZ44N is a "logic-level" MOSFET that works at 3.3 V. The L9110S driver module is the easiest option because it needs no extra parts.

## 2. Pin map

All ESP32 pins below are GPIO numbers (printed on the board as `D4`, `IO4` or `4`).

| Device | Device pin | Connects to | Notes |
|---|---|---|---|
| DHT22 | VCC / DATA / GND | 3V3 / **GPIO 4** / GND | 10 kΩ pull-up DATA→3V3 if your DHT22 is a bare sensor (modules have one) |
| PIR HC-SR501 | VCC / OUT / GND | 5V / **GPIO 27** / GND | OUT is 3.3 V, safe directly. Set the time knob fully anticlockwise (shortest hold) |
| LDR | one leg / other leg | 3V3 / **GPIO 34** | 10 kΩ from GPIO 34 to GND. Brighter light → higher reading |
| MQ-2 | VCC / AO / GND | 5V / divider → **GPIO 35** / GND | AO can reach 5 V. Divider: AO—10 kΩ—GPIO 35—20 kΩ—GND |
| HC-SR04 | VCC / TRIG / ECHO / GND | 5V / **GPIO 5** / divider → **GPIO 18** / GND | ECHO is 5 V. Divider: ECHO—1 kΩ—GPIO 18—2 kΩ—GND |
| OLED SH1106 | VCC / GND / SCL / SDA | 3V3 / GND / **GPIO 22** / **GPIO 21** | I2C address 0x3C |
| INA219 | VCC / GND / SCL / SDA | 3V3 / GND / GPIO 22 / GPIO 21 | Shares I2C with the OLED. VIN+ / VIN− go **in series** in the 5 V rail (see §3) |
| Fan via L9110S | IA / IB / VCC / GND | **GPIO 25** / GND / 5V / GND | Motor on the module's motor terminals |
| Fan via IRLZ44N | Gate / Drain / Source | 100 Ω → **GPIO 25** / motor − / GND | Motor + to 5V. 10 kΩ gate→GND. 1N4007 across motor, stripe to 5V |
| Relay | VCC / GND / IN | 5V / GND / **GPIO 26** | Most modules are active-LOW (`RELAY_ACTIVE_LOW 1`) |
| Pump | + / − | 5V via relay COM→NO / GND | 1N4007 across the pump, stripe to + |
| Buzzer (active) | + / − | **GPIO 23** / GND | If it is a 5 V buzzer that draws >20 mA, drive it through an NPN transistor (BC547 + 1 kΩ base) |
| LED living room | anode / cathode | **GPIO 13** via 220 Ω / GND | |
| LED kitchen | anode / cathode | **GPIO 14** via 220 Ω / GND | |

Why these pins: GPIO 34/35 are on ADC1, which keeps working while WiFi is on (ADC2 pins do not).
GPIO 34–39 are input-only, which suits the analog sensors. The PWM pins (13, 14, 25) are not strapping pins, so they don't disturb boot.

## 3. Power design

```
 2× 18650 (7.4 V nom, 8.4 V full)
   │
 [2S BMS] ── charge input
   │ 7.4 V
 [Buck converter, set to 5.0 V]
   │ 5 V
 [INA219 VIN+ → VIN−]  (optional; measures everything after this point)
   │ 5 V rail ───────────────────────────────────────────────┐
   ├─ ESP32 VIN (board regulator makes 3.3 V for the sensors) │
   ├─ MQ-2 heater, HC-SR04, PIR, relay coil                   │
   ├─ Fan (via L9110S / MOSFET)                               │
   └─ Pump (via relay)                                        │
 GND ───────── all grounds connected together ────────────────┘
```

**Set the buck converter to 5.0 V with a multimeter before connecting anything.** Out of the box they often output 12 V or more, which destroys the ESP32 instantly.

### Power budget

| Load | Current @ 5 V | Power | Duty in a typical day | Avg power |
|---|---|---|---|---|
| ESP32 (WiFi on) | 90 mA avg, 240 mA peaks | 0.45 W | 100% | 0.45 W |
| MQ-2 heater | 150 mA | 0.75 W | 100% | 0.75 W |
| Relay coil | 70 mA | 0.35 W | ~3% | 0.01 W |
| Pump | 240 mA | 1.2 W | ~3% | 0.04 W |
| Fan (full speed) | 300 mA | 1.5 W | ~10% at ~50% duty | 0.02 W |
| 2 LEDs | 2 × 6 mA | 0.06 W per LED | ~25% | 0.03 W |
| HC-SR04, PIR, DHT22, OLED, buzzer | ~40 mA | 0.2 W | – | 0.1 W |
| **Peak (everything on)** | **~1.1 A** | **~5.3 W** | | |
| **Average** | | | | **~1.4 W** |

- **Converter sizing:** peak about 1.1 A, so a 3 A buck (LM2596 / MP1584) gives plenty of margin.
- **Battery life:** 2 × 2600 mAh × 7.4 V = 19.2 Wh. At 85% converter efficiency that is ~16.3 Wh usable. 16.3 Wh ÷ 1.4 W ≈ **11–12 hours**.
- **Finding for the paper:** the MQ-2 heater uses more than half of all energy. It is the biggest single load, bigger than the fan. Duty-cycling it would extend battery life, but gas detection would then be intermittent, which is a safety trade-off. Put this in Discussion.

### Fan power and the affinity law (Methods)

For a fan, airflow Q ∝ n (speed), pressure ∝ n², and shaft power P ∝ n³. With PWM duty u setting speed, P(u) ≈ P_rated · u³.
Running at u = 0.5 for twice as long moves the same air as u = 1.0 for the original time, using 2 × 0.5³ = 0.25 of the energy.
This is why the predictive controller starts the fan early at low speed instead of late at full speed.
On a small brushed DC motor the law holds only roughly (friction, stall below ~15% duty), so measure P(u) with the INA219 and report the fitted exponent.

## 4. Assembly order (test after every step)

Use **`firmware/hw_test`** for steps 1–7. It prints every sensor once a second on the Serial Monitor (115200 baud) and lets you drive each actuator from the keyboard.

1. **ESP32 alone on USB.** Upload `hw_test`. You should see readings (mostly zeros) every second.
2. **DHT22.** Temperature and humidity should be sensible (25–35 °C, 40–90%). Breathe on it: humidity rises.
3. **LDR.** Cover it: the value drops close to 0. Shine a phone torch: it rises toward 1.
4. **PIR.** Wait 60 s after power-on, then wave: `pir` goes to 1 for a few seconds.
5. **OLED.** Shows the readings. If it stays blank, check SDA/SCL are not swapped.
6. **HC-SR04.** Point it at a wall 20 cm away: distance ≈ 20 cm.
7. **Actuators, on the 5 V rail now** (keep USB connected for the Serial Monitor; connect **GND** of both). Press `f` (fan ramps 0 → 100%), `1`/`2` (LEDs), `p` (relay clicks), `b` (buzzer).
8. **MQ-2.** Leave it powered for 5 minutes, note the clean-air value (typically 200–600). Hold an unlit lighter near it and press the button for 1 second: the value should jump above 1500. If clean air is already above ~1000, lower the divider or raise `GAS_ALARM_RAW`.
9. **INA219** (if fitted): with everything idle you should see ~1.2 W.
10. **Battery.** Disconnect USB, power from the battery through the BMS and buck. The board should boot and the OLED should come on.

Then upload the real firmware (§6).

## 5. Building the model house

- Base: foam board ~45 × 30 cm. Two rooms: living room (2/3) and kitchen (1/3), walls ~15 cm high, with a removable roof so you can reach the electronics.
- Living room: DHT22 in the middle of the room (not touching a wall or the fan), LED light 1, PIR in a corner facing the door, fan on a side wall, LDR behind a "window" cut-out.
- Kitchen: MQ-2, LED light 2, buzzer.
- Roof: the tank, a clear plastic container ~20 cm deep. Mount the HC-SR04 above it facing down, with its face **25 cm** above the tank floor (or change `TANK_SENSOR_CM`).
- Reservoir: a second container below the house with the pump in it, tubing up into the tank. Make a small drain hole in the tank (or a tap) back into the reservoir to simulate water use.
- Keep water away from the electronics; put the ESP32 and power on the ground floor and route wires through the walls.

## 6. Flashing the real firmware

1. Arduino IDE → Board Manager → install **esp32 by Espressif** (already installed on this laptop).
2. Library Manager: **PubSubClient**, **ArduinoJson**, **DHT sensor library**, **Adafruit Unified Sensor**, **U8g2**, **Adafruit INA219** (already installed on this laptop).
3. Copy `firmware/ecotwin_node/config.example.h` to `config.h` in the same folder and fill in WiFi, laptop IP (`ipconfig` → IPv4 address), tank sizes, and `USE_INA219`.
4. Board: **ESP32 Dev Module**. Upload. Open the Serial Monitor at 115200: you should see `mqtt: connected`.
5. On the laptop: `npm run hw`, then open http://localhost:8080. Allow Node.js through the Windows firewall when asked (private networks).

**Troubleshooting**

| Symptom | Likely cause |
|---|---|
| `mqtt` never connects | Wrong laptop IP, firewall blocking port 1883, or laptop and ESP32 on different networks (college WiFi often isolates devices; use a phone hotspot) |
| Readings arrive but timestamps are odd | No internet for NTP and the backend isn't running yet: the node waits for `ecotwin/time` |
| ESP32 resets when the fan or pump starts | Voltage dip: the buck is too small or the wires too thin. Add a 470 µF capacitor across the 5 V rail |
| Temperature reads `null` often | Loose DHT22 data wire or missing pull-up |
| Tank level jumps around | Sensor not square to the water surface, or too close (< 2 cm) |
| Gas alarm fires right after power-on | Normal for MQ-2 warm-up. The firmware ignores gas for the first 2 minutes |

## 7. Calibration checklist (record these for the paper)

| Item | How | Value |
|---|---|---|
| Tank height, sensor height | Ruler | ___ cm / ___ cm |
| HC-SR04 error | 5 water levels, ruler vs reading | mean ___ cm |
| DHT22 vs reference thermometer | 3 readings | offset ___ °C |
| MQ-2 clean-air baseline | 10-minute average | ___ |
| Fan power vs duty | INA219 at u = 0.2…1.0 | exponent ___ |
| Pump fill rate | Stopwatch, 5 cm rise | ___ cm/min |
| Idle power | INA219, everything off | ___ mW |
