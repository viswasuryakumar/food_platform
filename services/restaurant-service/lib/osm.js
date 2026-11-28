/**
 * OpenStreetMap restaurant data, shared by the on-demand area importer
 * (lib/areaImport.js) and the command-line importer (scripts/import-osm.js).
 *
 * What is real and what is not:
 *   - Name, cuisine, address, coordinates and opening hours are real, from
 *     OpenStreetMap via the Overpass API (free, no key).
 *   - Dishes and photos come from TheMealDB (free), chosen by cuisine. They are
 *     plausible for the cuisine, NOT the restaurant's actual menu.
 *   - Prices are generated. No free source publishes real menu prices.
 */

const DishPool = require("../models/DishPool");

const USER_AGENT = process.env.OSM_USER_AGENT || "campus-food-platform/1.0";
const OVERPASS_MIRRORS = (
  process.env.OVERPASS_URLS ||
  [
    "https://overpass-api.de/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
  ].join(",")
)
  .split(",")
  .map((u) => u.trim())
  .filter(Boolean);
const OVERPASS_TIMEOUT_MS = Number(process.env.OVERPASS_TIMEOUT_MS || 60000);
const MEALDB = (process.env.MEALDB_URL || "https://www.themealdb.com/api/json/v1/1").replace(/\/$/, "");
const MENU_SIZE = 6;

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
  { label: "Mexican", match: ["mexican", "tex-mex", "burrito", "taco", "latin_american"], areas: ["Mexican", "Mexico"], price: [8, 14] },
  { label: "Indian", match: ["indian", "curry", "pakistani", "nepalese"], areas: ["Indian", "India"], price: [9, 16] },
  { label: "Vietnamese", match: ["vietnamese", "pho"], areas: ["Vietnamese", "Vietnam"], price: [9, 15] },
  { label: "Thai", match: ["thai"], areas: ["Thai", "Thailand"], price: [10, 16] },
  { label: "Japanese", match: ["japanese", "sushi", "ramen"], areas: ["Japanese", "Japan"], price: [10, 18] },
  { label: "Chinese", match: ["chinese", "asian", "noodle", "dumpling", "korean"], areas: ["Chinese", "China"], price: [9, 15] },
  { label: "French", match: ["french", "crepe"], areas: ["French", "France"], price: [11, 19] },
  { label: "Greek", match: ["greek", "mediterranean", "middle_eastern", "lebanese", "turkish", "kebab", "falafel"], areas: ["Greek", "Greece"], price: [10, 17] },
  { label: "Caribbean", match: ["caribbean", "jamaican"], areas: ["Jamaican", "Jamaica"], price: [10, 16] },
  { label: "Seafood", match: ["seafood", "fish", "fish_and_chips", "poke"], categories: ["Seafood"], price: [12, 20] },
  {
    label: "Cafe",
    match: ["coffee_shop", "cafe", "bubble_tea", "donut", "dessert", "ice_cream", "juice", "breakfast", "bakery", "tea", "fruit", "bagel", "smoothie"],
    categories: ["Breakfast", "Dessert"],
    price: [4, 9],
  },
  {
    label: "American",
    match: ["burger", "american", "sandwich", "wings", "chicken", "bbq", "steak", "steak_house", "hot_dog", "salad", "diner", "regional"],
    areas: ["American", "United States"],
    price: [8, 15],
  },
];
const DEFAULT_RULE = CUISINE_RULES[CUISINE_RULES.length - 1];

function ruleFor(tags = {}) {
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

// -------------------- OVERPASS --------------------
/**
 * Named restaurants, fast-food places and cafés within `radiusM` of a point.
 * Tries each Overpass mirror in turn: the public servers are free, slow
 * (10-30 s for a city centre) and frequently overloaded.
 */
async function fetchOsmAround({ lat, lng }, radiusM, { limit = 400 } = {}) {
  const around = `(around:${Math.round(radiusM)},${lat},${lng})`;
  const query =
    `[out:json][timeout:50];(` +
    `node["amenity"~"^(restaurant|fast_food|cafe)$"]["name"]${around};` +
    `way["amenity"~"^(restaurant|fast_food|cafe)$"]["name"]${around};` +
    `);out center tags ${limit};`;

  let lastError;
  for (const mirror of OVERPASS_MIRRORS) {
    try {
      const data = await getJson(mirror, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: `data=${encodeURIComponent(query)}`,
        timeoutMs: OVERPASS_TIMEOUT_MS,
      });
      // Overpass reports server-side timeouts in `remark` with a 200 status.
      if (data.remark && /runtime error|timed out/i.test(data.remark) && !data.elements?.length) {
        throw new Error(`Overpass: ${data.remark}`);
      }
      return data.elements || [];
    } catch (err) {
      lastError = err;
      console.warn(`[restaurant-service] Overpass mirror ${new URL(mirror).host} failed: ${err.message}`);
    }
  }
  throw new Error(`Every Overpass mirror failed (last error: ${lastError?.message})`);
}

