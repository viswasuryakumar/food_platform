const mongoose = require("mongoose");

/**
 * Cached nutrition lookups, keyed by normalised dish name.
 *
 * Open Food Facts is a free community API with strict rate limits, so every
 * answer — including "nothing found" — is stored and reused. A TTL index lets
 * MongoDB expire stale rows on its own.
 */
const nutritionCacheSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  /** null means the lookup succeeded but found no usable match. */
  nutrition: { type: mongoose.Schema.Types.Mixed, default: null },
  fetchedAt: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 30 },
});

module.exports = mongoose.model("NutritionCache", nutritionCacheSchema);
