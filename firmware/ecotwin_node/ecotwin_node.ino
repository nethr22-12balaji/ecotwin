// EcoTwin ESP32 node firmware.
//
// Implements the MQTT contract in docs/topic-contract.md and the same node behaviour as
// simulator/node-logic.js: local safety rules (gas alarm, pump cutoff), send-on-delta telemetry,
// command handling with acks, and an offline ring buffer replayed on reconnect.
//
// Board: "ESP32 Dev Module" (Arduino core for ESP32, 2.x or 3.x)
// Libraries (Arduino Library Manager):
//   PubSubClient (Nick O'Leary), ArduinoJson (Benoit Blanchon, v7),
//   DHT sensor library (Adafruit) + Adafruit Unified Sensor, U8g2 (oliver),
//   Adafruit INA219 (only if USE_INA219 is 1)

#include <WiFi.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <DHT.h>
#include <U8g2lib.h>
#include <Wire.h>
#include <sys/time.h>
#include <time.h>

#if __has_include("config.h")
#include "config.h"
#else
#error "Copy config.example.h to config.h and fill in your WiFi and laptop IP."
#endif

#if USE_INA219
#include <Adafruit_INA219.h>
Adafruit_INA219 ina219;
#endif

// ---------- pins (see docs/hardware.md) ----------
const int PIN_DHT = 4;
const int PIN_PIR = 27;
const int PIN_LDR = 34;      // ADC1 only: ADC2 pins stop working when WiFi is on
const int PIN_GAS = 35;      // ADC1, through a 10k/20k divider
const int PIN_TRIG = 5;
const int PIN_ECHO = 18;     // through a 1k/2k divider (HC-SR04 echo is 5 V)
const int PIN_FAN = 25;      // PWM to the MOSFET / motor driver
const int PIN_RELAY = 26;    // pump relay
const int PIN_BUZZER = 23;
const int PIN_LED1 = 13;
const int PIN_LED2 = 14;

// ---------- contract constants (shared/contract.js) ----------
const float DELTA_T = 0.2, DELTA_RH = 1.0, DELTA_LUX = 0.05, DELTA_LVL = 0.5;
const int DELTA_GAS = 50, DELTA_PMW = 150;
const uint32_t HEARTBEAT_MS = 30000;
const int GAS_ALARM_RAW = 1500, GAS_CLEAR_RAW = 1200;
const float TANK_CUTOFF_PCT = 95.0;
const int OFFLINE_BUFFER = 600;
const uint32_t GAS_WARMUP_MS = 120000;   // MQ-2 heater needs ~2 min before readings mean anything
const uint32_t PIR_WARMUP_MS = 60000;
const float FAN_STALL = 0.15;

// ---------- state ----------
DHT dht(PIN_DHT, DHT22);
U8G2_SH1106_128X64_NONAME_F_HW_I2C oled(U8G2_R0, U8X8_PIN_NONE);
WiFiClient wifiClient;
PubSubClient mqtt(wifiClient);

String tTelemetry, tEvent, tCmd, tAck, tStatus;
const char *TIME_TOPIC = "ecotwin/time";

struct Act { float fan = 0, light1 = 0, light2 = 0; uint8_t pump = 0, buzzer = 0; };
Act act, requested;
bool gasAlarm = false;

struct Reading {
  float t, rh, lux, lvl;   // NAN = null
  int gas, pir, pmw;
  int rssi;                // WiFi signal in dBm, 0 when not connected
};
Reading reading, lastPub;
bool havePub = false;
Act lastPubAct;
uint32_t lastPubMs = 0;
uint32_t seq = 0;

// Offline ring buffer of telemetry, plus a few events.
struct Buffered { int64_t ts; uint32_t seq; Reading r; Act a; };
Buffered *ring = nullptr;
int ringHead = 0, ringCount = 0;
struct EventMsg { int64_t ts; char type[16]; float value; };
EventMsg evRing[24];
int evCount = 0;
bool overflowReported = false;

bool timeFromNtp = false;
int64_t timeOffsetMs = 0;   // used when the clock comes from ecotwin/time
bool haveTime = false;
uint32_t bootMs = 0, lastSampleMs = 0, lastDhtMs = 0, lastMqttTry = 0, lastOled = 0;
float dhtT = NAN, dhtRh = NAN;

