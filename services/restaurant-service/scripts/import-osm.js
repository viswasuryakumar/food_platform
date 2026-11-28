#!/usr/bin/env node

/**
 * Imports real restaurants around a campus from OpenStreetMap.
 *
 *   node scripts/import-osm.js [--lat 37.3352 --lng -121.8811] [--radius 800]
 *                              [--limit 20] [--owner <userId>] [--file osm.json]
 *                              [--refresh-menus] [--dry-run]
 *
 * What is real and what is not:
 *   - Restaurant name, cuisine, address, coordinates and opening hours are real,
 *     from OpenStreetMap (Overpass API, free, no key).
 *   - Dishes and photos come from TheMealDB (free), chosen by cuisine. They are
 *     plausible for the cuisine, NOT the restaurant's actual menu.
 *   - Prices are generated. No free source publishes real menu prices.
 *
 * The import is idempotent: restaurants are matched on their OSM id, so running
 * it again updates details in place instead of creating duplicates.
 */

const fs = require("fs");
const path = require("path");

require("dotenv").config({ path: path.join(__dirname, "..", ".env"), quiet: true });
const mongoose = require("mongoose");

const Restaurant = require("../models/Restaurant");
const { rebuildMenuProjection } = require("../lib/menuProjection");

const USER_AGENT = "campus-food-platform-importer/1.0";
const OVERPASS_MIRRORS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];
const MEALDB = "https://www.themealdb.com/api/json/v1/1";
const MENU_SIZE = 6;

// -------------------- ARGUMENTS --------------------
function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (!argv[i].startsWith("--")) continue;
    const key = argv[i].slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) args[key] = true;
    else {
      args[key] = next;
      i += 1;
    }
  }
  return args;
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

// -------------------- CUISINE MAPPING --------------------
/**
 * OSM cuisine tags are free-form ("pizza;sandwich", "bubble_tea"). Each rule
 * maps a set of tags to a display cuisine, where to find dishes in TheMealDB,
 * and a realistic price band for generated prices.
 *
 * TheMealDB names some areas by demonym and others by country, so each rule
 * lists every spelling to try.
 */
const CUISINE_RULES = [
  { label: "Italian", match: ["pizza", "italian", "pasta"], areas: ["Italian", "Italy"], price: [9, 17] },
  { label: "Mexican", match: ["mexican", "tex-mex", "burrito", "taco"], areas: ["Mexican", "Mexico"], price: [8, 14] },
  { label: "Indian", match: ["indian", "curry"], areas: ["Indian", "India"], price: [9, 16] },
  { label: "Vietnamese", match: ["vietnamese", "pho"], areas: ["Vietnamese", "Vietnam"], price: [9, 15] },
  { label: "Thai", match: ["thai"], areas: ["Thai", "Thailand"], price: [10, 16] },
  { label: "Japanese", match: ["japanese", "sushi", "ramen"], areas: ["Japanese", "Japan"], price: [10, 18] },
  { label: "Chinese", match: ["chinese", "asian", "noodle", "dumpling"], areas: ["Chinese", "China"], price: [9, 15] },
  { label: "French", match: ["french", "crepe"], areas: ["French", "France"], price: [11, 19] },
  { label: "Caribbean", match: ["caribbean", "jamaican"], areas: ["Jamaican", "Jamaica"], price: [10, 16] },
  { label: "Seafood", match: ["seafood", "fish"], categories: ["Seafood"], price: [12, 20] },
  {
    label: "Cafe",
    match: ["coffee_shop", "cafe", "bubble_tea", "donut", "dessert", "ice_cream", "juice", "breakfast", "bakery", "tea", "fruit"],
    categories: ["Breakfast", "Dessert"],
    price: [4, 9],
  },
  {
    label: "American",
    match: ["burger", "american", "sandwich", "wings", "chicken", "bbq", "steak", "hot_dog", "salad"],
    areas: ["American", "United States"],
    price: [8, 15],
  },
];
const DEFAULT_RULE = CUISINE_RULES[CUISINE_RULES.length - 1];

function ruleFor(tags) {
  const tokens = String(tags.cuisine || "")
    .toLowerCase()
    .split(/[;,]/)
    .map((t) => t.trim())
    .filter(Boolean);

  // Token order matters: OSM lists the primary cuisine first.
  for (const token of tokens) {
    const rule = CUISINE_RULES.find((r) => r.match.includes(token));
    if (rule) return rule;
  }
  if (tags.amenity === "cafe") return CUISINE_RULES.find((r) => r.label === "Cafe");
  return DEFAULT_RULE;
}

