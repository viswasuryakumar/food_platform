const axios = require("axios");
const { haversineM, downsample, routeLengthM } = require("./geo");

const OSRM_URL = (process.env.OSRM_URL || "https://router.project-osrm.org").replace(/\/$/, "");
const ROUTING_TIMEOUT_MS = Number(process.env.ROUTING_TIMEOUT_MS || 4000);

/** Assumed courier speed when no road route is available (bike/scooter pace). */
const FALLBACK_SPEED_MPS = 5;

/**
 * Road route between two points, from the public OSRM server (OpenStreetMap
 * data, no API key).
 *
 * Routing is a soft dependency: the public demo server is rate limited and has
 * no SLA, so any failure falls back to a straight line. An order must still be
 * dispatchable when a third-party map service is down.
 *
 * @returns {Promise<{route: number[][], distanceM: number, durationS: number, source: string}>}
 *   `route` is [[lat, lng], ...].
 */
async function planRoute(from, to) {
  try {
    const url =
      `${OSRM_URL}/route/v1/driving/` +
      `${from.lng},${from.lat};${to.lng},${to.lat}?overview=full&geometries=geojson`;
    const { data } = await axios.get(url, { timeout: ROUTING_TIMEOUT_MS });

    const best = data?.routes?.[0];
    const coordinates = best?.geometry?.coordinates;
    if (data?.code !== "Ok" || !Array.isArray(coordinates) || coordinates.length < 2) {
      throw new Error(`unexpected OSRM response (code=${data?.code})`);
    }

    // GeoJSON is [lng, lat]; the rest of the system (and Leaflet) uses [lat, lng].
    const route = downsample(coordinates.map(([lng, lat]) => [lat, lng]));
    return {
      route,
      distanceM: Math.round(best.distance ?? routeLengthM(route)),
      durationS: Math.max(1, Math.round(best.duration ?? 0)),
      source: "osrm",
    };
  } catch (err) {
    console.warn(`[order-service] routing unavailable, using straight line: ${err.message}`);
    const distanceM = haversineM(from, to);
    return {
      route: [
        [from.lat, from.lng],
        [to.lat, to.lng],
      ],
      distanceM: Math.round(distanceM),
      durationS: Math.max(1, Math.round(distanceM / FALLBACK_SPEED_MPS)),
      source: "straight-line",
    };
  }
}

module.exports = { planRoute };
