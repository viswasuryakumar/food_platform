const mongoose = require("mongoose");

/**
 * One on-demand import of restaurants around a point.
 *
 * Restaurants are loaded from OpenStreetMap the first time someone browses an
 * area, not up front (the US alone has over a million). Each record says "the
 * circle around `center` with `radiusM` has been fetched", so later searches
 * there are served from MongoDB with no external calls.
 */
const areaCoverageSchema = new mongoose.Schema(
  {
    center: {
      type: { type: String, enum: ["Point"], required: true },
      coordinates: { type: [Number], required: true }, // [lng, lat]
    },
    radiusM: { type: Number, required: true },
    status: { type: String, enum: ["importing", "ready", "failed"], required: true },
    found: { type: Number, default: 0 },
    imported: { type: Number, default: 0 },
    error: { type: String },
    finishedAt: { type: Date },
  },
  { timestamps: true }
);

areaCoverageSchema.index({ center: "2dsphere" });

module.exports = mongoose.model("AreaCoverage", areaCoverageSchema);
