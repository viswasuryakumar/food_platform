const {
  haversineM,
  isValidPoint,
  routeLengthM,
  pointAlongRoute,
  progressAt,
  downsample,
} = require("../lib/geo");
const { describeWeather } = require("../lib/weather");

jest.mock("../lib/routing", () => ({ planRoute: jest.fn() }));
jest.mock("../lib/weather", () => {
  const actual = jest.requireActual("../lib/weather");
  return { ...actual, currentWeather: jest.fn() };
});

const { planRoute } = require("../lib/routing");
const { currentWeather } = require("../lib/weather");
const { planDelivery, restaurantPoint, withinRange } = require("../lib/delivery");

const RESTAURANT = { lat: 37.3372, lng: -121.8851 };
const DROPOFF = { lat: 37.3352, lng: -121.8811 };

afterEach(() => jest.clearAllMocks());

describe("geo helpers", () => {
  it("measures a known distance to within a few metres", () => {
    // One degree of latitude is about 111.2 km everywhere.
    const metres = haversineM({ lat: 0, lng: 0 }, { lat: 1, lng: 0 });
    expect(metres).toBeGreaterThan(111000);
    expect(metres).toBeLessThan(111400);
  });

  it("accepts real coordinates and rejects impossible ones", () => {
    expect(isValidPoint(RESTAURANT)).toBe(true);
    expect(isValidPoint({ lat: 91, lng: 0 })).toBe(false);
    expect(isValidPoint({ lat: 0, lng: 181 })).toBe(false);
    expect(isValidPoint({ lat: "37", lng: -121 })).toBe(false);
    expect(isValidPoint(null)).toBe(false);
  });

  it("returns the endpoints at 0% and 100% of a route", () => {
    const route = [
      [0, 0],
      [0, 1],
      [0, 2],
    ];
    expect(pointAlongRoute(route, 0)).toEqual({ lat: 0, lng: 0 });
    expect(pointAlongRoute(route, 1)).toEqual({ lat: 0, lng: 2 });
  });

  it("measures progress by distance, not by vertex count", () => {
    // A short first leg and a long second leg: halfway by distance is well
    // into the second leg, not at the middle vertex.
    const route = [
      [0, 0],
      [0, 1],
      [0, 10],
    ];
    const midpoint = pointAlongRoute(route, 0.5);
    expect(midpoint.lng).toBeCloseTo(5, 1);
  });

  it("clamps out-of-range fractions instead of extrapolating", () => {
    const route = [
      [0, 0],
      [0, 2],
    ];
    expect(pointAlongRoute(route, -1)).toEqual({ lat: 0, lng: 0 });
    expect(pointAlongRoute(route, 5)).toEqual({ lat: 0, lng: 2 });
  });

  it("handles empty and single-point routes", () => {
    expect(pointAlongRoute([], 0.5)).toBeNull();
    expect(pointAlongRoute([[1, 2]], 0.5)).toEqual({ lat: 1, lng: 2 });
  });

  it("derives progress purely from the clock", () => {
    const start = new Date("2026-01-01T10:00:00Z");
    const eta = new Date("2026-01-01T10:01:40Z"); // 100 seconds later

    expect(progressAt(start, eta, new Date("2026-01-01T09:59:00Z"))).toBe(0);
    expect(progressAt(start, eta, new Date("2026-01-01T10:00:25Z"))).toBeCloseTo(0.25);
    expect(progressAt(start, eta, new Date("2026-01-01T10:05:00Z"))).toBe(1);
  });

  it("treats a missing or inverted window as already arrived", () => {
    expect(progressAt(undefined, undefined)).toBe(1);
    expect(progressAt("2026-01-01T10:00:00Z", "2026-01-01T09:00:00Z")).toBe(1);
  });

  it("downsamples long routes while keeping both ends", () => {
    const route = Array.from({ length: 1000 }, (_, i) => [i, i]);
    const small = downsample(route, 50);

    expect(small).toHaveLength(50);
    expect(small[0]).toEqual([0, 0]);
    expect(small.at(-1)).toEqual([999, 999]);
    expect(routeLengthM(small)).toBeGreaterThan(0);
  });
});

describe("describeWeather", () => {
  it("adds no delay in clear weather", () => {
    expect(describeWeather(0)).toEqual({ label: "Clear", delayFactor: 1 });
  });

  it("stretches the estimate for rain, snow and storms", () => {
    expect(describeWeather(63).delayFactor).toBeGreaterThan(1);
    expect(describeWeather(75).delayFactor).toBeGreaterThan(describeWeather(63).delayFactor);
    expect(describeWeather(95).label).toBe("Thunderstorm");
  });

  it("adds a penalty for strong wind", () => {
    expect(describeWeather(0, 50).delayFactor).toBeGreaterThan(describeWeather(0, 5).delayFactor);
  });
});

describe("restaurantPoint", () => {
  it("converts GeoJSON [lng, lat] into {lat, lng}", () => {
    const restaurant = { location: { type: "Point", coordinates: [-121.8851, 37.3372] } };
    expect(restaurantPoint(restaurant)).toEqual(RESTAURANT);
  });

  it("returns null when a restaurant has no usable position", () => {
    expect(restaurantPoint({})).toBeNull();
    expect(restaurantPoint({ location: { coordinates: [] } })).toBeNull();
    expect(restaurantPoint({ location: { coordinates: [200, 100] } })).toBeNull();
  });
});

describe("withinRange", () => {
  it("accepts a nearby drop-off and rejects one in another city", () => {
    expect(withinRange(RESTAURANT, DROPOFF)).toBe(true);
    expect(withinRange(RESTAURANT, { lat: 40.7128, lng: -74.006 })).toBe(false);
  });
});

describe("planDelivery", () => {
  const routed = {
    route: [
      [RESTAURANT.lat, RESTAURANT.lng],
      [DROPOFF.lat, DROPOFF.lng],
    ],
    distanceM: 1200,
    durationS: 300,
    source: "osrm",
  };

  beforeEach(() => planRoute.mockResolvedValue(routed));

  it("builds a plan with the route, estimate and playback window", async () => {
    currentWeather.mockResolvedValue(null);
    const now = new Date("2026-01-01T10:00:00Z");

    const plan = await planDelivery({ restaurantLocation: RESTAURANT, dropoff: DROPOFF, now });

    expect(plan.route).toEqual(routed.route);
    expect(plan.routeSource).toBe("osrm");
    expect(plan.distanceM).toBe(1200);
    expect(plan.estimatedS).toBe(300);
    expect(plan.startedAt).toEqual(now);
    expect(plan.etaAt.getTime() - now.getTime()).toBe(plan.simulatedS * 1000);
  });

  it("lengthens the estimate in bad weather", async () => {
    currentWeather.mockResolvedValue({ code: 63, label: "Rain", delayFactor: 1.25 });

    const plan = await planDelivery({ restaurantLocation: RESTAURANT, dropoff: DROPOFF });

    expect(plan.estimatedS).toBe(375);
    expect(plan.weather.label).toBe("Rain");
  });

  it("still plans a delivery when the weather service is down", async () => {
    currentWeather.mockResolvedValue(null);

    const plan = await planDelivery({ restaurantLocation: RESTAURANT, dropoff: DROPOFF });

    expect(plan).not.toBeNull();
    expect(plan.weather).toBeUndefined();
  });

  it("returns null rather than routing to an invalid point", async () => {
    const plan = await planDelivery({ restaurantLocation: RESTAURANT, dropoff: { lat: 999, lng: 0 } });

    expect(plan).toBeNull();
    expect(planRoute).not.toHaveBeenCalled();
  });
});
