const request = require("supertest");

const { connectTestDb, clearTestDb, closeTestDb } = require("./setup");

jest.mock("../lib/orderClient", () => ({
  fetchOrder: jest.fn(),
  markOrderPaid: jest.fn().mockResolvedValue({ message: "Order marked paid" }),
}));

// Stripe itself is stubbed: these tests cover what this service does with
// Stripe's answers, without making network calls or needing an API key.
const mockStripe = { paymentIntents: { create: jest.fn(), retrieve: jest.fn() } };
const mockStripeState = { enabled: true, live: false };
jest.mock("../lib/stripeClient", () => ({
  getStripe: () => (mockStripeState.enabled ? mockStripe : null),
  getPublishableKey: () => (mockStripeState.enabled ? "pk_test_123" : ""),
  stripeEnabled: () => mockStripeState.enabled,
  isLiveKey: () => mockStripeState.live,
}));

const { fetchOrder, markOrderPaid } = require("../lib/orderClient");
const app = require("../app");
const Payment = require("../models/payment");

const ORDER_ID = "507f1f77bcf86cd799439011";
const CUSTOMER_ID = "507f1f77bcf86cd799439012";
const OTHER_CUSTOMER_ID = "507f1f77bcf86cd799439013";
const INTENT_ID = "pi_test_abc123";

const asCustomer = { "x-user-id": CUSTOMER_ID, "x-user-role": "user" };
const asOtherCustomer = { "x-user-id": OTHER_CUSTOMER_ID, "x-user-role": "user" };

function pendingOrder(overrides = {}) {
  return { _id: ORDER_ID, userId: CUSTOMER_ID, totalPrice: 13.1, status: "pending", ...overrides };
}

function succeededIntent(overrides = {}) {
  return {
    id: INTENT_ID,
    status: "succeeded",
    amount: 1310,
    currency: "usd",
    metadata: { orderId: ORDER_ID, userId: CUSTOMER_ID },
    ...overrides,
  };
}

beforeAll(connectTestDb);
beforeEach(() => {
  mockStripeState.enabled = true;
  mockStripeState.live = false;
  fetchOrder.mockResolvedValue(pendingOrder());
  markOrderPaid.mockResolvedValue({ message: "Order marked paid" });
});
afterEach(async () => {
  await clearTestDb();
  jest.clearAllMocks();
});
afterAll(closeTestDb);

describe("GET /payments/config", () => {
  it("advertises Stripe and the publishable key when configured", async () => {
    const res = await request(app).get("/payments/config").set(asCustomer);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ provider: "stripe", publishableKey: "pk_test_123", testMode: true });
  });

  it("falls back to the simulated processor without keys", async () => {
    mockStripeState.enabled = false;

    const res = await request(app).get("/payments/config").set(asCustomer);

    expect(res.body).toEqual({ provider: "simulated" });
  });

  it("never exposes a secret key", async () => {
    const res = await request(app).get("/payments/config").set(asCustomer);

    expect(JSON.stringify(res.body)).not.toMatch(/sk_/);
  });
});

describe("POST /payments/intent", () => {
  beforeEach(() => {
    mockStripe.paymentIntents.create.mockResolvedValue({ id: INTENT_ID, client_secret: "secret_xyz" });
  });

  it("creates an intent priced from the stored order, in integer cents", async () => {
    const res = await request(app)
      .post("/payments/intent")
      .set(asCustomer)
      .send({ orderId: ORDER_ID, amount: 0.01 }); // a forged amount must be ignored

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ clientSecret: "secret_xyz", paymentIntentId: INTENT_ID, amount: 13.1 });

    const [params, options] = mockStripe.paymentIntents.create.mock.calls[0];
    expect(params.amount).toBe(1310);
    expect(params.currency).toBe("usd");
    expect(params.metadata).toEqual({ orderId: ORDER_ID, userId: CUSTOMER_ID });
    expect(options.idempotencyKey).toBe(`intent_${ORDER_ID}_1310`);
  });

  it("refuses to create an intent for someone else's order", async () => {
    const res = await request(app)
      .post("/payments/intent")
      .set(asOtherCustomer)
      .send({ orderId: ORDER_ID });

    expect(res.status).toBe(403);
    expect(mockStripe.paymentIntents.create).not.toHaveBeenCalled();
  });

  it("refuses an order that is no longer payable", async () => {
    fetchOrder.mockResolvedValue(pendingOrder({ status: "paid" }));

    const res = await request(app).post("/payments/intent").set(asCustomer).send({ orderId: ORDER_ID });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("ORDER_NOT_PAYABLE");
  });

  it("refuses totals below Stripe's card minimum", async () => {
    fetchOrder.mockResolvedValue(pendingOrder({ totalPrice: 0.25 }));

    const res = await request(app).post("/payments/intent").set(asCustomer).send({ orderId: ORDER_ID });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("AMOUNT_TOO_SMALL");
  });

  it("refuses to run with a live key", async () => {
    mockStripeState.live = true;

    const res = await request(app).post("/payments/intent").set(asCustomer).send({ orderId: ORDER_ID });

    expect(res.status).toBe(503);
    expect(mockStripe.paymentIntents.create).not.toHaveBeenCalled();
  });

  it("returns 502 when Stripe rejects the request", async () => {
    mockStripe.paymentIntents.create.mockRejectedValue(new Error("card network down"));

    const res = await request(app).post("/payments/intent").set(asCustomer).send({ orderId: ORDER_ID });

    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe("STRIPE_ERROR");
  });

  it("is unavailable when Stripe is not configured", async () => {
    mockStripeState.enabled = false;

    const res = await request(app).post("/payments/intent").set(asCustomer).send({ orderId: ORDER_ID });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("STRIPE_NOT_CONFIGURED");
  });
});

