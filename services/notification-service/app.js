const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const { z } = require("zod");

const { HttpError, asyncHandler, errorHandler, notFoundHandler } = require("./lib/http");
const { validate } = require("./lib/validate");

/**
 * Builds the HTTP half of the notification service. The WebSocket half is
 * attached in index.js, because it needs the underlying http.Server.
 *
 * @param {{registry: import('./lib/registry').ConnectionRegistry, deliver: Function}} deps
 */
function createApp({ registry, deliver, deliverCourier }) {
  const app = express();

  app.use(helmet());
  app.use(cors());
  app.use(express.json({ limit: "50kb" }));

  const notifySchema = z.object({
    orderId: z.string().trim().min(1),
    userId: z.string().trim().min(1),
    restaurantId: z.string().trim().optional(),
    status: z.string().trim().min(1),
  });

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: "notification-service", uptime: process.uptime() });
  });

  app.get("/health/ready", (_req, res) => {
    // No database dependency, so readiness reports live socket stats instead —
    // useful for spotting an instance that has silently stopped accepting them.
    res.json({ status: "ready", service: "notification-service", sockets: registry.stats() });
  });

  /**
   * Publish endpoint, called by order-service.
   *
   * Guarded by a shared internal token: without it, anyone who can reach this
   * port could forge "your order was delivered" messages to any user.
   */
  function requireInternal(req, _res, next) {
    const expected = process.env.INTERNAL_SERVICE_TOKEN;
    if (!expected || req.headers["x-internal-token"] !== expected) {
      return next(new HttpError(403, "Internal endpoint", "FORBIDDEN"));
    }
    return next();
  }

  app.post(
    "/notify",
    requireInternal,
    validate(notifySchema),
    asyncHandler(async (req, res) => {
      const delivered = await deliver(req.body);
      res.json({ message: "Notification dispatched", delivered });
    })
  );

  const courierSchema = z.object({
    orderId: z.string().trim().min(1),
    userId: z.string().trim().min(1),
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    progress: z.number().min(0).max(1),
    etaAt: z.string().trim().optional(),
  });

  /**
   * Live courier position for an order in transit. Same internal guard as
   * /notify: an unauthenticated caller could otherwise spoof a courier's
   * location on any customer's map.
   */
  app.post(
    "/notify/courier",
    requireInternal,
    validate(courierSchema),
    asyncHandler(async (req, res) => {
      const delivered = deliverCourier ? await deliverCourier(req.body) : 0;
      res.json({ message: "Location dispatched", delivered });
    })
  );

  app.use(notFoundHandler);
  app.use(errorHandler("notification-service"));

  return app;
}

module.exports = { createApp };
