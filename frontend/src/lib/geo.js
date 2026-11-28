/**
 * Client-side mirror of order-service/lib/geo.js.
 *
 * The courier's position is a pure function of the delivery plan and the clock,
 * so the browser can draw it without waiting for the server — and both sides
 * arrive at the same answer. The server stays the authority on order status.
 */

const EARTH_RADIUS_M = 6371000;

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

export function haversineM(a, b) {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Point at a fraction (0..1) of the way along [[lat, lng], ...], by distance. */
export function pointAlongRoute(route, fraction) {
  if (!Array.isArray(route) || route.length === 0) return null;
  if (route.length === 1) return { lat: route[0][0], lng: route[0][1] };

  const points = route.map(([lat, lng]) => ({ lat, lng }));
  const segments = [];
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    const length = haversineM(points[i - 1], points[i]);
    segments.push(length);
    total += length;
  }

  const target = total * Math.min(1, Math.max(0, fraction));
  let travelled = 0;
  for (let i = 0; i < segments.length; i += 1) {
    if (travelled + segments[i] >= target) {
      const t = segments[i] === 0 ? 0 : (target - travelled) / segments[i];
      const from = points[i];
      const to = points[i + 1];
      return { lat: from.lat + (to.lat - from.lat) * t, lng: from.lng + (to.lng - from.lng) * t };
    }
    travelled += segments[i];
  }

  return points[points.length - 1];
}

/** Fraction of the trip completed at `now` (epoch ms), clamped to 0..1. */
export function progressAt(startedAt, etaAt, now = Date.now()) {
  const start = new Date(startedAt).getTime();
  const end = new Date(etaAt).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 1;
  return Math.min(1, Math.max(0, (now - start) / (end - start)));
}

/** Miles, with feet for very short trips: "1.0 mi", "0.4 mi", "450 ft". */
export function formatDistance(metres) {
  if (!Number.isFinite(metres)) return "";
  const miles = metres / 1609.344;
  if (miles < 0.1) return `${Math.max(50, Math.round((metres * 3.28084) / 50) * 50)} ft`;
  return `${miles.toFixed(1)} mi`;
}

export function formatMinutes(seconds) {
  if (!Number.isFinite(seconds)) return "";
  const minutes = Math.max(1, Math.round(seconds / 60));
  return `${minutes} min`;
}
