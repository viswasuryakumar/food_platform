const request = require("supertest");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");

process.env.AUTO_IMPORT_AREAS = "true";

const app = require("../app");
const Restaurant = require("../models/Restaurant");
const MenuItem = require("../models/MenuItem");
const AreaCoverage = require("../models/AreaCoverage");
const osm = require("../lib/osm");
const { ensureCoverage, OWNER_ID } = require("../lib/areaImport");

let mongod;

const CHICAGO = { lat: 41.8781, lng: -87.6298 };

/** Overpass-shaped elements around a point. */
function element(id, name, lat, lng, tags = {}) {
  return { type: "node", id, lat, lon: lng, tags: { amenity: "restaurant", name, ...tags } };
}

const CHICAGO_PLACES = [
  element(1, "Lou Malnati's", 41.8901, -87.6339, { cuisine: "pizza", "addr:housenumber": "439", "addr:street": "North Wells Street", "addr:city": "Chicago" }),
  element(2, "Portillo's", 41.8936, -87.6286, { cuisine: "hot_dog;burger" }),
  element(3, "Intelligentsia", 41.8847, -87.6250, { amenity: "cafe", cuisine: "coffee_shop" }),
  { type: "node", id: 4, lat: 41.88, lon: -87.63, tags: { amenity: "restaurant" } }, // no name: skipped
];

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await Promise.all([Restaurant.syncIndexes(), MenuItem.syncIndexes(), AreaCoverage.syncIndexes()]);
});

beforeEach(() => {
  jest.spyOn(osm, "fetchOsmAround").mockResolvedValue(CHICAGO_PLACES);
  jest.spyOn(osm, "buildMenu").mockImplementation(async (candidate) => [
    { name: `${candidate.rule.label} Special`, price: 10, category: candidate.rule.label, image: "https://example.test/dish.jpg" },
  ]);
});

afterEach(async () => {
  jest.restoreAllMocks();
  await Promise.all([Restaurant.deleteMany({}), MenuItem.deleteMany({}), AreaCoverage.deleteMany({})]);
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.connection.close();
  await mongod.stop();
});

