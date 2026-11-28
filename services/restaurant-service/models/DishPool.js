const mongoose = require("mongoose");

/**
 * TheMealDB dishes per cuisine, used to build sample menus for imported
 * restaurants. Cached so importing a new area needs no TheMealDB calls once
 * each cuisine has been seen; refreshed after 30 days.
 */
const dishPoolSchema = new mongoose.Schema({
  cuisine: { type: String, required: true, unique: true },
  dishes: [{ _id: false, id: String, name: String, image: String }],
  fetchedAt: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 30 },
});

module.exports = mongoose.model("DishPool", dishPoolSchema);
