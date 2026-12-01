// EcoTwin hardware test: check each sensor and actuator before running the real firmware.
// Open the Serial Monitor at 115200 baud, line ending "No line ending" or "Newline".
//
// Keys:  f = fan ramp 0->100%   1 = toggle living light   2 = toggle kitchen light
//        p = toggle pump relay  b = buzzer beep            s = I2C scan
//
// Libraries: DHT sensor library + Adafruit Unified Sensor, U8g2. Same pins as ecotwin_node.

#include <DHT.h>
#include <U8g2lib.h>
#include <Wire.h>

const int PIN_DHT = 4, PIN_PIR = 27, PIN_LDR = 34, PIN_GAS = 35, PIN_TRIG = 5, PIN_ECHO = 18;
const int PIN_FAN = 25, PIN_RELAY = 26, PIN_BUZZER = 23, PIN_LED1 = 13, PIN_LED2 = 14;
const bool RELAY_ACTIVE_LOW = true;

DHT dht(PIN_DHT, DHT22);
U8G2_SH1106_128X64_NONAME_F_HW_I2C oled(U8G2_R0, U8X8_PIN_NONE);
bool led1 = false, led2 = false, pump = false;

void pwm(int pin, int duty) {
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcWrite(pin, duty);
#else
  ledcWrite(pin == PIN_FAN ? 0 : pin == PIN_LED1 ? 1 : 2, duty);
#endif
}

float distanceCm() {
  digitalWrite(PIN_TRIG, LOW); delayMicroseconds(2);
  digitalWrite(PIN_TRIG, HIGH); delayMicroseconds(10);
  digitalWrite(PIN_TRIG, LOW);
  unsigned long us = pulseIn(PIN_ECHO, HIGH, 30000);
  return us ? us * 0.0343f / 2 : -1;
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_PIR, INPUT); pinMode(PIN_TRIG, OUTPUT); pinMode(PIN_ECHO, INPUT);
  pinMode(PIN_RELAY, OUTPUT); pinMode(PIN_BUZZER, OUTPUT);
  digitalWrite(PIN_RELAY, RELAY_ACTIVE_LOW ? HIGH : LOW);
  analogSetAttenuation(ADC_11db);
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcAttach(PIN_FAN, 5000, 8); ledcAttach(PIN_LED1, 5000, 8); ledcAttach(PIN_LED2, 5000, 8);
#else
  ledcSetup(0, 5000, 8); ledcAttachPin(PIN_FAN, 0);
  ledcSetup(1, 5000, 8); ledcAttachPin(PIN_LED1, 1);
  ledcSetup(2, 5000, 8); ledcAttachPin(PIN_LED2, 2);
#endif
  dht.begin();
  Wire.begin(21, 22);
  oled.begin();
  Serial.println("\nEcoTwin hardware test. Keys: f 1 2 p b s");
}

void loop() {
  if (Serial.available()) {
    char c = Serial.read();
    if (c == 'f') {
      Serial.println("fan ramp: watch it speed up; below ~15% it may not turn");
      for (int d = 0; d <= 255; d += 51) { pwm(PIN_FAN, d); Serial.printf("  fan %d%%\n", d * 100 / 255); delay(1500); }
      pwm(PIN_FAN, 0);
    }
    if (c == '1') { led1 = !led1; pwm(PIN_LED1, led1 ? 255 : 0); Serial.printf("light1 %s\n", led1 ? "on" : "off"); }
    if (c == '2') { led2 = !led2; pwm(PIN_LED2, led2 ? 255 : 0); Serial.printf("light2 %s\n", led2 ? "on" : "off"); }
    if (c == 'p') { pump = !pump; digitalWrite(PIN_RELAY, pump ^ RELAY_ACTIVE_LOW); Serial.printf("pump relay %s (listen for a click)\n", pump ? "on" : "off"); }
    if (c == 'b') { digitalWrite(PIN_BUZZER, HIGH); delay(300); digitalWrite(PIN_BUZZER, LOW); }
    if (c == 's') {
      Serial.print("I2C devices:");
      for (uint8_t a = 1; a < 127; a++) { Wire.beginTransmission(a); if (Wire.endTransmission() == 0) Serial.printf(" 0x%02X", a); }
      Serial.println("   (OLED 0x3C, INA219 0x40)");
    }
  }

  static uint32_t last = 0;
  if (millis() - last < 1000) return;
  last = millis();
  float t = dht.readTemperature(), h = dht.readHumidity();
  float lux = analogRead(PIN_LDR) / 4095.0f;
  int gas = analogRead(PIN_GAS);
  float dist = distanceCm();
  int pir = digitalRead(PIN_PIR);
  Serial.printf("t=%.1fC rh=%.1f%% lux=%.2f gas=%d dist=%.1fcm pir=%d\n", t, h, lux, gas, dist, pir);

  char line[32];
  oled.clearBuffer();
  oled.setFont(u8g2_font_6x10_tf);
  oled.drawStr(0, 10, "EcoTwin HW test");
  snprintf(line, sizeof line, "T %.1f RH %.0f", t, h); oled.drawStr(0, 24, line);
  snprintf(line, sizeof line, "LDR %.2f gas %d", lux, gas); oled.drawStr(0, 36, line);
  snprintf(line, sizeof line, "dist %.1f pir %d", dist, pir); oled.drawStr(0, 48, line);
  oled.sendBuffer();
}
