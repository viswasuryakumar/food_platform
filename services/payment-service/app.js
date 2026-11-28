const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const mongoose = require("mongoose");
const { randomUUID } = require("crypto");
const { z } = require("zod");

const Payment = require("./models/payment");
const { PAYMENT_METHODS } = require("./models/payment");
const { fetchOrder, markOrderPaid } = require("./lib/orderClient");
const { getStripe, getPublishableKey, stripeEnabled, isLiveKey } = require("./lib/stripeClient");
const { validate } = require("./lib/validate");
const { HttpError, asyncHandler, errorHandler, notFoundHandler } = require("./lib/http");

const app = express();

app.use(helmet());
app.use(cors());
app.use(express.json({ limit: "50kb" }));

function requireUser(req, _res, next) {
  const userId = req.headers["x-user-id"];
  if (!userId) return next(new HttpError(401, "Authentication required", "UNAUTHENTICATED"));
  req.user = { id: String(userId), role: String(req.headers["x-user-role"] || "user") };
  return next();
}

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, "Must be a valid id");

// Note there is no `amount` field: the charge is priced from the stored order,
// never from the request body. A client that could name its own price could pay
// one cent for a forty dollar order.
const chargeSchema = z.object({
  orderId: objectId,
  method: z.enum(PAYMENT_METHODS).default("card"),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
});

const intentSchema = z.object({ orderId: objectId });

const confirmSchema = z.object({
  orderId: objectId,
  paymentIntentId: z.string().trim().regex(/^pi_[A-Za-z0-9_]+$/, "Must be a PaymentIntent id"),
});

const CURRENCY = "usd";
/** Stripe refuses card charges below 50 cents in USD. */
const STRIPE_MIN_CENTS = 50;

/** Integer cents, to avoid float drift (13.10 * 100 is not exactly 1310). */
function toCents(amount) {
  return Math.round(Number(amount) * 100);
}

const historyQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

app.get("/health", (_req, res) => {
  res.json({ status: "ok", service: "payment-service", uptime: process.uptime() });
});

app.get("/health/ready", (_req, res) => {
  const dbReady = mongoose.connection.readyState === 1;
  res.status(dbReady ? 200 : 503).json({
    status: dbReady ? "ready" : "not_ready",
    service: "payment-service",
    dependencies: { mongodb: dbReady ? "up" : "down" },
  });
});

app.use(requireUser);

/** Tells the checkout page which payment flow to render. */
app.get("/payments/config", (_req, res) => {
  if (!stripeEnabled()) return res.json({ provider: "simulated" });
  return res.json({
    provider: "stripe",
    publishableKey: getPublishableKey(),
    currency: CURRENCY,
    testMode: !isLiveKey(),
  });
});

function replay(res, payment) {
  return res.status(200).json({
    message: "Payment already processed",
    payment,
    idempotentReplay: true,
  });
}

/**
 * Step 1 of a Stripe payment: create a PaymentIntent for the order.
 *
 * The amount comes from the stored order, exactly as in the simulated flow.
 * The Stripe idempotency key is derived from the order and amount, so a
 * double-click or a retry returns the same intent instead of opening a second
 * one for the same order.
 */
app.post(
  "/payments/intent",
  validate(intentSchema),
  asyncHandler(async (req, res) => {
    const stripe = getStripe();
    if (!stripe || !stripeEnabled()) {
      throw new HttpError(409, "Stripe is not configured on this server", "STRIPE_NOT_CONFIGURED");
    }
    if (isLiveKey()) {
      throw new HttpError(503, "Live Stripe keys are not allowed here", "STRIPE_LIVE_KEY_REFUSED");
    }

    const { orderId } = req.body;
    const order = await fetchOrder(orderId, req.user.id);

    if (order.userId !== req.user.id) {
      throw new HttpError(403, "You cannot pay for another user's order", "FORBIDDEN");
    }
    if (order.status !== "pending") {
      throw new HttpError(409, `Order is "${order.status}" and cannot be paid`, "ORDER_NOT_PAYABLE");
    }

    const amount = toCents(order.totalPrice);
    if (amount < STRIPE_MIN_CENTS) {
      throw new HttpError(422, "Order total is below the card minimum", "AMOUNT_TOO_SMALL");
    }

    let intent;
    try {
      intent = await stripe.paymentIntents.create(
        {
          amount,
          currency: CURRENCY,
          automatic_payment_methods: { enabled: true },
          // Metadata is how /confirm proves this intent belongs to this order.
          metadata: { orderId, userId: req.user.id },
        },
        { idempotencyKey: `intent_${orderId}_${amount}` }
      );
    } catch (err) {
      console.error(`[payment-service] Stripe intent failed for order ${orderId}: ${err.message}`);
      throw new HttpError(502, "The payment provider rejected the request", "STRIPE_ERROR");
    }

    res.status(201).json({
      clientSecret: intent.client_secret,
      paymentIntentId: intent.id,
      // "succeeded" here means an earlier checkout already charged the card;
      // the client should confirm instead of showing the card form again.
      status: intent.status,
      amount: amount / 100,
      currency: CURRENCY,
    });
  })
);

/**
 * Step 2 of a Stripe payment: record a payment the browser says it completed.
 *
 * Nothing the browser sends is trusted. The intent is fetched from Stripe with
 * the secret key, and must have succeeded, belong to this order and user, and
 * be for the order's exact total — otherwise a caller could present someone
 * else's intent, or a cheaper one, to get an order marked paid.
 */