// ---------- time ----------
int64_t nowMs() {
  if (timeFromNtp) {
    struct timeval tv;
    gettimeofday(&tv, nullptr);
    return (int64_t)tv.tv_sec * 1000 + tv.tv_usec / 1000;
  }
  return timeOffsetMs + (int64_t)millis();
}

void checkNtp() {
  if (timeFromNtp) return;
  struct timeval tv;
  gettimeofday(&tv, nullptr);
  if (tv.tv_sec > 1700000000) { timeFromNtp = true; haveTime = true; Serial.println("time: NTP ok"); }
}

// ---------- actuators ----------
void pwmSetup(int pin) {
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcAttach(pin, 5000, 8);
#else
  static int ch = 0;
  ledcSetup(ch, 5000, 8);
  ledcAttachPin(pin, ch);
  ch++;
#endif
}

void pwmWrite(int pin, float duty) {
  int v = (int)roundf(constrain(duty, 0.0f, 1.0f) * 255);
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcWrite(pin, v);
#else
  int ch = pin == PIN_FAN ? 0 : pin == PIN_LED1 ? 1 : 2;
  ledcWrite(ch, v);
#endif
}

void applyActuators() {
  pwmWrite(PIN_FAN, act.fan >= FAN_STALL ? act.fan : 0);
  pwmWrite(PIN_LED1, act.light1);
  pwmWrite(PIN_LED2, act.light2);
  digitalWrite(PIN_RELAY, (act.pump ? 1 : 0) ^ RELAY_ACTIVE_LOW);
  digitalWrite(PIN_BUZZER, act.buzzer ? HIGH : LOW);
}

// ---------- sensors ----------
int analogAvg(int pin, int n = 8) {
  long sum = 0;
  for (int i = 0; i < n; i++) sum += analogRead(pin);
  return sum / n;
}

float readLevelCm() {
  float d[5];
  int ok = 0;
  for (int i = 0; i < 5; i++) {
    digitalWrite(PIN_TRIG, LOW); delayMicroseconds(2);
    digitalWrite(PIN_TRIG, HIGH); delayMicroseconds(10);
    digitalWrite(PIN_TRIG, LOW);
    unsigned long us = pulseIn(PIN_ECHO, HIGH, 30000);
    if (us > 0) d[ok++] = us * 0.0343f / 2.0f;
    delay(12);
  }
  if (ok < 3) return NAN;
  // median of the good pings
  for (int i = 0; i < ok; i++) for (int j = i + 1; j < ok; j++) if (d[j] < d[i]) { float x = d[i]; d[i] = d[j]; d[j] = x; }
  float dist = d[ok / 2];
  if (dist < 2 || dist > TANK_SENSOR_CM + 5) return NAN;
  return roundf((TANK_SENSOR_CM - dist) * 10) / 10.0f;
}

int estimatePowerMw() {
  float fan = act.fan >= FAN_STALL ? act.fan : 0;
  return (int)(450 + 750 + 1500 * fan * fan * fan + act.pump * (1200 + 350) + 60 * (act.light1 + act.light2) + 100 * act.buzzer);
}

void sample() {
  uint32_t ms = millis();
  if (ms - lastDhtMs >= 2000 || lastDhtMs == 0) {
    lastDhtMs = ms;
    float t = dht.readTemperature();
    float h = dht.readHumidity();
    dhtT = isnan(t) ? NAN : roundf(t * 10) / 10.0f;
    dhtRh = isnan(h) ? NAN : roundf(h * 10) / 10.0f;
  }
  reading.t = dhtT;
  reading.rh = dhtRh;
  reading.lux = roundf(analogAvg(PIN_LDR) / 4095.0f * 100) / 100.0f;
  reading.gas = analogAvg(PIN_GAS);
  reading.lvl = readLevelCm();
  reading.pir = (ms - bootMs > PIR_WARMUP_MS) ? digitalRead(PIN_PIR) : 0;
  reading.rssi = WiFi.status() == WL_CONNECTED ? WiFi.RSSI() : 0;
#if USE_INA219
  reading.pmw = (int)ina219.getPower_mW();
#else
  reading.pmw = estimatePowerMw();
#endif
}

// ---------- JSON ----------
void putNum(JsonDocument &doc, const char *k, float v, int decimals) {
  if (isnan(v)) doc[k] = nullptr;
  else doc[k] = serialized(String(v, decimals));
}

