// Psychrometric helpers shared by the simulator and the twin.

// Absolute humidity in g/m^3 from temperature (degC) and relative humidity (%), Magnus formula.
export function absoluteHumidity(tC, rhPct) {
  return (6.112 * Math.exp((17.67 * tC) / (tC + 243.5)) * rhPct * 2.1674) / (273.15 + tC);
}

// Relative humidity (%) from temperature and absolute humidity.
export function relativeHumidity(tC, ahGm3) {
  return ahGm3 / absoluteHumidity(tC, 1);
}
