const request = require("supertest");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");

const app = require("../app");
const Restaurant = require("../models/Restaurant");
const NutritionCache = require("../models/NutritionCache");
const { lookupNutrition, pickNutrition, normalizeKey } = require("../lib/nutrition");

let mongod;
const realFetch = global.fetch;

const OWNER_ID = "507f1f77bcf86cd799439011";
const CAMPUS = { lat: 37.3352, lng: -121.8811 };

/** A stand-in for the Open Food Facts search response. */
function offResponse(hits, ok = true, status = 200) {
  return { ok, status, json: async () => ({ hits }) };
}

const DOSA_HIT = {
  product_name: "Masala Dosa",
  nutriments: {
    "energy-kcal_100g": 197.67,
    proteins_100g: 3.488,
    carbohydrates_100g: 27.906,
    fat_100g: 8.139,
  },
};

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await Restaurant.syncIndexes();
  await NutritionCache.syncIndexes();
});

afterEach(async () => {
  await Restaurant.deleteMany({});
  await NutritionCache.deleteMany({});
  global.fetch = realFetch;
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.connection.close();
  await mongod.stop();
});

describe("pickNutrition", () => {
  it("reduces a product to rounded per-100g figures", () => {
    expect(pickNutrition([DOSA_HIT])).toEqual({
      matchedProduct: "Masala Dosa",
      per: "100g",
      kcal: 198,
      proteinG: 3.5,
      carbsG: 27.9,
      fatG: 8.1,
      source: "Open Food Facts",
    });
  });

  it("skips hits with no energy value and uses the first usable one", () => {
    const result = pickNutrition([{ product_name: "Mystery", nutriments: {} }, DOSA_HIT]);
    expect(result.matchedProduct).toBe("Masala Dosa");
  });

  it("returns null when nothing usable is found", () => {
    expect(pickNutrition([])).toBeNull();
    expect(pickNutrition(undefined)).toBeNull();
    expect(pickNutrition([{ product_name: "Water", nutriments: { "energy-kcal_100g": 0 } }])).toBeNull();
  });

  it("reports a missing macro as null rather than zero", () => {
    const result = pickNutrition([{ product_name: "X", nutriments: { "energy-kcal_100g": 100 } }]);
    expect(result.proteinG).toBeNull();
  });
});

describe("lookupNutrition", () => {
  it("normalises dish names so variants share one cache entry", () => {
    expect(normalizeKey("  Masala   DOSA! ")).toBe("masala dosa");
  });

  it("calls the upstream once and serves repeats from the cache", async () => {
    const search = jest.fn().mockResolvedValue(pickNutrition([DOSA_HIT]));

    const first = await lookupNutrition("Masala Dosa", { search });
    const second = await lookupNutrition("masala  dosa", { search });

    expect(first.cached).toBe(false);
    expect(second.cached).toBe(true);
    expect(second.nutrition.kcal).toBe(198);
    expect(search).toHaveBeenCalledTimes(1);
  });

  it("caches a miss too, so unknown dishes are not looked up repeatedly", async () => {
    const search = jest.fn().mockResolvedValue(null);

    await lookupNutrition("Unicorn Stew", { search });
    const second = await lookupNutrition("Unicorn Stew", { search });

    expect(second).toEqual({ nutrition: null, cached: true });
    expect(search).toHaveBeenCalledTimes(1);
  });

  it("does not cache a failure, so the next request retries", async () => {
    const search = jest.fn().mockRejectedValueOnce(new Error("timeout")).mockResolvedValue(null);

    await expect(lookupNutrition("Pho", { search })).rejects.toThrow("timeout");
    await lookupNutrition("Pho", { search });

    expect(search).toHaveBeenCalledTimes(2);
  });
});

describe("GET /restaurants/nutrition", () => {
  it("returns approximate nutrition for a dish", async () => {
    global.fetch = jest.fn().mockResolvedValue(offResponse([DOSA_HIT]));

    const res = await request(app).get("/restaurants/nutrition").query({ q: "Masala Dosa" });

    expect(res.status).toBe(200);
    expect(res.body.approximate).toBe(true);
    expect(res.body.nutrition.kcal).toBe(198);
  });

  it("returns a null result, not an error, when nothing matches", async () => {
    global.fetch = jest.fn().mockResolvedValue(offResponse([]));

    const res = await request(app).get("/restaurants/nutrition").query({ q: "Unicorn Stew" });

    expect(res.status).toBe(200);
    expect(res.body.nutrition).toBeNull();
  });

  it("returns 503 when the nutrition provider is down", async () => {
    global.fetch = jest.fn().mockResolvedValue(offResponse([], false, 503));

    const res = await request(app).get("/restaurants/nutrition").query({ q: "Masala Dosa" });

    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("UPSTREAM_UNAVAILABLE");
  });

  it("rejects a missing query", async () => {
    const res = await request(app).get("/restaurants/nutrition");
    expect(res.status).toBe(400);
  });

  it("is not swallowed by the /restaurants/:id route", async () => {
    global.fetch = jest.fn().mockResolvedValue(offResponse([DOSA_HIT]));

    const res = await request(app).get("/restaurants/nutrition").query({ q: "dosa" });

    expect(res.body.error).toBeUndefined();
  });
});

describe("restaurant location", () => {
  function located(name, lat, lng) {
    return Restaurant.create({
      name,
      address: "Somewhere",
      createdBy: OWNER_ID,
      location: { type: "Point", coordinates: [lng, lat] },
    });
  }

  it("saves a restaurant that has no location (the 2dsphere index must allow it)", async () => {
    const restaurant = await Restaurant.create({ name: "No Map", address: "Unknown", createdBy: OWNER_ID });

    const raw = await Restaurant.collection.findOne({ _id: restaurant._id });
    expect(raw.location).toBeUndefined();
  });

  it("returns nearby restaurants closest first and excludes distant ones", async () => {
    await located("Far Away", 37.8044, -122.2712); // Oakland, ~60 km
    await located("Across Campus", 37.339, -121.885);
    await located("Next Door", 37.3353, -121.8812);

    const res = await request(app).get("/restaurants/nearby").query({ ...CAMPUS, radius: 2000 });

    expect(res.status).toBe(200);
    expect(res.body.restaurants.map((r) => r.name)).toEqual(["Next Door", "Across Campus"]);
  });

  it("omits menus from the nearby listing", async () => {
    await Restaurant.create({
      name: "With Menu",
      address: "Somewhere",
      createdBy: OWNER_ID,
      location: { type: "Point", coordinates: [CAMPUS.lng, CAMPUS.lat] },
      menu: [{ name: "Dosa", price: 5 }],
    });

    const res = await request(app).get("/restaurants/nearby").query(CAMPUS);

    expect(res.body.restaurants[0].menu).toBeUndefined();
  });

  it("validates coordinates", async () => {
    const res = await request(app).get("/restaurants/nearby").query({ lat: 999, lng: 0 });
    expect(res.status).toBe(400);
  });

  it("allows many manual restaurants without an OSM id, but only one per OSM id", async () => {
    await Restaurant.create({ name: "Manual A", address: "x", createdBy: OWNER_ID });
    await Restaurant.create({ name: "Manual B", address: "x", createdBy: OWNER_ID });
    await Restaurant.create({ name: "Imported", address: "x", createdBy: OWNER_ID, osmId: "node/1" });

    await expect(
      Restaurant.create({ name: "Duplicate", address: "x", createdBy: OWNER_ID, osmId: "node/1" })
    ).rejects.toMatchObject({ code: 11000 });
  });
});
