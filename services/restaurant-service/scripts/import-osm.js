#!/usr/bin/env node

/**
 * Pre-loads restaurants for an area from OpenStreetMap.
 *
 * The app also imports areas on demand the first time someone browses them
 * (lib/areaImport.js). This script is for seeding an area ahead of time, e.g.
 * before a demo, or for importing a curated, varied sample.
 *
 *   node scripts/import-osm.js [--lat 37.3352 --lng -121.8811] [--radius 800]
 *                              [--limit 20] [--varied] [--owner <userId>]
 *                              [--file osm.json] [--refresh-menus] [--dry-run]
 *
 *   --varied   one branch per chain, round-robin across cuisines (good demo mix)
 *   --owner    give the restaurants to this admin user id so they can edit them
 *
 * What is real and what is not is documented in lib/osm.js. The import is
 * idempotent: restaurants are matched on their OSM id and updated in place.
 */

const fs = require("fs");
const path = require("path");

require("dotenv").config({ path: path.join(__dirname, "..", ".env"), quiet: true });
const mongoose = require("mongoose");

const Restaurant = require("../models/Restaurant");
const { rebuildMenuProjection } = require("../lib/menuProjection");
const osm = require("../lib/osm");
const { OWNER_ID: DIRECTORY_OWNER } = require("../lib/areaImport");

// -------------------- ARGUMENTS --------------------
function parseArgs(argv) {
  const parsed = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (!argv[i].startsWith("--")) continue;
    const key = argv[i].slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) parsed[key] = true;
    else {
      parsed[key] = next;
      i += 1;
    }
  }
  return parsed;
}

const args = parseArgs(process.argv.slice(2));
const center = {
  lat: Number(args.lat ?? process.env.CAMPUS_LAT ?? 37.3352),
  lng: Number(args.lng ?? process.env.CAMPUS_LNG ?? -121.8811),
};
const radiusM = Number(args.radius ?? 800);
const limit = Number(args.limit ?? 20);
const dryRun = Boolean(args["dry-run"]);
const refreshMenus = Boolean(args["refresh-menus"]);
const varied = Boolean(args.varied);

// -------------------- SELECTION --------------------
/** Best-described places first; with --varied, one branch per chain. */
function selectCandidates(elements) {
  const seenNames = new Set();
  const candidates = [];
  for (const element of elements) {
    const candidate = osm.toCandidate(element);
    if (!candidate) continue;
    const key = candidate.name.toLowerCase();
    if (varied && seenNames.has(key)) continue;
    seenNames.add(key);
    candidates.push(candidate);
  }
  candidates.sort((a, b) => b.quality - a.quality || a.name.localeCompare(b.name));
  return varied ? pickVaried(candidates, limit) : candidates.slice(0, limit);
}

/** Round-robin across cuisines so the result is varied rather than ten coffee shops. */
function pickVaried(candidates, count) {
  const byCuisine = new Map();
  for (const candidate of candidates) {
    if (!byCuisine.has(candidate.rule.label)) byCuisine.set(candidate.rule.label, []);
    byCuisine.get(candidate.rule.label).push(candidate);
  }

  const picked = [];
  while (picked.length < count) {
    let added = false;
    for (const queue of byCuisine.values()) {
      if (queue.length && picked.length < count) {
        picked.push(queue.shift());
        added = true;
      }
    }
    if (!added) break;
  }
  return picked;
}

// -------------------- DATABASE --------------------
async function upsertRestaurant(candidate, ownerId) {
  const existing = await Restaurant.findOne({ osmId: candidate.osmId });
  const details = osm.restaurantDetails(candidate);

  // An admin may have edited an imported menu; only replace it when asked.
  const needsMenu = !existing || refreshMenus || existing.menu.length === 0;
  const menu = needsMenu ? await osm.buildMenu(candidate) : null;

  const restaurant = existing || new Restaurant({ createdBy: ownerId });
  Object.assign(restaurant, details);
  if (menu) {
    restaurant.menu = menu;
    restaurant.image = menu[0]?.image;
  }

  if (!dryRun) {
    await restaurant.save();
    await rebuildMenuProjection(restaurant);
  }

  const action = existing ? "updated " : "imported";
  console.log(`  ${action} ${restaurant.name} [${details.cuisine}] ${restaurant.menu.length} items`);
  return existing ? "updated" : "created";
}

// -------------------- MAIN --------------------
async function main() {
  if (!Number.isFinite(center.lat) || !Number.isFinite(center.lng)) {
    throw new Error("Invalid coordinates. Pass --lat and --lng.");
  }
  if (!process.env.MONGO_URI) throw new Error("MONGO_URI is not set (expected in restaurant-service/.env).");

  console.log(
    `Centre ${center.lat}, ${center.lng} | radius ${radiusM} m | limit ${limit}` +
      `${varied ? " | varied" : ""}${dryRun ? " | DRY RUN" : ""}`
  );

  await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 8000 });
  // The geospatial and osmId indexes must exist before any upsert relies on them.
  await Restaurant.createIndexes();

  let elements;
  if (args.file) {
    console.log(`Reading OSM data from ${args.file}`);
    elements = JSON.parse(fs.readFileSync(path.resolve(String(args.file)), "utf8")).elements || [];
  } else {
    console.log("Querying OpenStreetMap (this can take 10-60 seconds)...");
    elements = await osm.fetchOsmAround(center, radiusM, { limit: Math.max(limit * 3, 100) });
  }

  const picked = selectCandidates(elements);
  console.log(`OpenStreetMap returned ${elements.length} places; importing ${picked.length}.`);

  const ownerId = args.owner ? String(args.owner) : DIRECTORY_OWNER;
  const counts = { created: 0, updated: 0 };
  for (const candidate of picked) {
    counts[await upsertRestaurant(candidate, ownerId)] += 1;
  }

  console.log(
    `\nDone. ${counts.created} imported, ${counts.updated} updated.` +
      (dryRun ? " (dry run: nothing was written)" : "")
  );
}

main()
  .catch((err) => {
    console.error(`\nImport failed: ${err.message}`);
    process.exitCode = 1;
  })
  .finally(() => mongoose.connection.close().catch(() => {}));
