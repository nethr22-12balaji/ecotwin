// What-if sandbox (F8): replay a recorded period through the identified twin under a different
// policy, and compare energy and comfort before touching the real house.
//
// Fan scenarios run the thermal model as the plant (room temperature is simulated, so the policy's
// effect on temperature is captured). Light scenarios replay the recorded occupancy and daylight.
// Results are model-based estimates; the paper should say so.

import { DEVICES } from '../../shared/contract.js';
import { FAN_STALL } from './thermal.js';
import {
  fanThermostat, fanPredictive, lightPhotocell, lightTimer, lightSmart, daylightEstimate,
} from './rules.js';

const WH_PER_MIN = 1 / 60 / 1000; // mW·min -> Wh

export function runScenario({ rows, model, scenario }) {
  const fan = scenario.fan ?? { policy: 'recorded' };
  const light = scenario.light ?? { policy: 'recorded' };
  const tMax = fan.tMax ?? 29;
  let T = rows[0]?.t_best ?? null;
  let u = 0;
  let level = 0;
  const out = { name: scenario.name, fanWh: 0, lightWh: 0, violationDegMin: 0, occupiedMin: 0, fanOnMin: 0, series: [] };
  const every = Math.max(1, Math.floor(rows.length / 300));

  rows.forEach((r, k) => {
    if (r.t_out == null || r.t_best == null) return;
    const occupied = r.occ === 1;
    const recordedLevel = Math.max(r.light1 ?? 0, r.light2 ?? 0);
    const daylight = daylightEstimate(r.lux ?? 0, recordedLevel);

    // Temperature this minute: recorded for the "recorded" scenario, simulated otherwise.
    const tNow = fan.policy === 'recorded' ? r.t_best : T;
    if (fan.policy === 'recorded') u = r.fan ?? 0;
    else if (fan.policy === 'off') u = 0;
    else if (fan.policy === 'thermostat') u = fanThermostat({ tNow, occupied, currentU: u, tMax });
    else if (fan.policy === 'predictive') {
      u = fanPredictive({ model, tNow, occupied, currentU: u, tMax, inputs: () => ({ Tout: r.t_out, occ: r.occ, lux: r.lux }) }).u;
    }
    const ue = u >= FAN_STALL ? u : 0;
    out.fanWh += DEVICES.fan.ratedMw * ue ** 3 * WH_PER_MIN;
    if (ue > 0) out.fanOnMin++;
    if (occupied) { out.occupiedMin++; out.violationDegMin += Math.max(0, tNow - tMax); }
    if (fan.policy !== 'recorded') T = model.step(T, r.t_out, u, r.occ, r.lux);

    const hour = new Date(r.ts).getHours() + new Date(r.ts).getMinutes() / 60;
    if (light.policy === 'recorded') level = recordedLevel;
    else if (light.policy === 'off') level = 0;
    else if (light.policy === 'photocell') level = lightPhotocell({ lux: daylight, currentLevel: 0 });
    else if (light.policy === 'timer') level = lightTimer({ hour });
    else if (light.policy === 'smart') level = lightSmart({ lux: daylight, currentLevel: 0, occupied: r.occ_light === 1, target: light.target ?? 0.35 });
    out.lightWh += 2 * DEVICES.light1.ratedMw * level * WH_PER_MIN;

    if (k % every === 0) out.series.push({ ts: r.ts, t: Number(tNow.toFixed(2)), u, light: level });
  });

  const round = (v) => Number(v.toFixed(3));
  return {
    ...out,
    fanWh: round(out.fanWh),
    lightWh: round(out.lightWh),
    totalWh: round(out.fanWh + out.lightWh),
    violationDegMin: Number(out.violationDegMin.toFixed(1)),
  };
}

export function whatIf({ rows, model, scenarios }) {
  if (rows.length < 30) return { ok: false, error: 'Need at least 30 minutes of recorded data to replay.' };
  const results = scenarios.map((scenario) => runScenario({ rows, model, scenario }));
  return { ok: true, from: rows[0].ts, to: rows.at(-1).ts, minutes: rows.length, results };
}
