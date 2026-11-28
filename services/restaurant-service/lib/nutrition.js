const NutritionCache = require("../models/NutritionCache");

const SEARCH_URL = (
  process.env.OPENFOODFACTS_SEARCH_URL || "https://search.openfoodfacts.org"
).replace(/\/$/, "");
const TIMEOUT_MS = Number(process.env.NUTRITION_TIMEOUT_MS || 6000);
// Open Food Facts asks API clients to identify themselves.
const USER_AGENT = process.env.NUTRITION_USER_AGENT || "campus-food-platform/1.0";

function normalizeKey(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function round(value, digits = 1) {
  const factor = 10 ** digits;
  return Math.round(Number(value) * factor) / factor;
}

/**
 * Picks the first search hit that actually carries an energy value, and
 * reduces it to the handful of per-100g figures the UI shows.
 */
function pickNutrition(hits) {
  for (const hit of Array.isArray(hits) ? hits : []) {
    const n = hit?.nutriments;
    const kcal = Number(n?.["energy-kcal_100g"]);
    if (!n || !Number.isFinite(kcal) || kcal <= 0) continue;

    const optional = (key) => (Number.isFinite(Number(n[key])) ? round(n[key]) : null);
    return {
      matchedProduct: String(hit.product_name || "").trim() || null,
      per: "100g",
      kcal: Math.round(kcal),
      proteinG: optional("proteins_100g"),
      carbsG: optional("carbohydrates_100g"),
      fatG: optional("fat_100g"),
      source: "Open Food Facts",
    };
  }
  return null;
}

async function searchOpenFoodFacts(query) {
  const url =
    `${SEARCH_URL}/search?q=${encodeURIComponent(query)}` +
    `&page_size=8&fields=product_name,nutriments`;

  const response = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Open Food Facts responded ${response.status}`);

  const data = await response.json();
  return pickNutrition(data?.hits);
}

/**
 * Approximate nutrition for a dish name.
 *
 * Open Food Facts catalogues packaged products, not restaurant recipes, so the
 * result is the closest product match — a useful estimate, never a claim about
 * what a specific kitchen serves. Callers must present it as approximate.
 *
 * @returns {Promise<{nutrition: object|null, cached: boolean}>}
 * @throws when the upstream is unreachable and nothing is cached.
 */
async function lookupNutrition(dishName, { search = searchOpenFoodFacts } = {}) {
  const key = normalizeKey(dishName);
  if (!key) return { nutrition: null, cached: false };

  const hit = await NutritionCache.findOne({ key }).lean();
  if (hit) return { nutrition: hit.nutrition, cached: true };

  const nutrition = await search(key);

  // Upsert rather than create: two concurrent first lookups must not collide
  // on the unique key.
  await NutritionCache.updateOne(
    { key },
    { $set: { nutrition, fetchedAt: new Date() } },
    { upsert: true }
  );

  return { nutrition, cached: false };
}

module.exports = { lookupNutrition, pickNutrition, normalizeKey };
