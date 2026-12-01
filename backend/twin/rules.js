// Automation policies. Each policy is a pure function so the same code drives the live house,
// the headless experiments and the what-if replay.

import { DEVICES } from '../../shared/contract.js';
import { FAN_STALL } from './thermal.js';

export const DEFAULT_POLICIES = {
  fan: 'predictive',    // off | manual | thermostat | predictive
  tMax: 29.0,           // comfort limit, degC
  light: 'smart',       // off | manual | photocell | timer | smart
  lightTarget: 0.35,    // desired brightness on the LDR scale (0..1)
  lightHoldMin: 5,      // keep lights on this long after the last motion
  tank: 'auto',         // manual | auto
  tankLowPct: 20,
  tankHighPct: 90,
};

export const POLICY_CHOICES = {
  fan: ['off', 'manual', 'thermostat', 'predictive'],
  light: ['off', 'manual', 'photocell', 'timer', 'smart'],
  tank: ['manual', 'auto'],
};

export function validatePolicies(p) {
  const errors = [];
  for (const [k, choices] of Object.entries(POLICY_CHOICES)) {
    if (p[k] !== undefined && !choices.includes(p[k])) errors.push(`${k} must be one of ${choices.join(', ')}`);
  }
  const num = (k, lo, hi) => {
    if (p[k] !== undefined && !(typeof p[k] === 'number' && p[k] >= lo && p[k] <= hi)) errors.push(`${k} must be ${lo}..${hi}`);
  };
  num('tMax', 18, 40); num('lightTarget', 0.05, 1); num('lightHoldMin', 0.5, 60);
  num('tankLowPct', 0, 80); num('tankHighPct', 20, 95);
  return errors;
}

// ---------- fan ----------

// Baseline: bang-bang thermostat with 0.5 degC hysteresis, only when someone is home.
export function fanThermostat({ tNow, occupied, currentU, tMax }) {
  if (!occupied || tNow == null) return 0;
  if (tNow >= tMax) return 1;
  if (tNow <= tMax - 0.5) return 0;
  return currentU >= FAN_STALL ? 1 : 0;
}

export const FAN_CANDIDATES = [0, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1];
export const MPC = { horizon: 15, wComfort: 1.0, lambdaEnergy: 0.2, minStep: 0.2, dwellMin: 5 };

// Predictive (MPC-lite): pick the fan duty u that minimises, over the next 15 minutes,
//   J(u) = Σ w·max(0, T̂ₖ − Tmax)²  +  λ·P(u)·Δt        with P(u) ∝ u³ (fan affinity law).
// Because the energy term is cubic, a gentle early start usually beats a late full-speed blast.
export function fanPredictive({ model, tNow, inputs, occupied, currentU, tMax }) {
  if (!occupied || tNow == null) return { u: 0, cost: null, plan: null };
  const ratedW = DEVICES.fan.ratedMw / 1000;
  let best = null;
  for (const u of FAN_CANDIDATES) {
    const traj = model.simulate(tNow, MPC.horizon, (k) => ({ ...inputs(k), u }));
    const ue = u >= FAN_STALL ? u : 0;
    let cost = 0;
    for (const T of traj) cost += MPC.wComfort * Math.max(0, T - tMax) ** 2 + MPC.lambdaEnergy * ratedW * ue ** 3;
    if (!best || cost < best.cost - 1e-9) best = { u, cost, plan: traj };
  }
  // Hysteresis: do not chase tiny changes.
  if (Math.abs(best.u - currentU) < MPC.minStep && !(best.u === 0 && currentU > 0)) return { ...best, u: currentU };
  return best;
}

// ---------- lights ----------

const LED_LUX = 0.12; // how much one LED at full brightness raises the LDR reading

export function daylightEstimate(lux, currentLevel) {
  return Math.max(0, lux - LED_LUX * currentLevel);
}

// Baseline 1: dusk-to-dawn photocell. On whenever it is dark, whether or not anyone is there.
export function lightPhotocell({ lux, currentLevel }) {
  const day = daylightEstimate(lux, currentLevel);
  if (day < 0.15) return 1;
  if (day > 0.22) return 0;
  return currentLevel > 0 ? 1 : 0;
}

// Baseline 2: fixed evening timer, 18:00-23:00.
export function lightTimer({ hour }) {
  return hour >= 18 && hour < 23 ? 1 : 0;
}

// EcoTwin: on only when occupied, dimmed to top up daylight to the target level.
export function lightSmart({ lux, currentLevel, occupied, target }) {
  if (!occupied) return 0;
  const need = (target - daylightEstimate(lux, currentLevel)) / LED_LUX;
  if (need <= 0.1) return 0;
  const level = Math.min(1, Math.max(0.2, Math.round(need * 10) / 10));
  if (currentLevel > 0 && Math.abs(level - currentLevel) < 0.15) return currentLevel;
  return level;
}

// ---------- tank ----------

export function tankAuto({ pct, pumpOn, low, high, dryRun }) {
  if (dryRun) return 0;
  if (pct == null) return pumpOn ? 1 : 0;
  if (pct <= low) return 1;
  if (pct >= high) return 0;
  return pumpOn ? 1 : 0;
}
