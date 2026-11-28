const mongoose = require("mongoose");
const { ORDER_STATUSES } = require("../lib/orderStatus");

const orderItemSchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    price: { type: Number, required: true, min: 0 },
    quantity: { type: Number, required: true, min: 1 },
  },
  { _id: false }
);

/**
 * Append-only record of every status change. Gives us an auditable history
 * ("who moved this order to delivered, and when?") instead of only ever knowing
 * the current state.
 */
const statusEventSchema = new mongoose.Schema(
  {
    status: { type: String, enum: ORDER_STATUSES, required: true },
    at: { type: Date, default: Date.now },
    by: { type: String, default: "system" }, // user id, or "system"
  },
  { _id: false }
);

const pointSchema = new mongoose.Schema(
  {
    label: { type: String, trim: true, maxlength: 120 },
    lat: { type: Number, required: true, min: -90, max: 90 },
    lng: { type: Number, required: true, min: -180, max: 180 },
  },
  { _id: false }
);

const weatherSchema = new mongoose.Schema(
  {
    code: Number,
    label: String,
    delayFactor: Number,
    temperatureC: Number,
    windKph: Number,
  },
  { _id: false }
);

/**
 * Delivery plan, written once when the order is dispatched. The courier's live
 * position is derived from (route, startedAt, etaAt) rather than stored, so
 * tracking survives a restart and costs no writes per position update.
 */
const deliverySchema = new mongoose.Schema(
  {
    /** [[lat, lng], ...] along the road network. */
    route: { type: [[Number]], default: undefined },
    routeSource: { type: String, enum: ["osrm", "straight-line"] },
    distanceM: { type: Number, min: 0 },
    /** Real-world, weather-adjusted estimate in seconds. */
    estimatedS: { type: Number, min: 0 },
    /** Playback duration of the simulated courier in seconds. */
    simulatedS: { type: Number, min: 0 },
    startedAt: { type: Date },
    etaAt: { type: Date },
    arrivedAt: { type: Date },
    weather: { type: weatherSchema, default: undefined },
  },
  { _id: false }
);

const orderSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true, index: true },
    restaurantId: { type: String, required: true, index: true },
    /**
     * Snapshot of the restaurant's name and position at order time. An order is
     * a historical record: it must keep reading correctly even if the
     * restaurant is later renamed, moved or deleted.
     */
    restaurantName: { type: String, trim: true, maxlength: 160 },
    restaurantLocation: { type: pointSchema, default: undefined },
    dropoff: { type: pointSchema, default: undefined },
    delivery: { type: deliverySchema, default: undefined },
    items: {
      type: [orderItemSchema],
      required: true,
      validate: {
        validator: (items) => Array.isArray(items) && items.length > 0,
        message: "An order must contain at least one item.",
      },
    },
    totalPrice: { type: Number, required: true, min: 0 },
    status: {
      type: String,
      enum: ORDER_STATUSES,
      default: "pending",
      index: true,
    },
    statusHistory: { type: [statusEventSchema], default: [] },
    cancelledReason: { type: String },
  },
  { timestamps: true }
);

// Supports "my recent orders" without a full collection scan.
orderSchema.index({ userId: 1, createdAt: -1 });

module.exports = mongoose.model("Order", orderSchema);
