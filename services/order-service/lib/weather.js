const axios = require("axios");

const WEATHER_URL = (process.env.WEATHER_URL || "https://api.open-meteo.com").replace(/\/$/, "");
const WEATHER_TIMEOUT_MS = Number(process.env.WEATHER_TIMEOUT_MS || 3000);

/**
 * Maps a WMO weather code (as returned by Open-Meteo) to a label and a factor
 * by which bad conditions stretch the delivery estimate.
 * https://open-meteo.com/en/docs#weather_variable_documentation
 */
function describeWeather(code, windKph = 0) {
  let label = "Clear";
  let delayFactor = 1;

  if (code === 0) label = "Clear";
  else if (code <= 3) label = "Cloudy";
  else if (code === 45 || code === 48) [label, delayFactor] = ["Fog", 1.1];
  else if (code >= 51 && code <= 57) [label, delayFactor] = ["Drizzle", 1.1];
  else if (code >= 61 && code <= 67) [label, delayFactor] = ["Rain", 1.25];
  else if (code >= 71 && code <= 77) [label, delayFactor] = ["Snow", 1.5];
  else if (code >= 80 && code <= 82) [label, delayFactor] = ["Rain showers", 1.25];
  else if (code === 85 || code === 86) [label, delayFactor] = ["Snow showers", 1.5];
  else if (code >= 95) [label, delayFactor] = ["Thunderstorm", 1.5];

  // Strong wind slows a bike or scooter courier regardless of precipitation.
  if (windKph >= 40) delayFactor += 0.1;

  return { label, delayFactor: Math.round(delayFactor * 100) / 100 };
}

/**
 * Current conditions at a point, from Open-Meteo (free, no API key).
 *
 * Returns null on any failure: weather only refines the estimate, so a missing
 * forecast must never block dispatching an order.
 */
async function currentWeather({ lat, lng }) {
  try {
    const { data } = await axios.get(`${WEATHER_URL}/v1/forecast`, {
      timeout: WEATHER_TIMEOUT_MS,
      params: {
        latitude: lat,
        longitude: lng,
        current: "temperature_2m,precipitation,weather_code,wind_speed_10m",
      },
    });

    const current = data?.current;
    if (!current || !Number.isFinite(current.weather_code)) return null;

    const { label, delayFactor } = describeWeather(current.weather_code, current.wind_speed_10m);
    return {
      code: current.weather_code,
      label,
      delayFactor,
      temperatureC: current.temperature_2m,
      windKph: current.wind_speed_10m,
    };
  } catch (err) {
    console.warn(`[order-service] weather unavailable: ${err.message}`);
    return null;
  }
}

module.exports = { currentWeather, describeWeather };