/** One OSM element as an importable restaurant, or null if it lacks a name or position. */
function toCandidate(element) {
  const tags = element?.tags || {};
  const lat = element?.lat ?? element?.center?.lat;
  const lng = element?.lon ?? element?.center?.lon;
  const name = String(tags.name || "").trim();
  if (!name || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;

  return {
    osmId: `${element.type}/${element.id}`,
    name,
    tags,
    lat,
    lng,
    rule: ruleFor(tags),
    // Better-described places make better listings; used to order imports.
    quality: (tags.cuisine ? 2 : 0) + (tags["addr:street"] ? 1 : 0) + (tags.opening_hours ? 1 : 0),
  };
}

// -------------------- THEMEALDB --------------------
const memoryPools = new Map();

/**
 * All dishes TheMealDB has for a cuisine rule. Cached in memory and in
 * MongoDB, so after the first import of each cuisine, menus are built with no
 * network calls at all.
 */
async function dishPool(rule) {
  if (memoryPools.has(rule.label)) return memoryPools.get(rule.label);

  const stored = await DishPool.findOne({ cuisine: rule.label }).lean();
  if (stored?.dishes?.length) {
    memoryPools.set(rule.label, stored.dishes);
    return stored.dishes;
  }

  const urls = [
    ...(rule.areas || []).map((area) => `${MEALDB}/filter.php?a=${encodeURIComponent(area)}`),
    ...(rule.categories || []).map((category) => `${MEALDB}/filter.php?c=${encodeURIComponent(category)}`),
  ];

  const meals = new Map();
  for (const url of urls) {
    try {
      const data = await getJson(url, { timeoutMs: 20000 });
      for (const meal of data.meals || []) {
        meals.set(meal.idMeal, { id: meal.idMeal, name: meal.strMeal, image: meal.strMealThumb });
      }
    } catch (err) {
      console.warn(`[restaurant-service] TheMealDB lookup failed: ${err.message}`);
    }
    // Areas are alternative spellings of one cuisine: stop at the first hit.
    if (rule.areas && !rule.categories && meals.size > 0) break;
  }

  const dishes = [...meals.values()];
  if (dishes.length) {
    memoryPools.set(rule.label, dishes);
    await DishPool.updateOne({ cuisine: rule.label }, { $set: { dishes, fetchedAt: new Date() } }, { upsert: true });
  }
  return dishes;
}

/** A sample menu for a restaurant: deterministic dishes from its cuisine, generated prices. */
async function buildMenu(candidate) {
  let pool = await dishPool(candidate.rule);
  if (pool.length === 0 && candidate.rule !== DEFAULT_RULE) pool = await dishPool(DEFAULT_RULE);
  if (pool.length === 0) return [];

  const [low, high] = candidate.rule.price;
  const seed = hash(candidate.osmId);
  const menu = [];
  const used = new Set();

  for (let i = 0; menu.length < Math.min(MENU_SIZE, pool.length) && i < pool.length * 3; i += 1) {
    const dish = pool[(seed + i * 7919) % pool.length];
    if (used.has(dish.id)) continue;
    used.add(dish.id);

    // Quarter-dollar steps within the cuisine's price band.
    const steps = Math.round((high - low) * 4);
    const price = low + (hash(`${candidate.osmId}:${dish.id}`) % (steps + 1)) / 4;

    menu.push({
      name: String(dish.name).slice(0, 120),
      price,
      category: candidate.rule.label,
      image: dish.image,
      isAvailable: true,
    });
  }
  return menu;
}

/** The fields an imported restaurant gets from OSM (menu and owner are set separately). */
function restaurantDetails(candidate) {
  return {
    name: candidate.name.slice(0, 160),
    address: buildAddress(candidate.tags).slice(0, 300),
    cuisine: candidate.rule.label,
    openingHours: candidate.tags.opening_hours ? String(candidate.tags.opening_hours).slice(0, 300) : undefined,
    location: { type: "Point", coordinates: [candidate.lng, candidate.lat] },
    source: "osm",
    osmId: candidate.osmId,
    description:
      "Real restaurant from OpenStreetMap. Menu items are sample dishes for this " +
      "cuisine with generated prices, not the restaurant's actual menu.",
  };
}

module.exports = {
  CUISINE_RULES,
  DEFAULT_RULE,
  ruleFor,
  hash,
  buildAddress,
  fetchOsmAround,
  toCandidate,
  dishPool,
  buildMenu,
  restaurantDetails,
  _resetDishPoolsForTests: () => memoryPools.clear(),
};
