/**
 * The customer's chosen browsing location.
 *
 * The URL is the source of truth (`/restaurants?near=…&lat=…&lng=…&r=…`) so a
 * location can be linked, bookmarked, or set by the AI assistant navigating to
 * it. The last choice is also remembered in localStorage, purely as a
 * convenience for the next visit.
 */

const STORAGE_KEY = "campuscrave.location";

const METRES_PER_MILE = 1609.344;
const FEET_PER_METRE = 3.28084;

/** Radii are stored and sent in metres (what MongoDB uses), shown in miles. */
export const RADIUS_OPTIONS = [0.5, 2, 5, 15].map((miles) => ({
  value: Math.round(miles * METRES_PER_MILE),
  label: `${miles} mi`,
}));
export const DEFAULT_RADIUS = RADIUS_OPTIONS[1].value; // 2 miles
export const MAX_RADIUS = RADIUS_OPTIONS[RADIUS_OPTIONS.length - 1].value;

/** "2 mi", "0.5 mi", "1.2 mi" for a radius given in metres. */
export function radiusLabel(metres) {
  const miles = metres / METRES_PER_MILE;
  return `${miles >= 10 ? Math.round(miles) : Number(miles.toFixed(1))} mi`;
}

export function readLocationParams(params) {
  const lat = Number(params.get("lat"));
  const lng = Number(params.get("lng"));
  const radius = Number(params.get("r")) || DEFAULT_RADIUS;
  const label = params.get("near") || "";
  const hasPoint = params.has("lat") && params.has("lng") && Number.isFinite(lat) && Number.isFinite(lng);

  return {
    label,
    radius,
    point: hasPoint ? { lat, lng } : null,
    /** A place name with no coordinates yet, e.g. set by the AI assistant. */
    pendingQuery: !hasPoint && label ? label : "",
    /** The customer chose to browse everything, ignoring location. */
    showAll: params.get("all") === "1",
  };
}

export function locationParams({ label, lat, lng, radius = DEFAULT_RADIUS }) {
  const params = new URLSearchParams();
  if (label) params.set("near", label);
  params.set("lat", lat.toFixed(5));
  params.set("lng", lng.toFixed(5));
  params.set("r", String(radius));
  return params;
}

export function saveLocation(location) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(location));
  } catch {
    // Storage can be unavailable (private mode); remembering is optional.
  }
}

export function loadSavedLocation() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    if (saved && Number.isFinite(saved.lat) && Number.isFinite(saved.lng)) return saved;
  } catch {
    // Ignore unreadable or blocked storage.
  }
  return null;
}

/** "450 ft away" under a tenth of a mile, otherwise "0.8 mi away". */
export function formatAway(metres) {
  if (!Number.isFinite(metres)) return "";
  if (metres < METRES_PER_MILE / 10) {
    return `${Math.max(50, Math.round((metres * FEET_PER_METRE) / 50) * 50)} ft away`;
  }
  return `${(metres / METRES_PER_MILE).toFixed(1)} mi away`;
}
