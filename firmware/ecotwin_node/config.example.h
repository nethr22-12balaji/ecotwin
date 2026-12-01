// Copy this file to config.h (same folder) and fill in your values.
// config.h is ignored by git so your WiFi password is never committed.
#pragma once

// ---- Network ----
#define WIFI_SSID      "your-wifi-name"
#define WIFI_PASSWORD  "your-wifi-password"
#define MQTT_HOST      "192.168.1.50"   // the laptop running `npm run hw` (find it with: ipconfig)
#define MQTT_PORT      1883
#define NODE_ID        "node1"

// ---- Hardware options ----
#define USE_INA219          0   // 1 if the INA219 power sensor is fitted, 0 to estimate power instead
#define RELAY_ACTIVE_LOW    1   // most blue relay modules switch ON when the input is LOW
#define OLED_ADDRESS        0x3C

// ---- Tank geometry (measure yours, in cm) ----
#define TANK_HEIGHT_CM      20.0f   // usable water height
#define TANK_SENSOR_CM      25.0f   // HC-SR04 face height above the tank floor
