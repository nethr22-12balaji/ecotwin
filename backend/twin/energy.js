// Energy ledger (F3). Integrates measured rail power (INA219) and splits it per device using
// the device model, so the dashboard can show where the energy went.

import { DEVICES } from '../../shared/contract.js';
import { FAN_STALL } from './thermal.js';

export const BASE_MW = { esp32: 450, gas_sensor: 750 };
const RELAY_COIL_MW = 350;

// Modelled power draw per device for a given actuator state, in mW.
export function devicePower(act) {
  const fanU = act.fan >= FAN_STALL ? act.fan : 0;
  return {
    ...BASE_MW,
    fan: DEVICES.fan.ratedMw * fanU ** 3,
    pump: act.pump ? DEVICES.pump.ratedMw + RELAY_COIL_MW : 0,
    light1: DEVICES.light1.ratedMw * act.light1,
    light2: DEVICES.light2.ratedMw * act.light2,
    buzzer: DEVICES.buzzer.ratedMw * act.buzzer,
  };
}

export class EnergyLedger {
  constructor() {
    this.reset(null);
  }

  reset(ts) {
    this.sinceTs = ts;
    this.lastTs = null;
    this.lastMeasured = null;
    this.lastAct = null;
    this.measuredWh = 0;
    this.byDeviceWh = {};
  }

  // Zero-order hold: the previous sample's power applies until this sample's timestamp.
  update(ts, measuredMw, act) {
    if (this.sinceTs == null) this.sinceTs = ts;
    if (this.lastTs != null && ts > this.lastTs) {
      const h = (ts - this.lastTs) / 3_600_000;
      if (this.lastMeasured != null) this.measuredWh += (this.lastMeasured / 1000) * h;
      for (const [dev, mw] of Object.entries(devicePower(this.lastAct))) {
        this.byDeviceWh[dev] = (this.byDeviceWh[dev] ?? 0) + (mw / 1000) * h;
      }
    }
    if (this.lastTs == null || ts >= this.lastTs) {
      this.lastTs = ts;
      this.lastMeasured = measuredMw;
      this.lastAct = { ...act };
    }
  }

  summary() {
    const round = (v) => Number(v.toFixed(3));
    return {
      sinceTs: this.sinceTs,
      measuredWh: round(this.measuredWh),
      modelWh: round(Object.values(this.byDeviceWh).reduce((a, b) => a + b, 0)),
      byDeviceWh: Object.fromEntries(Object.entries(this.byDeviceWh).map(([k, v]) => [k, round(v)])),
      powerMw: this.lastMeasured,
    };
  }
}