String telemetryJson(int64_t ts, uint32_t s, const Reading &r, const Act &a, const char *why, bool replay) {
  JsonDocument doc;
  doc["ts"] = ts;
  doc["seq"] = s;
  putNum(doc, "t", r.t, 1);
  putNum(doc, "rh", r.rh, 1);
  putNum(doc, "lux", r.lux, 2);
  doc["gas"] = r.gas;
  putNum(doc, "lvl", r.lvl, 1);
  doc["pir"] = r.pir;
  doc["p_mw"] = r.pmw;
  if (r.rssi < 0) doc["rssi"] = r.rssi;
  JsonObject o = doc["act"].to<JsonObject>();
  o["fan"] = serialized(String(a.fan, 2));
  o["pump"] = a.pump;
  o["light1"] = serialized(String(a.light1, 2));
  o["light2"] = serialized(String(a.light2, 2));
  o["buzzer"] = a.buzzer;
  doc["why"] = why;
  if (replay) doc["replay"] = true;
  String out;
  serializeJson(doc, out);
  return out;
}

// ---------- events ----------
void sendEvent(const char *type, float value) {
  int64_t ts = nowMs();
  Serial.printf("event: %s %.1f\n", type, value);
  if (mqtt.connected()) {
    JsonDocument doc;
    doc["ts"] = ts; doc["type"] = type; doc["value"] = value;
    String out; serializeJson(doc, out);
    if (mqtt.publish(tEvent.c_str(), out.c_str())) return;
  }
  if (evCount < 24) {
    evRing[evCount].ts = ts;
    strncpy(evRing[evCount].type, type, 15);
    evRing[evCount].type[15] = 0;
    evRing[evCount].value = value;
    evCount++;
  }
}

// ---------- local safety rules (F6) ----------
void runEdgeRules() {
  bool gasReady = millis() - bootMs > GAS_WARMUP_MS;
  if (gasReady && !gasAlarm && reading.gas >= GAS_ALARM_RAW) {
    gasAlarm = true;
    act.buzzer = 1;
    act.fan = 1;
    applyActuators();
    sendEvent("gas_alarm", reading.gas);
  } else if (gasAlarm && reading.gas < GAS_CLEAR_RAW) {
    gasAlarm = false;
    act.buzzer = requested.buzzer;
    act.fan = requested.fan;
    applyActuators();
    sendEvent("gas_clear", reading.gas);
  }
  if (act.pump && !isnan(reading.lvl) && reading.lvl / TANK_HEIGHT_CM * 100 >= TANK_CUTOFF_PCT) {
    act.pump = 0;
    requested.pump = 0;
    applyActuators();
    sendEvent("pump_cutoff", reading.lvl);
  }
}

// ---------- send-on-delta (F7) ----------
bool changed(float a, float b, float d) {
  if (isnan(a) != isnan(b)) return true;
  if (isnan(a)) return false;
  return fabsf(a - b) >= d - 1e-6f;   // tolerance: 28.2 - 28.0 is 0.19999 in floating point
}

bool actChanged() {
  return act.fan != lastPubAct.fan || act.pump != lastPubAct.pump || act.light1 != lastPubAct.light1 ||
         act.light2 != lastPubAct.light2 || act.buzzer != lastPubAct.buzzer;
}

const char *publishReason() {
  if (!havePub) return "first";
  if (actChanged() || reading.pir != lastPub.pir) return "change";
  if (changed(reading.t, lastPub.t, DELTA_T) || changed(reading.rh, lastPub.rh, DELTA_RH) ||
      changed(reading.lux, lastPub.lux, DELTA_LUX) || changed(reading.lvl, lastPub.lvl, DELTA_LVL) ||
      abs(reading.gas - lastPub.gas) >= DELTA_GAS || abs(reading.pmw - lastPub.pmw) >= DELTA_PMW) return "delta";
  if (millis() - lastPubMs >= HEARTBEAT_MS) return "heartbeat";
  return nullptr;
}

void bufferTelemetry(int64_t ts, uint32_t s) {
  if (!ring) return;
  int idx = (ringHead + ringCount) % OFFLINE_BUFFER;
  if (ringCount == OFFLINE_BUFFER) {
    ringHead = (ringHead + 1) % OFFLINE_BUFFER;   // drop the oldest
    if (!overflowReported) { overflowReported = true; sendEvent("buffer_overflow", OFFLINE_BUFFER); }
  } else {
    ringCount++;
  }
  ring[idx] = { ts, s, reading, act };
}

