const AreaCoverage = require("../models/AreaCoverage");
const Restaurant = require("../models/Restaurant");
const MenuItem = require("../models/MenuItem");
const osm = require("./osm");

/** Radius fetched per import. Searches within half of it count as covered. */
const IMPORT_RADIUS_M = Number(process.env.AREA_IMPORT_RADIUS_M || 4000);
const COVERED_WITHIN_M = IMPORT_RADIUS_M / 2;
const MAX_PLACES_PER_IMPORT = Number(process.env.AREA_IMPORT_LIMIT || 400);
/** Re-fetch an area after this long, so new openings appear. */
const REFRESH_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
/** A failed area may be retried after this long. */
const RETRY_FAILED_AFTER_MS = 2 * 60 * 1000;
/** An "importing" record older than this belongs to a process that died. */
const STALE_IMPORT_MS = 5 * 60 * 1000;
/**
 * Imported restaurants are directory listings, not owned by any admin account.
 * Ownership is checked against real user ids, so no admin can edit them.
 */
const OWNER_ID = process.env.OSM_OWNER_ID || "osm-import";

function enabled() {
  return process.env.AUTO_IMPORT_AREAS !== "false";
}

/**
 * Imports run one at a time: the public Overpass servers ask for modest use,
 * and two people browsing the same new city should not trigger two fetches.
 */
let queue = Promise.resolve();
function serial(task) {
  const run = queue.then(task);
  queue = run.catch(() => {});
  return run;
}

function isFresh(record, now) {
  const age = now - new Date(record.updatedAt).getTime();
  if (record.status === "ready") return age < REFRESH_AFTER_MS;
  if (record.status === "importing") return age < STALE_IMPORT_MS;
  return age < RETRY_FAILED_AFTER_MS; // failed
}

/** Inserts the new restaurants (and their menu-search rows) found in one import. */
async function saveCandidates(candidates) {
  if (candidates.length === 0) return 0;

  const known = await Restaurant.find({ osmId: { $in: candidates.map((c) => c.osmId) } }, { osmId: 1 }).lean();
  const knownIds = new Set(known.map((r) => r.osmId));
  const fresh = candidates.filter((c) => !knownIds.has(c.osmId));
  if (fresh.length === 0) return 0;

  const docs = [];
  for (const candidate of fresh) {
    const menu = await osm.buildMenu(candidate);
    docs.push({ ...osm.restaurantDetails(candidate), createdBy: OWNER_ID, menu, image: menu[0]?.image });
  }

  // `ordered: false` keeps going past duplicates, which a concurrent import of
  // an overlapping area can produce; the unique osmId index rejects them.
  let inserted = [];
  try {
    inserted = await Restaurant.insertMany(docs, { ordered: false });
  } catch (err) {
    if (!err.insertedDocs && err.code !== 11000) throw err;
    inserted = err.insertedDocs || [];
  }

  const rows = inserted.flatMap((restaurant) =>
    (restaurant.menu || []).map((item) => ({
      restaurantId: restaurant._id,
      restaurantName: restaurant.name,
      itemId: item._id,
      name: item.name,
      name_normalized: item.name_normalized,
      price: item.price,
      category: item.category,
      image: item.image,
      isAvailable: item.isAvailable !== false,
    }))
  );
  if (rows.length) await MenuItem.insertMany(rows, { ordered: false }).catch(() => {});

  return inserted.length;
}

async function runImport(coverage, point) {
  try {
    const elements = await osm.fetchOsmAround(point, IMPORT_RADIUS_M, { limit: MAX_PLACES_PER_IMPORT });
    const candidates = elements.map(osm.toCandidate).filter(Boolean);
    const imported = await saveCandidates(candidates);

    await AreaCoverage.updateOne(
      { _id: coverage._id },
      { $set: { status: "ready", found: candidates.length, imported, finishedAt: new Date() }, $unset: { error: 1 } }
    );
    console.log(
      `[restaurant-service] area import near ${point.lat.toFixed(4)},${point.lng.toFixed(4)}: ` +
        `${candidates.length} places, ${imported} new`
    );
    return "ready";
  } catch (err) {
    console.warn(`[restaurant-service] area import failed: ${err.message}`);
    await AreaCoverage.updateOne(
      { _id: coverage._id },
      { $set: { status: "failed", error: String(err.message).slice(0, 300), finishedAt: new Date() } }
    );
    return "failed";
  }
}

/**
 * Makes sure restaurants around `point` have been loaded from OpenStreetMap.
 *
 * Returns immediately with the area's status; a missing area starts a
 * background import, so a search never waits on a slow third-party API. The
 * caller shows what exists now and asks again until the status is "ready".
 *
 * @returns {Promise<{status: "ready"|"importing"|"failed"|"disabled", done?: Promise}>}
 */
async function ensureCoverage(point, { now = Date.now() } = {}) {
  if (!enabled()) return { status: "disabled" };

  const nearby = await AreaCoverage.find({
    center: {
      $nearSphere: {
        $geometry: { type: "Point", coordinates: [point.lng, point.lat] },
        $maxDistance: COVERED_WITHIN_M,
      },
    },
  })
    .limit(10)
    .lean();

  const fresh = nearby.filter((record) => isFresh(record, now));
  if (fresh.some((r) => r.status === "ready")) return { status: "ready" };
  if (fresh.some((r) => r.status === "importing")) return { status: "importing" };
  if (fresh.some((r) => r.status === "failed")) return { status: "failed" };

  const coverage = await AreaCoverage.create({
    center: { type: "Point", coordinates: [point.lng, point.lat] },
    radiusM: IMPORT_RADIUS_M,
    status: "importing",
  });
  const done = serial(() => runImport(coverage, point));
  // Never let a background failure surface as an unhandled rejection.
  done.catch(() => {});
  return { status: "importing", done };
}

module.exports = { ensureCoverage, saveCandidates, IMPORT_RADIUS_M, COVERED_WITHIN_M, OWNER_ID };