describe("POST /payments/confirm", () => {
  const body = { orderId: ORDER_ID, paymentIntentId: INTENT_ID };

  beforeEach(() => mockStripe.paymentIntents.retrieve.mockResolvedValue(succeededIntent()));

  it("records the payment and marks the order paid", async () => {
    const res = await request(app).post("/payments/confirm").set(asCustomer).send(body);

    expect(res.status).toBe(201);
    expect(res.body.payment).toMatchObject({
      orderId: ORDER_ID,
      amount: 13.1,
      provider: "stripe",
      transactionId: INTENT_ID,
      status: "succeeded",
    });
    expect(markOrderPaid).toHaveBeenCalledWith(ORDER_ID, CUSTOMER_ID);
  });

  it("verifies the intent with Stripe rather than trusting the browser", async () => {
    await request(app).post("/payments/confirm").set(asCustomer).send(body);

    expect(mockStripe.paymentIntents.retrieve).toHaveBeenCalledWith(INTENT_ID);
  });

  it("rejects an intent that has not actually succeeded", async () => {
    mockStripe.paymentIntents.retrieve.mockResolvedValue(succeededIntent({ status: "requires_payment_method" }));

    const res = await request(app).post("/payments/confirm").set(asCustomer).send(body);

    expect(res.status).toBe(402);
    expect(await Payment.countDocuments()).toBe(0);
    expect(markOrderPaid).not.toHaveBeenCalled();
  });

  it("rejects an intent created for a different order", async () => {
    mockStripe.paymentIntents.retrieve.mockResolvedValue(
      succeededIntent({ metadata: { orderId: "507f1f77bcf86cd799439099", userId: CUSTOMER_ID } })
    );

    const res = await request(app).post("/payments/confirm").set(asCustomer).send(body);

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("INTENT_MISMATCH");
    expect(markOrderPaid).not.toHaveBeenCalled();
  });

  it("rejects an intent that belongs to another user", async () => {
    mockStripe.paymentIntents.retrieve.mockResolvedValue(
      succeededIntent({ metadata: { orderId: ORDER_ID, userId: OTHER_CUSTOMER_ID } })
    );

    const res = await request(app).post("/payments/confirm").set(asCustomer).send(body);

    expect(res.status).toBe(403);
  });

  it("rejects a cheaper intent presented for a more expensive order", async () => {
    mockStripe.paymentIntents.retrieve.mockResolvedValue(succeededIntent({ amount: 50 }));

    const res = await request(app).post("/payments/confirm").set(asCustomer).send(body);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("AMOUNT_MISMATCH");
    expect(await Payment.countDocuments()).toBe(0);
  });

  it("is idempotent: confirming twice records one payment", async () => {
    const first = await request(app).post("/payments/confirm").set(asCustomer).send(body);
    const second = await request(app).post("/payments/confirm").set(asCustomer).send(body);

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.idempotentReplay).toBe(true);
    expect(await Payment.countDocuments()).toBe(1);
  });

  it("re-marks the order on a retry, healing a half-finished first attempt", async () => {
    markOrderPaid.mockRejectedValueOnce(Object.assign(new Error("order service down"), { status: 502 }));

    const first = await request(app).post("/payments/confirm").set(asCustomer).send(body);
    const second = await request(app).post("/payments/confirm").set(asCustomer).send(body);

    expect(first.status).toBeGreaterThanOrEqual(500);
    expect(second.status).toBe(200);
    expect(markOrderPaid).toHaveBeenCalledTimes(2);
    expect(await Payment.countDocuments()).toBe(1);
  });

  it("rejects a malformed intent id before calling Stripe", async () => {
    const res = await request(app)
      .post("/payments/confirm")
      .set(asCustomer)
      .send({ orderId: ORDER_ID, paymentIntentId: "not-an-intent" });

    expect(res.status).toBe(400);
    expect(mockStripe.paymentIntents.retrieve).not.toHaveBeenCalled();
  });

  it("returns 502 when Stripe cannot be reached for verification", async () => {
    mockStripe.paymentIntents.retrieve.mockRejectedValue(new Error("timeout"));

    const res = await request(app).post("/payments/confirm").set(asCustomer).send(body);

    expect(res.status).toBe(502);
    expect(await Payment.countDocuments()).toBe(0);
  });
});

describe("POST /payments/charge with Stripe enabled", () => {
  it("closes the simulated processor so it cannot bypass real payment", async () => {
    const res = await request(app)
      .post("/payments/charge")
      .set(asCustomer)
      .set("idempotency-key", "key-bypass-001")
      .send({ orderId: ORDER_ID, method: "card" });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("USE_STRIPE");
    expect(await Payment.countDocuments()).toBe(0);
  });
});