void maybePublish() {
  const char *why = publishReason();
  if (!why || !haveTime) return;
  int64_t ts = nowMs();
  uint32_t s = seq++;
  lastPub = reading; lastPubAct = act; lastPubMs = millis(); havePub = true;
  if (mqtt.connected()) {
    String json = telemetryJson(ts, s, reading, act, why, false);
    if (mqtt.publish(tTelemetry.c_str(), json.c_str())) return;
  }
  bufferTelemetry(ts, s);
}

void replayBuffer() {
  for (int i = 0; i < evCount; i++) {
    JsonDocument doc;
    doc["ts"] = evRing[i].ts; doc["type"] = evRing[i].type; doc["value"] = evRing[i].value; doc["replay"] = true;
    String out; serializeJson(doc, out);
    mqtt.publish(tEvent.c_str(), out.c_str());
  }
  evCount = 0;
  if (ringCount) Serial.printf("replaying %d buffered readings\n", ringCount);
  while (ringCount && mqtt.connected()) {
    Buffered &b = ring[ringHead];
    String json = telemetryJson(b.ts, b.seq, b.r, b.a, "delta", true);
    if (!mqtt.publish(tTelemetry.c_str(), json.c_str())) break;
    ringHead = (ringHead + 1) % OFFLINE_BUFFER;
    ringCount--;
    mqtt.loop();
  }
  overflowReported = false;
}

// ---------- commands ----------
void sendAck(const char *id, const char *dev, float val, bool ok, const char *reason, JsonVariant cmdTs) {
  JsonDocument doc;
  doc["id"] = id; doc["dev"] = dev; doc["val"] = val; doc["ok"] = ok;
  if (reason) doc["reason"] = reason;
  doc["cmd_ts"] = cmdTs;
  doc["ts"] = nowMs();
  String out; serializeJson(doc, out);
  mqtt.publish(tAck.c_str(), out.c_str());
}

void handleCommand(const char *payload) {
  JsonDocument doc;
  if (deserializeJson(doc, payload)) return;
  const char *id = doc["id"] | "";
  const char *dev = doc["dev"] | "";
  float val = doc["val"] | -1.0f;
  bool isSwitch = !strcmp(dev, "pump") || !strcmp(dev, "buzzer");
  bool isPwm = !strcmp(dev, "fan") || !strcmp(dev, "light1") || !strcmp(dev, "light2");
  if (!*id || (!isSwitch && !isPwm) || val < 0 || val > 1 || (isSwitch && val != 0 && val != 1)) {
    sendAck(id, dev, val, false, "invalid command", doc["ts"]);
    return;
  }
  if (gasAlarm && (!strcmp(dev, "fan") || !strcmp(dev, "buzzer"))) {
    if (!strcmp(dev, "fan")) requested.fan = val; else requested.buzzer = (uint8_t)val;
    sendAck(id, dev, val, false, "gas_alarm_override", doc["ts"]);
    return;
  }
  if (!strcmp(dev, "pump") && val == 1 && !isnan(reading.lvl) && reading.lvl / TANK_HEIGHT_CM * 100 >= TANK_CUTOFF_PCT) {
    sendAck(id, dev, val, false, "tank_full", doc["ts"]);
    return;
  }
  if (!strcmp(dev, "fan")) act.fan = requested.fan = val;
  else if (!strcmp(dev, "light1")) act.light1 = requested.light1 = val;
  else if (!strcmp(dev, "light2")) act.light2 = requested.light2 = val;
  else if (!strcmp(dev, "pump")) act.pump = requested.pump = (uint8_t)val;
  else if (!strcmp(dev, "buzzer")) act.buzzer = requested.buzzer = (uint8_t)val;
  applyActuators();
  sendAck(id, dev, val, true, nullptr, doc["ts"]);
  Serial.printf("cmd %s=%.2f\n", dev, val);
}

void onMessage(char *topic, byte *payload, unsigned int len) {
  static char buf[512];
  len = min(len, (unsigned int)sizeof(buf) - 1);
  memcpy(buf, payload, len);
  buf[len] = 0;
  if (!strcmp(topic, TIME_TOPIC)) {
    if (!timeFromNtp) {
      timeOffsetMs = atoll(buf) - (int64_t)millis();
      if (!haveTime) Serial.println("time: from laptop (no NTP)");
      haveTime = true;
    }
    return;
  }
  if (tCmd == topic) handleCommand(buf);
}

