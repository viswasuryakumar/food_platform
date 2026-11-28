const request = require("supertest");
const { createApp } = require("../app");
const { ConnectionRegistry } = require("../lib/registry");

const INTERNAL_TOKEN = "test-internal-token";

let app;
let deliver;
let deliverCourier;

beforeAll(() => {
  process.env.INTERNAL_SERVICE_TOKEN = INTERNAL_TOKEN;
});

beforeEach(() => {
  deliver = jest.fn().mockReturnValue(0);
  deliverCourier = jest.fn().mockReturnValue(1);
  app = createApp({ registry: new ConnectionRegistry(), deliver, deliverCourier });
});

describe("POST /notify/courier", () => {
  const validBody = {
    orderId: "order-1",
    userId: "user-1",
    lat: 37.3352,
    lng: -121.8811,
    progress: 0.4,
    etaAt: "2026-01-01T10:05:00.000Z",
  };

  it("dispatches a courier position when the internal token matches", async () => {
    const res = await request(app)
      .post("/notify/courier")
      .set("x-internal-token", INTERNAL_TOKEN)
      .send(validBody);

    expect(res.status).toBe(200);
    expect(res.body.delivered).toBe(1);
    expect(deliverCourier).toHaveBeenCalledWith(expect.objectContaining(validBody));
    // A position update is not an order event.
    expect(deliver).not.toHaveBeenCalled();
  });

  it("refuses a request without the internal token", async () => {
    const res = await request(app).post("/notify/courier").send(validBody);

    expect(res.status).toBe(403);
    expect(deliverCourier).not.toHaveBeenCalled();
  });

  it("rejects coordinates that are not on Earth", async () => {
    const res = await request(app)
      .post("/notify/courier")
      .set("x-internal-token", INTERNAL_TOKEN)
      .send({ ...validBody, lat: 500 });

    expect(res.status).toBe(400);
    expect(deliverCourier).not.toHaveBeenCalled();
  });

  it("rejects progress outside 0..1", async () => {
    const res = await request(app)
      .post("/notify/courier")
      .set("x-internal-token", INTERNAL_TOKEN)
      .send({ ...validBody, progress: 1.5 });

    expect(res.status).toBe(400);
  });

  it("succeeds with zero deliveries when no courier handler is wired", async () => {
    const bare = createApp({ registry: new ConnectionRegistry(), deliver });

    const res = await request(bare)
      .post("/notify/courier")
      .set("x-internal-token", INTERNAL_TOKEN)
      .send(validBody);

    expect(res.status).toBe(200);
    expect(res.body.delivered).toBe(0);
  });
});
