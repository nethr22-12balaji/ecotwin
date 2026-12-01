// Outdoor temperature for the thermal model.
//   sim        - from the virtual ESP32's weather (same role as a weather API, used with the simulator)
//   openmeteo  - real current temperature from Open-Meteo (free, no API key), every 15 minutes
//   none       - no outdoor input; the model then treats outdoors as equal to the room

const CHENNAI = { lat: 13.08, lon: 80.27 };

export function startOpenMeteo(engine, { lat = CHENNAI.lat, lon = CHENNAI.lon, everyMs = 15 * 60_000 } = {}) {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m`;
  async function poll() {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      const t = body?.current?.temperature_2m;
      if (typeof t === 'number') engine.setOutdoor(t, Date.now(), 'open-meteo');
    } catch (err) {
      console.warn(`weather: Open-Meteo unavailable (${err.message}); keeping last value`);
    }
  }
  poll();
  const timer = setInterval(poll, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