// -------------------- HELPERS --------------------
/** Small deterministic hash, so the same restaurant always gets the same menu and prices. */
function hash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

async function getJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { "User-Agent": USER_AGENT, Accept: "application/json", ...(options.headers || {}) },
    signal: AbortSignal.timeout(options.timeoutMs || 30000),
  });
  if (!response.ok) throw new Error(`${response.status} from ${new URL(url).host}`);
  return response.json();
}

function buildAddress(tags) {
  const street = [tags["addr:housenumber"], tags["addr:street"]].filter(Boolean).join(" ");
  const parts = [street, tags["addr:city"]].filter(Boolean);
  return parts.length ? parts.join(", ") : "Address not listed on OpenStreetMap";
}

// -------------------- OPENSTREETMAP --------------------
async function fetchOsmElements() {
  if (args.file) {
    console.log(`Reading OSM data from ${args.file}`);
    return JSON.parse(fs.readFileSync(path.resolve(String(args.file)), "utf8")).elements || [];
  }

  const around = `(around:${radiusM},${center.lat},${center.lng})`;
  const query =
    `[out:json][timeout:25];(` +
    `node["amenity"~"restaurant|fast_food|cafe"]["name"]${around};` +
    `way["amenity"~"restaurant|fast_food|cafe"]["name"]${around};` +
    `);out center tags 200;`;

  let lastError;
  for (const mirror of OVERPASS_MIRRORS) {
    try {
      console.log(`Querying ${new URL(mirror).host} ...`);
      const data = await getJson(mirror, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: `data=${encodeURIComponent(query)}`,
        timeoutMs: 90000,
      });
      return data.elements || [];
    } catch (err) {
      lastError = err;
      console.warn(`  failed: ${err.message}`);
    }
  }
  throw new Error(`Every Overpass mirror failed (last error: ${lastError?.message}). Try again later, or pass --file.`);
}

