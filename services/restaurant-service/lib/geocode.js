const GeocodeCache = require("../models/GeocodeCache");

const NOMINATIM_URL = (process.env.NOMINATIM_URL || "https://nominatim.openstreetmap.org").replace(/\/$/, "");
const TIMEOUT_MS = Number(process.env.GEOCODE_TIMEOUT_MS || 8000);
// Nominatim's usage policy requires an identifying User-Agent.
const USER_AGENT = process.env.GEOCODE_USER_AGENT || "campus-food-platform/1.0";
/** Policy limit is one request per second across the whole application. */
const MIN_INTERVAL_MS = 1100;
const CACHE_VERSION = "v2";

function normalizeQuery(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Short, readable label: the place's own name plus its town, e.g.
 * "Downtown San José, San Jose" or "Santa Clara, California" — not the full
 * street-neighbourhood-county chain Nominatim returns in `display_name`.
 */
function shortLabel(place) {
  const a = place.address || {};
  const street = [a.house_number, a.road].filter(Boolean).join(" ");
  const name = place.name || street || String(place.display_name || "").split(",")[0].trim();
  const town = a.city || a.town || a.village || a.hamlet || a.municipality;
  const context = town && town !== name ? town : a.state && a.state !== name ? a.state : "";
  return [name, context].filter(Boolean).join(", ") || "Selected place";
}

/**
 * Areas this large are useless as a delivery location — a radius around the
 * middle of a county or state matches nowhere in particular. Nominatim often
 * ranks them first for a bare town name ("Santa Clara" → the county), so they
 * are moved behind every more specific match.
 */
const TOO_BROAD = new Set(["county", "state", "region", "country", "province"]);

function toPlaces(results) {
  const places = (Array.isArray(results) ? results : [])
    .map((r) => ({ label: shortLabel(r), lat: Number(r.lat), lng: Number(r.lon), type: r.addresstype || r.type }))
    .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
  // Array.prototype.sort is stable, so Nominatim's order is kept within each group.
  return places.sort((x, y) => Number(TOO_BROAD.has(x.type)) - Number(TOO_BROAD.has(y.type)));
}

/**
 * Serialises upstream calls so the whole service never exceeds the rate limit,
 * however many users search at once.
 */
let queue = Promise.resolve();
let lastCallAt = 0;
function throttled(task) {
  const run = queue.then(async () => {
    const wait = lastCallAt + MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastCallAt = Date.now();
    return task();
  });
  // Keep the chain alive even when one call fails.
  queue = run.catch(() => {});
  return run;
}

async function searchNominatim(query) {
  return throttled(async () => {
    const url =
      `${NOMINATIM_URL}/search?format=jsonv2&limit=5&addressdetails=1` +
      `&q=${encodeURIComponent(query)}`;
    const response = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Nominatim responded ${response.status}`);
    return toPlaces(await response.json());
  });
}

/**
 * Places matching a free-text address or area name, best match first.
 *
 * @returns {Promise<{places: Array<{label,lat,lng,type}>, cached: boolean}>}
 * @throws when the geocoder is unreachable and nothing is cached.
 */
async function geocode(query, { search = searchNominatim } = {}) {
  const text = normalizeQuery(query);
  if (!text) return { places: [], cached: false };

  // Bump CACHE_VERSION whenever the stored shape or labels change, so stale
  // entries are ignored (and expire via the TTL) instead of being served.
  const key = `${CACHE_VERSION}:${text}`;
  const hit = await GeocodeCache.findOne({ key }).lean();
  if (hit) return { places: hit.places, cached: true };

  const places = await search(text);
  await GeocodeCache.updateOne({ key }, { $set: { places, fetchedAt: new Date() } }, { upsert: true });
  return { places, cached: false };
}

module.exports = { geocode, toPlaces, shortLabel, normalizeQuery };
