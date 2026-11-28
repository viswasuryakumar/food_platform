const mongoose = require("mongoose");

/**
 * Cached place lookups, keyed by the normalised query text.
 *
 * Nominatim (OpenStreetMap's geocoder) is free but asks clients to cache and
 * stay under one request per second, so every answer — including "no match"
 * — is stored and reused. A TTL index expires rows after 30 days.
 */
const geocodeCacheSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  places: { type: [mongoose.Schema.Types.Mixed], default: [] },
  fetchedAt: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 30 },
});

module.exports = mongoose.model("GeocodeCache", geocodeCacheSchema);
