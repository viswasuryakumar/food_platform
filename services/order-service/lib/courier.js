const Order = require("../models/Order");
const { pointAlongRoute, progressAt } = require("./geo");
const { publishOrderEvent, publishCourierLocation } = require("./notifier");

const TICK_MS = Number(process.env.COURIER_TICK_MS || 2000);

/** orderId -> interval handle, for deliveries this process is animating. */
const active = new Map();

function stop(orderId) {
  const handle = active.get(orderId);
  if (handle) clearInterval(handle);
  active.delete(orderId);
}

/**
 * Marks the order delivered once the simulated courier arrives.
 *
 * Re-reads the order first: an admin may already have marked it delivered, in
 * which case this is a no-op rather than a duplicate transition.
 */
async function completeDelivery(orderId) {
  const order = await Order.findById(orderId);
  if (!order || order.status !== "on-the-way") return false;

  const at = new Date();
  order.status = "delivered";
  order.statusHistory.push({ status: "delivered", at, by: "system" });
  if (order.delivery) order.delivery.arrivedAt = at;
  await order.save();

  await publishOrderEvent({
    orderId: String(order._id),
    userId: order.userId,
    restaurantId: order.restaurantId,
    status: order.status,
  });
  return true;
}

/**
 * Starts pushing live courier positions for a dispatched order.
 *
 * The position is a pure function of the stored plan and the clock, so this
 * timer holds no state of its own. If the process restarts mid-delivery,
 * `resumeActiveDeliveries` picks the trip up at the correct point, and the
 * browser can compute the same position itself if the socket drops.
 */
function startCourier(order) {
  const orderId = String(order._id);
  const delivery = order.delivery;
  if (!delivery?.route?.length || !delivery.etaAt || active.has(orderId)) return false;

  const { route, startedAt, etaAt } = delivery;
  const userId = order.userId;

  const tick = async () => {
    const progress = progressAt(startedAt, etaAt);
    const position = pointAlongRoute(route, progress);

    if (position) {
      await publishCourierLocation({ orderId, userId, ...position, progress, etaAt });
    }

    if (progress >= 1) {
      stop(orderId);
      try {
        await completeDelivery(orderId);
      } catch (err) {
        console.error(`[order-service] could not complete delivery ${orderId}: ${err.message}`);
      }
    }
  };

  const handle = setInterval(tick, TICK_MS);
  // Never keep the process alive just to animate a courier.
  if (typeof handle.unref === "function") handle.unref();
  active.set(orderId, handle);
  tick();
  return true;
}

/** Re-attaches to deliveries that were in flight when the process last stopped. */
async function resumeActiveDeliveries() {
  const orders = await Order.find({ status: "on-the-way", "delivery.etaAt": { $exists: true } });
  for (const order of orders) startCourier(order);
  return orders.length;
}

function stopAll() {
  for (const orderId of [...active.keys()]) stop(orderId);
}

module.exports = { startCourier, resumeActiveDeliveries, stopAll, completeDelivery };
