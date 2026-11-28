/**
 * Pure geometry helpers for delivery tracking.
 *
 * No I/O and no clock access: every function takes its inputs explicitly, so
 * the courier's position is a deterministic function of (route, start, end,
 * now). That is what lets the server, a restarted server, and the browser all
 * agree on where the courier is without sharing any state.
 */

const EARTH_RADIUS_M = 6371000;

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

/** Great-circle distance in metres between two {lat, lng} points. */
function haversineM(a, b) {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

function isValidPoint(point) {
  return (
    !!point &&
    Number.isFinite(point.lat) &&
    Number.isFinite(point.lng) &&
    Math.abs(point.lat) <= 90 &&
    Math.abs(point.lng) <= 180
  );
}

/** Total length in metres of a polyline given as [[lat, lng], ...]. */
function routeLengthM(route) {
  let total = 0;
  for (let i = 1; i < route.length; i += 1) {
    total += haversineM(
      { lat: route[i - 1][0], lng: route[i - 1][1] },
      { lat: route[i][0], lng: route[i][1] }
    );
  }
  return total;
}

/**
 * Point at a given fraction (0..1) of the way along a polyline, measured by
 * distance rather than by vertex index, so the courier moves at constant speed
 * even when the route's vertices are unevenly spaced.
 */
function pointAlongRoute(route, fraction) {
  if (!Array.isArray(route) || route.length === 0) return null;
  if (route.length === 1) return { lat: route[0][0], lng: route[0][1] };

  const clamped = Math.min(1, Math.max(0, fraction));
  const target = routeLengthM(route) * clamped;

  let travelled = 0;
  for (let i = 1; i < route.length; i += 1) {
    const from = { lat: route[i - 1][0], lng: route[i - 1][1] };
    const to = { lat: route[i][0], lng: route[i][1] };
    const segment = haversineM(from, to);

    if (travelled + segment >= target) {
      const t = segment === 0 ? 0 : (target - travelled) / segment;
      return { lat: from.lat + (to.lat - from.lat) * t, lng: from.lng + (to.lng - from.lng) * t };
    }
    travelled += segment;
  }

  const last = route[route.length - 1];
  return { lat: last[0], lng: last[1] };
}

/** Fraction of the trip completed at `now`, clamped to 0..1. */
function progressAt(startedAt, etaAt, now = Date.now()) {
  const start = new Date(startedAt).getTime();
  const end = new Date(etaAt).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 1;
  return Math.min(1, Math.max(0, (new Date(now).getTime() - start) / (end - start)));
}

/** Keeps at most `max` vertices, always preserving the first and last. */
function downsample(route, max = 200) {
  if (route.length <= max) return route;
  const step = (route.length - 1) / (max - 1);
  const out = [];
  for (let i = 0; i < max; i += 1) out.push(route[Math.round(i * step)]);
  return out;
}

module.exports = { haversineM, isValidPoint, routeLengthM, pointAlongRoute, progressAt, downsample };
