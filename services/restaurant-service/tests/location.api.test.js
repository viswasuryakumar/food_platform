const request = require("supertest");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");

const app = require("../app");
const Restaurant = require("../models/Restaurant");
const GeocodeCache = require("../models/GeocodeCache");
const { geocode, toPlaces, shortLabel } = require("../lib/geocode");

// These tests cover searching restaurants already in the database; on-demand
// area imports are covered in areaImport.test.js.
process.env.AUTO_IMPORT_AREAS = "false";

let mongod;
const realFetch = global.fetch;
const OWNER_ID = "507f1f77bcf86cd799439011";

// Downtown San Jose, a spot ~1 km away, and Oakland (~60 km away).
const SJ = { lat: 37.3352, lng: -121.8811 };

const SAN_JOSE_RESULT = {
  lat: "37.3361663",
  lon: "-121.8905910",
  name: "San Jose",
  addresstype: "city",
  display_name: "San Jose, Santa Clara County, California, United States",
  address: { city: "San Jose", county: "Santa Clara County", state: "California" },
};

function nominatimResponse(results, ok = true, status = 200) {
  return { ok, status, json: async () => results };
}

function located(name, lat, lng, extra = {}) {
  return Restaurant.create({
    name,
    address: "Somewhere",
    createdBy: OWNER_ID,
    location: { type: "Point", coordinates: [lng, lat] },
    ...extra,
  });
}

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await Restaurant.syncIndexes();
  await GeocodeCache.syncIndexes();
});

afterEach(async () => {
  await Restaurant.deleteMany({});
  await GeocodeCache.deleteMany({});
  global.fetch = realFetch;
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.connection.close();
  await mongod.stop();
});

describe("geocode helpers", () => {
  it("labels a city with its state", () => {
    expect(shortLabel(SAN_JOSE_RESULT)).toBe("San Jose, California");
  });

  it("labels a landmark with its city, not the whole street chain", () => {
    expect(
      shortLabel({
        name: "Downtown San José",
        display_name: "Downtown San José, West Santa Clara Street, Downtown Historic District, Japantown, San Jose, ...",
        address: { road: "West Santa Clara Street", neighbourhood: "Downtown Historic District", city: "San Jose", state: "California" },
      })
    ).toBe("Downtown San José, San Jose");
  });

  it("labels a street address by number and road", () => {
    expect(
      shortLabel({ name: "", address: { house_number: "1", road: "Washington Square", city: "San Jose" } })
    ).toBe("1 Washington Square, San Jose");
  });

  it("ranks a city above the county of the same name", () => {
    const places = toPlaces([
      { lat: "37.23", lon: "-121.69", name: "Santa Clara County", addresstype: "county", address: { state: "California" } },
      { lat: "37.35", lon: "-121.96", name: "Santa Clara", addresstype: "city", address: { city: "Santa Clara", state: "California" } },
    ]);
    expect(places.map((p) => p.type)).toEqual(["city", "county"]);
    expect(places[0].label).toBe("Santa Clara, California");
  });

  it("converts results to numeric points and drops unusable ones", () => {
    expect(toPlaces([SAN_JOSE_RESULT, { lat: "x", lon: "y", display_name: "Bad" }])).toEqual([
      { label: "San Jose, California", lat: 37.3361663, lng: -121.890591, type: "city" },
    ]);
  });

  it("looks a place up once and serves repeats from the cache", async () => {
    const search = jest.fn().mockResolvedValue(toPlaces([SAN_JOSE_RESULT]));

    const first = await geocode("San Jose", { search });
    const second = await geocode("  san   JOSE ", { search });

    expect(first.cached).toBe(false);
    expect(second.cached).toBe(true);
    expect(second.places[0].label).toBe("San Jose, California");
    expect(search).toHaveBeenCalledTimes(1);
  });
});