app.post(
  "/payments/confirm",
  validate(confirmSchema),
  asyncHandler(async (req, res) => {
    const stripe = getStripe();
    if (!stripe) {
      throw new HttpError(409, "Stripe is not configured on this server", "STRIPE_NOT_CONFIGURED");
    }

    const { orderId, paymentIntentId } = req.body;

    const existing = await Payment.findOne({ orderId, userId: req.user.id, status: "succeeded" });
    if (existing) {
      // Self-healing retry: if an earlier attempt recorded the payment but
      // crashed before the order was updated, this finishes the job. The
      // order-side call is idempotent, so repeating it is harmless.
      await markOrderPaid(orderId, req.user.id);
      return replay(res, existing);
    }

    const order = await fetchOrder(orderId, req.user.id);
    if (order.userId !== req.user.id) {
      throw new HttpError(403, "You cannot pay for another user's order", "FORBIDDEN");
    }

    let intent;
    try {
      intent = await stripe.paymentIntents.retrieve(paymentIntentId);
    } catch (err) {
      console.error(`[payment-service] Stripe retrieve failed (${paymentIntentId}): ${err.message}`);
      throw new HttpError(502, "Could not verify the payment with the provider", "STRIPE_ERROR");
    }

    if (intent.metadata?.orderId !== orderId || intent.metadata?.userId !== req.user.id) {
      throw new HttpError(403, "This payment does not belong to this order", "INTENT_MISMATCH");
    }
    if (intent.status !== "succeeded") {
      throw new HttpError(402, `Payment is "${intent.status}", not completed`, "PAYMENT_NOT_COMPLETED");
    }
    if (intent.amount !== toCents(order.totalPrice) || intent.currency !== CURRENCY) {
      throw new HttpError(409, "Paid amount does not match the order total", "AMOUNT_MISMATCH");
    }
    if (order.status !== "pending") {
      throw new HttpError(409, `Order is "${order.status}" and cannot be paid`, "ORDER_NOT_PAYABLE");
    }

    let payment;
    try {
      payment = await Payment.create({
        orderId,
        userId: req.user.id,
        amount: order.totalPrice,
        method: "card",
        status: "succeeded",
        provider: "stripe",
        transactionId: intent.id,
        // One intent can only ever be recorded once.
        idempotencyKey: intent.id,
      });
    } catch (err) {
      if (err.code === 11000) {
        const winner = await Payment.findOne({ orderId, status: "succeeded" });
        if (winner && winner.userId === req.user.id) return replay(res, winner);
      }
      throw err;
    }

    await markOrderPaid(orderId, req.user.id);

    return res.status(201).json({ message: "Payment successful", payment });
  })
);

app.post(
  "/payments/charge",
  validate(chargeSchema),
  asyncHandler(async (req, res) => {
    // With Stripe configured, the simulated processor must be closed off —
    // otherwise it would be a free bypass around the real payment.
    if (stripeEnabled()) {
      throw new HttpError(409, "Card payments are handled by Stripe", "USE_STRIPE");
    }

    const { orderId, method } = req.body;
    // Header form is the industry convention (Stripe et al.); body is accepted
    // as a fallback. Absent a key we generate one, so the request still works
    // but gains no retry protection.
    const idempotencyKey =
      req.headers["idempotency-key"] || req.body.idempotencyKey || randomUUID();

    // Replaying a completed charge must return the original result, not a new one.
    const existing = await Payment.findOne({ userId: req.user.id, idempotencyKey });
    if (existing) {
      return res.status(200).json({
        message: "Payment already processed",
        payment: existing,
        idempotentReplay: true,
      });
    }

    const order = await fetchOrder(orderId, req.user.id);

    if (order.userId !== req.user.id) {
      throw new HttpError(403, "You cannot pay for another user's order", "FORBIDDEN");
    }

    if (order.status !== "pending") {
      /**
       * The order may have become non-payable because a concurrent request
       * carrying *this same key* already paid it: both requests passed the
       * idempotency lookup above before either wrote. Re-check now, so a
       * retried request still returns the original payment instead of a 409.
       *
       * A different key on an already-paid order is a genuinely distinct
       * request and must still be rejected.
       */
      const winner = await Payment.findOne({ userId: req.user.id, idempotencyKey });
      if (winner) {
        return res.status(200).json({
          message: "Payment already processed",
          payment: winner,
          idempotentReplay: true,
        });
      }

      throw new HttpError(
        409,
        `Order is "${order.status}" and cannot be paid`,
        "ORDER_NOT_PAYABLE"
      );
    }

    let payment;
    try {
      payment = await Payment.create({
        orderId,
        userId: req.user.id,
        amount: order.totalPrice, // authoritative, from the order
        method,
        status: "succeeded",
        transactionId: randomUUID(),
        idempotencyKey,
      });
    } catch (err) {
      // A unique-index violation means a concurrent request won the race.
      // Return that winner's result instead of surfacing a 500.
      if (err.code === 11000) {
        const winner = await Payment.findOne({
          $or: [{ userId: req.user.id, idempotencyKey }, { orderId, status: "succeeded" }],
        });
        if (winner) {
          return res.status(200).json({
            message: "Payment already processed",
            payment: winner,
            idempotentReplay: true,
          });
        }
      }
      throw err;
    }

    await markOrderPaid(orderId, req.user.id);

    return res.status(201).json({ message: "Payment successful", payment });
  })
);

app.get(
  "/payments/history",
  validate(historyQuerySchema, "query"),
  asyncHandler(async (req, res) => {
    const { page, limit } = req.validated.query;

    const [payments, total] = await Promise.all([
      Payment.find({ userId: req.user.id })
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      Payment.countDocuments({ userId: req.user.id }),
    ]);

    res.json({ payments, total, page, pages: Math.ceil(total / limit) || 1 });
  })
);

app.use(notFoundHandler);
app.use(errorHandler("payment-service"));

module.exports = app;