/** Turns raw OSM elements into candidate restaurants, best-described first. */
function toCandidates(elements) {
  const seenNames = new Set();
  const candidates = [];

  for (const element of elements) {
    const tags = element.tags || {};
    const lat = element.lat ?? element.center?.lat;
    const lng = element.lon ?? element.center?.lon;
    const name = String(tags.name || "").trim();
    if (!name || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;

    // One branch per chain: three identical Starbucks rows add nothing.
    const key = name.toLowerCase();
    if (seenNames.has(key)) continue;
    seenNames.add(key);

    candidates.push({
      osmId: `${element.type}/${element.id}`,
      name,
      tags,
      lat,
      lng,
      rule: ruleFor(tags),
      // Prefer well-described places: they make better demo data.
      quality: (tags.cuisine ? 2 : 0) + (tags["addr:street"] ? 1 : 0) + (tags.opening_hours ? 1 : 0),
    });
  }

  return candidates.sort((a, b) => b.quality - a.quality || a.name.localeCompare(b.name));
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

// -------------------- THEMEALDB --------------------
const dishPools = new Map();

/** All dishes available for a cuisine rule, fetched once per run. */
async function dishPool(rule) {
  if (dishPools.has(rule.label)) return dishPools.get(rule.label);

  const urls = [
    ...(rule.areas || []).map((area) => `${MEALDB}/filter.php?a=${encodeURIComponent(area)}`),
    ...(rule.categories || []).map((category) => `${MEALDB}/filter.php?c=${encodeURIComponent(category)}`),
  ];

  const meals = new Map();
  for (const url of urls) {
    try {
      const data = await getJson(url, { timeoutMs: 20000 });
      for (const meal of data.meals || []) meals.set(meal.idMeal, meal);
    } catch (err) {
      console.warn(`  TheMealDB lookup failed (${err.message})`);
    }
    // Areas are alternative spellings of one cuisine: stop at the first hit.
    if (rule.areas && meals.size > 0 && !rule.categories) break;
  }

  const pool = [...meals.values()];
  dishPools.set(rule.label, pool);
  return pool;
}

async function buildMenu(candidate) {
  let pool = await dishPool(candidate.rule);
  if (pool.length === 0 && candidate.rule !== DEFAULT_RULE) pool = await dishPool(DEFAULT_RULE);
  if (pool.length === 0) return [];

  const [low, high] = candidate.rule.price;
  const seed = hash(candidate.osmId);
  const menu = [];
  const used = new Set();

  for (let i = 0; menu.length < Math.min(MENU_SIZE, pool.length); i += 1) {
    const meal = pool[(seed + i * 7919) % pool.length];
    if (used.has(meal.idMeal)) continue;
    used.add(meal.idMeal);

    // Quarter-dollar steps within the cuisine's price band.
    const steps = Math.round((high - low) * 4);
    const price = low + (hash(`${candidate.osmId}:${meal.idMeal}`) % (steps + 1)) / 4;

    menu.push({
      name: String(meal.strMeal).slice(0, 120),
      price,
      category: candidate.rule.label,
      image: meal.strMealThumb,
      isAvailable: true,
    });
  }
  return menu;
}

// -------------------- DATABASE --------------------
async function resolveOwner() {
  const explicit = args.owner || process.env.IMPORT_OWNER_ID;
  if (explicit) return String(explicit);

  // Give the restaurants to an existing admin so they show up in a dashboard.
  const admin = await mongoose.connection.db
    .collection("users")
    .findOne({ role: "restaurant_admin" }, { sort: { createdAt: 1 } });
  if (admin) return String(admin._id);

  throw new Error("No restaurant_admin user exists. Register one first, or pass --owner <userId>.");
}

/**
 * Existing hand-entered restaurants have no coordinates, so their orders could
 * not be tracked on the map. Place each on a deterministic spot near the
 * campus centre (roughly 150-450 m out) so the map works for them too.
 */
async function backfillLocations() {
  const missing = await Restaurant.find({ "location.coordinates": { $exists: false } });
  for (const restaurant of missing) {
    const seed = hash(String(restaurant._id));
    const angle = ((seed % 360) * Math.PI) / 180;
    const distanceM = 150 + (seed % 300);
    const dLat = (distanceM * Math.cos(angle)) / 111320;
    const dLng = (distanceM * Math.sin(angle)) / (111320 * Math.cos((center.lat * Math.PI) / 180));

    restaurant.location = { type: "Point", coordinates: [center.lng + dLng, center.lat + dLat] };
    if (!dryRun) await restaurant.save();
    console.log(`  placed   ${restaurant.name} (approximate position near campus)`);
  }
  return missing.length;
}

async function upsertRestaurant(candidate, ownerId) {
  const existing = await Restaurant.findOne({ osmId: candidate.osmId });
  const details = {
    name: candidate.name.slice(0, 160),
    address: buildAddress(candidate.tags).slice(0, 300),
    cuisine: candidate.rule.label,
    openingHours: candidate.tags.opening_hours ? String(candidate.tags.opening_hours).slice(0, 300) : undefined,
    location: { type: "Point", coordinates: [candidate.lng, candidate.lat] },
    source: "osm",
    osmId: candidate.osmId,
    description:
      "Real restaurant imported from OpenStreetMap. Menu items are sample dishes " +
      "for this cuisine with generated prices, not the restaurant's actual menu.",
  };

  // An admin may have edited an imported menu; only replace it when asked.
  const needsMenu = !existing || refreshMenus || existing.menu.length === 0;
  const menu = needsMenu ? await buildMenu(candidate) : null;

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
    throw new Error("Invalid campus coordinates. Pass --lat and --lng.");
  }
  if (!process.env.MONGO_URI) throw new Error("MONGO_URI is not set (expected in restaurant-service/.env).");

  console.log(`Campus centre ${center.lat}, ${center.lng} | radius ${radiusM} m | limit ${limit}${dryRun ? " | DRY RUN" : ""}`);

  const elements = await fetchOsmElements();
  const picked = pickVaried(toCandidates(elements), limit);
  console.log(`OpenStreetMap returned ${elements.length} places; importing ${picked.length}.`);

  await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 8000 });
  // The geospatial and osmId indexes must exist before any upsert relies on them.
  await Restaurant.createIndexes();

  const ownerId = await resolveOwner();
  const counts = { created: 0, updated: 0 };
  for (const candidate of picked) {
    counts[await upsertRestaurant(candidate, ownerId)] += 1;
  }

  const placed = await backfillLocations();

  console.log(
    `\nDone. ${counts.created} imported, ${counts.updated} updated, ` +
      `${placed} existing restaurants given a map position.` +
      (dryRun ? " (dry run: nothing was written)" : "")
  );
}

main()
  .catch((err) => {
    console.error(`\nImport failed: ${err.message}`);
    process.exitCode = 1;
  })
  .finally(() => mongoose.connection.close().catch(() => {}));
