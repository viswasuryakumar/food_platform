const { isValidPoint, haversineM } = require("./geo");
const { planRoute } = require("./routing");
const { currentWeather } = require("./weather");

/**
 * The courier is simulated: there is no real driver app feeding GPS. To keep a
 * demo watchable, the simulated trip is played back faster than the real
 * estimate and clamped to a sensible window.
 */
const SIM_SPEEDUP = Math.max(1, Number(process.env.DELIVERY_SIM_SPEEDUP || 6));
const SIM_MIN_S = Number(process.env.DELIVERY_SIM_MIN_S || 30);
const SIM_MAX_S = Number(process.env.DELIVERY_SIM_MAX_S || 150);

/** Refuse absurd trips (e.g. a drop-off on another continent). */
const MAX_DELIVERY_DISTANCE_M = Number(process.env.MAX_DELIVERY_DISTANCE_M || 30000);

/** Extracts {lat, lng} from a restaurant's GeoJSON `location`, if it has one. */
function restaurantPoint(restaurant) {
  const coordinates = restaurant?.location?.coordinates;
  if (!Array.isArray(coordinates) || coordinates.length !== 2) return null;
  const point = { lat: Number(coordinates[1]), lng: Number(coordinates[0]) };
  return isValidPoint(point) ? point : null;
}

function withinRange(from, to) {
  return haversineM(from, to) <= MAX_DELIVERY_DISTANCE_M;
}

/**
 * Builds the delivery plan stored on an order when it is dispatched: the road
 * route, a weather-adjusted estimate, and the simulated playback window.
 *
 * @returns {Promise<object|null>} null when the order has no usable endpoints.
 */
async function planDelivery({ restaurantLocation, dropoff, now }) {
  if (!isValidPoint(restaurantLocation) || !isValidPoint(dropoff)) return null;

  const [routed, weather] = await Promise.all([
    planRoute(restaurantLocation, dropoff),
    currentWeather(restaurantLocation),
  ]);

  const delayFactor = weather?.delayFactor || 1;
  const estimatedS = Math.max(60, Math.round(routed.durationS * delayFactor));
  const simulatedS = Math.min(SIM_MAX_S, Math.max(SIM_MIN_S, Math.round(estimatedS / SIM_SPEEDUP)));

  // Read the clock only after the lookups return. Starting it earlier would
  // make the courier appear part-way down the road by however long routing took.
  const startedAt = now ? new Date(now) : new Date();
  return {
    route: routed.route,
    routeSource: routed.source,
    distanceM: routed.distanceM,
    /** Real-world estimate, shown to the customer. */
    estimatedS,
    /** How long the simulated courier takes to play the trip back. */
    simulatedS,
    startedAt,
    etaAt: new Date(startedAt.getTime() + simulatedS * 1000),
    weather: weather || undefined,
  };
}

module.exports = { planDelivery, restaurantPoint, withinRange };