describe("ensureCoverage", () => {
  it("imports an unseen area in the background and marks it ready", async () => {
    const first = await ensureCoverage(CHICAGO);
    expect(first.status).toBe("importing");

    expect(await first.done).toBe("ready");

    const restaurants = await Restaurant.find().sort({ name: 1 }).lean();
    expect(restaurants.map((r) => r.name)).toEqual(["Intelligentsia", "Lou Malnati's", "Portillo's"]);

    const coverage = await AreaCoverage.findOne().lean();
    expect(coverage).toMatchObject({ status: "ready", found: 3, imported: 3 });
  });

  it("stores real details and searchable normalised fields", async () => {
    await (await ensureCoverage(CHICAGO)).done;

    const lou = await Restaurant.findOne({ osmId: "node/1" }).lean();
    expect(lou).toMatchObject({
      address: "439 North Wells Street, Chicago",
      cuisine: "Italian",
      cuisine_normalized: "italian",
      name_normalized: "lou malnati's",
      source: "osm",
      createdBy: OWNER_ID,
      location: { type: "Point", coordinates: [-87.6339, 41.8901] },
    });
    expect(lou.menu[0].name_normalized).toBe("italian special");
    // The menu-item read model the AI assistant searches is filled in too.
    expect(await MenuItem.countDocuments({ restaurantId: lou._id })).toBe(1);
  });

  it("maps cuisines from OSM tags, primary tag first", async () => {
    await (await ensureCoverage(CHICAGO)).done;

    const byName = Object.fromEntries((await Restaurant.find().lean()).map((r) => [r.name, r.cuisine]));
    expect(byName).toEqual({ "Lou Malnati's": "Italian", "Portillo's": "American", Intelligentsia: "Cafe" });
  });

  it("serves a covered area from the database without fetching again", async () => {
    await (await ensureCoverage(CHICAGO)).done;

    const nearby = await ensureCoverage({ lat: CHICAGO.lat + 0.005, lng: CHICAGO.lng }); // ~550 m away
    expect(nearby.status).toBe("ready");
    expect(osm.fetchOsmAround).toHaveBeenCalledTimes(1);
  });

  it("does not start a second import while one is running", async () => {
    let release;
    osm.fetchOsmAround.mockReturnValue(new Promise((resolve) => (release = resolve)));

    const first = await ensureCoverage(CHICAGO);
    const second = await ensureCoverage(CHICAGO);

    expect(second.status).toBe("importing");
    expect(second.done).toBeUndefined();
    release(CHICAGO_PLACES);
    await first.done;
    expect(osm.fetchOsmAround).toHaveBeenCalledTimes(1);
  });

  it("fetches a separate import for a distant city", async () => {
    await (await ensureCoverage(CHICAGO)).done;
    const austin = await ensureCoverage({ lat: 30.2672, lng: -97.7431 });

    expect(austin.status).toBe("importing");
    await austin.done;
    expect(osm.fetchOsmAround).toHaveBeenCalledTimes(2);
  });

  it("does not duplicate restaurants when overlapping areas are imported", async () => {
    await (await ensureCoverage(CHICAGO)).done;
    await (await ensureCoverage({ lat: CHICAGO.lat + 0.03, lng: CHICAGO.lng })).done; // ~3.3 km: new area, same places

    expect(await Restaurant.countDocuments()).toBe(3);
  });

  it("records a failure and lets the area be retried later", async () => {
    osm.fetchOsmAround.mockRejectedValue(new Error("Every Overpass mirror failed"));

    const attempt = await ensureCoverage(CHICAGO);
    expect(await attempt.done).toBe("failed");
    expect((await ensureCoverage(CHICAGO)).status).toBe("failed");

    // Three minutes later the failed record is old enough to retry.
    osm.fetchOsmAround.mockResolvedValue(CHICAGO_PLACES);
    const retry = await ensureCoverage(CHICAGO, { now: Date.now() + 3 * 60 * 1000 });
    expect(retry.status).toBe("importing");
    expect(await retry.done).toBe("ready");
  });

  it("does nothing when automatic imports are switched off", async () => {
    process.env.AUTO_IMPORT_AREAS = "false";
    try {
      expect((await ensureCoverage(CHICAGO)).status).toBe("disabled");
      expect(osm.fetchOsmAround).not.toHaveBeenCalled();
    } finally {
      process.env.AUTO_IMPORT_AREAS = "true";
    }
  });
});

describe("GET /restaurants/search in a new city", () => {
  it("reports the import, then returns the city's restaurants nearest first", async () => {
    const first = await request(app).get("/restaurants/search").query({ ...CHICAGO, radius: 5000, limit: 10 });

    expect(first.status).toBe(200);
    expect(first.body.coverage.status).toBe("importing");

    // Let the background import finish, then ask again as the page would.
    await new Promise((resolve) => setTimeout(resolve, 200));
    const second = await request(app).get("/restaurants/search").query({ ...CHICAGO, radius: 5000, limit: 10 });

    expect(second.body.coverage.status).toBe("ready");
    expect(second.body.restaurants.map((r) => r.name)).toEqual(["Intelligentsia", "Lou Malnati's", "Portillo's"]);
    expect(second.body.restaurants[0].distanceM).toBeLessThan(second.body.restaurants[2].distanceM);
  });
});

describe("osm.toCandidate", () => {
  it("reads way centres as well as nodes", () => {
    const way = { type: "way", id: 9, center: { lat: 1, lon: 2 }, tags: { name: "Food Hall", amenity: "restaurant" } };
    expect(osm.toCandidate(way)).toMatchObject({ osmId: "way/9", lat: 1, lng: 2 });
  });

  it("skips places without a name or position", () => {
    expect(osm.toCandidate({ type: "node", id: 1, lat: 1, lon: 2, tags: {} })).toBeNull();
    expect(osm.toCandidate({ type: "node", id: 1, tags: { name: "X" } })).toBeNull();
  });
});