// ---------- connectivity ----------
void ensureMqtt() {
  if (WiFi.status() != WL_CONNECTED) return;
  if (mqtt.connected() || millis() - lastMqttTry < 2000) return;
  lastMqttTry = millis();
  String id = String("ecotwin-") + NODE_ID;
  if (mqtt.connect(id.c_str(), nullptr, nullptr, tStatus.c_str(), 1, true, "offline")) {
    Serial.println("mqtt: connected");
    mqtt.publish(tStatus.c_str(), "online", true);
    mqtt.subscribe(tCmd.c_str(), 1);
    mqtt.subscribe(TIME_TOPIC, 0);
    static bool booted = false;
    if (!booted && haveTime) { booted = true; sendEvent("boot", 0); }
    replayBuffer();
  }
}

// ---------- display ----------
void drawOled() {
  if (millis() - lastOled < 500) return;
  lastOled = millis();
  oled.clearBuffer();
  oled.setFont(u8g2_font_6x10_tf);
  char line[32];
  snprintf(line, sizeof line, "EcoTwin  W%c M%c", WiFi.status() == WL_CONNECTED ? '+' : '-', mqtt.connected() ? '+' : '-');
  oled.drawStr(0, 9, line);
  if (gasAlarm) {
    oled.setFont(u8g2_font_logisoso16_tf);
    oled.drawStr(0, 36, "GAS ALARM");
    oled.setFont(u8g2_font_6x10_tf);
    snprintf(line, sizeof line, "gas %d  fan 100%%", reading.gas);
    oled.drawStr(0, 54, line);
  } else {
    if (isnan(reading.t)) snprintf(line, sizeof line, "T --.-C  RH --%%");
    else snprintf(line, sizeof line, "T %.1fC  RH %.0f%%", reading.t, reading.rh);
    oled.drawStr(0, 22, line);
    if (isnan(reading.lvl)) snprintf(line, sizeof line, "Tank --  gas %d", reading.gas);
    else snprintf(line, sizeof line, "Tank %.0f%%  gas %d", reading.lvl / TANK_HEIGHT_CM * 100, reading.gas);
    oled.drawStr(0, 34, line);
    snprintf(line, sizeof line, "Fan %d%% Pump %s", (int)(act.fan * 100), act.pump ? "ON" : "off");
    oled.drawStr(0, 46, line);
    snprintf(line, sizeof line, "%s %dmW buf%d", reading.pir ? "motion" : "      ", reading.pmw, ringCount);
    oled.drawStr(0, 58, line);
  }
  oled.sendBuffer();
}

// ---------- setup / loop ----------
void setup() {
  Serial.begin(115200);
  bootMs = millis();
  String base = String("ecotwin/") + NODE_ID;
  tTelemetry = base + "/telemetry"; tEvent = base + "/event"; tCmd = base + "/cmd";
  tAck = base + "/ack"; tStatus = base + "/status";

  pinMode(PIN_PIR, INPUT);
  pinMode(PIN_TRIG, OUTPUT);
  pinMode(PIN_ECHO, INPUT);
  pinMode(PIN_RELAY, OUTPUT);
  pinMode(PIN_BUZZER, OUTPUT);
  analogSetAttenuation(ADC_11db);   // full 0-3.3 V range on the ADC pins
  pwmSetup(PIN_FAN);
  pwmSetup(PIN_LED1);
  pwmSetup(PIN_LED2);
  applyActuators();

  ring = (Buffered *)malloc(sizeof(Buffered) * OFFLINE_BUFFER);
  dht.begin();
  Wire.begin(21, 22);
  oled.setI2CAddress(OLED_ADDRESS * 2);
  oled.begin();
#if USE_INA219
  if (!ina219.begin()) Serial.println("INA219 not found; check wiring");
#endif

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  configTime(19800, 0, "pool.ntp.org", "time.google.com");   // IST; falls back to ecotwin/time

  mqtt.setServer(MQTT_HOST, MQTT_PORT);
  mqtt.setBufferSize(512);
  mqtt.setCallback(onMessage);
  Serial.println("EcoTwin node starting");
}

void loop() {
  checkNtp();
  ensureMqtt();
  mqtt.loop();
  if (millis() - lastSampleMs >= 1000) {
    lastSampleMs = millis();
    sample();
    runEdgeRules();
    maybePublish();
  }
  drawOled();
}