describe("GET /restaurants/geocode", () => {
  it("returns matching places for an area name", async () => {
    global.fetch = jest.fn().mockResolvedValue(nominatimResponse([SAN_JOSE_RESULT]));

    const res = await request(app).get("/restaurants/geocode").query({ q: "San Jose" });

    expect(res.status).toBe(200);
    expect(res.body.places[0]).toMatchObject({ label: "San Jose, California", lat: 37.3361663 });
    // Nominatim's usage policy requires an identifying User-Agent.
    expect(global.fetch.mock.calls[0][1].headers["User-Agent"]).toBeTruthy();
  });

  it("returns an empty list, not an error, for an unknown place", async () => {
    global.fetch = jest.fn().mockResolvedValue(nominatimResponse([]));

    const res = await request(app).get("/restaurants/geocode").query({ q: "Nowhereville Zzz" });

    expect(res.status).toBe(200);
    expect(res.body.places).toEqual([]);
  });

  it("returns 503 when the geocoder is down", async () => {
    global.fetch = jest.fn().mockResolvedValue(nominatimResponse([], false, 503));

    const res = await request(app).get("/restaurants/geocode").query({ q: "Fresno" });

    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("UPSTREAM_UNAVAILABLE");
  });

  it("rejects a query that is too short", async () => {
    const res = await request(app).get("/restaurants/geocode").query({ q: "a" });
    expect(res.status).toBe(400);
  });
});

describe("GET /restaurants/search with a location", () => {
  beforeEach(async () => {
    await located("Next Door", 37.3353, -121.8812, { cuisine: "Indian" });
    await located("Across Town", 37.3445, -121.8811, { cuisine: "Italian" }); // ~1 km north
    await located("Oakland Diner", 37.8044, -122.2712, { cuisine: "Indian" });
    // A restaurant with no position must not break the geo query.
    await Restaurant.create({ name: "No Map", address: "Unknown", createdBy: OWNER_ID });
  });

  it("returns restaurants within the radius, nearest first, with distances", async () => {
    const res = await request(app).get("/restaurants/search").query({ ...SJ, radius: 3000 });

    expect(res.status).toBe(200);
    expect(res.body.restaurants.map((r) => r.name)).toEqual(["Next Door", "Across Town"]);
    expect(res.body.restaurants[0].distanceM).toBeLessThan(50);
    expect(res.body.restaurants[1].distanceM).toBeGreaterThan(900);
    expect(res.body.total).toBe(2);
    expect(res.body.restaurants[0].menu).toBeUndefined();
  });

  it("narrows with a smaller radius", async () => {
    const res = await request(app).get("/restaurants/search").query({ ...SJ, radius: 500 });
    expect(res.body.restaurants.map((r) => r.name)).toEqual(["Next Door"]);
  });

  it("combines location with a text search", async () => {
    const res = await request(app).get("/restaurants/search").query({ ...SJ, radius: 3000, q: "ital" });
    expect(res.body.restaurants.map((r) => r.name)).toEqual(["Across Town"]);
  });

  it("paginates location results", async () => {
    const res = await request(app).get("/restaurants/search").query({ ...SJ, radius: 3000, limit: 1, page: 2 });

    expect(res.body.restaurants.map((r) => r.name)).toEqual(["Across Town"]);
    expect(res.body.pages).toBe(2);
  });

  it("returns nothing, not an error, for an area with no restaurants", async () => {
    const res = await request(app).get("/restaurants/search").query({ lat: 40.7128, lng: -74.006 });

    expect(res.status).toBe(200);
    expect(res.body.restaurants).toEqual([]);
    expect(res.body.total).toBe(0);
  });

  it("rejects a latitude without a longitude", async () => {
    const res = await request(app).get("/restaurants/search").query({ lat: 37.3 });
    expect(res.status).toBe(400);
  });

  it("still works without a location, as before", async () => {
    const res = await request(app).get("/restaurants/search");
    expect(res.body.total).toBe(4);
  });
});
