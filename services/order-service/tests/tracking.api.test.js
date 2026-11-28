const request = require("supertest");

const { connectTestDb, clearTestDb, closeTestDb } = require("./setup");

// Every outbound dependency is stubbed: restaurant-service (pricing), the
// notification service, and the two public map/weather APIs. The courier timer
// is stubbed too so no test leaves an interval running.
jest.mock("../lib/pricing", () => {
  const actual = jest.requireActual("../lib/pricing");
  return { ...actual, priceOrder: jest.fn() };
});
jest.mock("../lib/notifier", () => ({
  publishOrderEvent: jest.fn().mockResolvedValue(undefined),
  publishCourierLocation: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../lib/routing", () => ({ planRoute: jest.fn() }));
jest.mock("../lib/weather", () => ({ currentWeather: jest.fn() }));
jest.mock("../lib/courier", () => {
  const actual = jest.requireActual("../lib/courier");
  return { ...actual, startCourier: jest.fn() };
});

const { priceOrder } = require("../lib/pricing");
const { publishOrderEvent } = require("../lib/notifier");
const { planRoute } = require("../lib/routing");
const { currentWeather } = require("../lib/weather");
const { startCourier, completeDelivery } = require("../lib/courier");
const app = require("../app");
const Order = require("../models/Order");

const RESTAURANT_ID = "507f1f77bcf86cd799439011";
const CUSTOMER_ID = "507f1f77bcf86cd799439012";
const ADMIN_ID = "507f1f77bcf86cd799439014";

const asCustomer = { "x-user-id": CUSTOMER_ID, "x-user-role": "user" };
const asAdmin = { "x-user-id": ADMIN_ID, "x-user-role": "restaurant_admin" };

const RESTAURANT_POINT = { lat: 37.3372, lng: -121.8851 };
const DROPOFF = { label: "Student Union", lat: 37.3363, lng: -121.8813 };
const ROUTE = [
  [37.3372, -121.8851],
  [37.3368, -121.883],
  [37.3363, -121.8813],
];

function pricedWith(restaurant) {
  return {
    restaurant: { _id: RESTAURANT_ID, name: "Campus Bites", ...restaurant },
    items: [{ name: "Masala Dosa", price: 6.5, quantity: 1 }],
    totalPrice: 6.5,
  };
}

const locatedRestaurant = {
  location: { type: "Point", coordinates: [RESTAURANT_POINT.lng, RESTAURANT_POINT.lat] },
};

async function seedOrder(overrides = {}) {
  return Order.create({
    userId: CUSTOMER_ID,
    restaurantId: RESTAURANT_ID,
    restaurantName: "Campus Bites",
    items: [{ name: "Masala Dosa", price: 6.5, quantity: 1 }],
    totalPrice: 6.5,
    status: "preparing",
    statusHistory: [{ status: "preparing", at: new Date(), by: ADMIN_ID }],
    ...overrides,
  });
}

beforeAll(connectTestDb);
afterEach(async () => {
  await clearTestDb();
  jest.clearAllMocks();
});
afterAll(closeTestDb);

describe("POST /orders (restaurant snapshot and drop-off)", () => {
  const body = { restaurantId: RESTAURANT_ID, items: [{ name: "Masala Dosa", quantity: 1 }] };

  it("stores the restaurant's name on the order", async () => {
    priceOrder.mockResolvedValue(pricedWith({}));

    const res = await request(app).post("/orders").set(asCustomer).send(body);

    expect(res.status).toBe(201);
    expect(res.body.order.restaurantName).toBe("Campus Bites");
  });

  it("stores both ends of the trip when the restaurant has a position", async () => {
    priceOrder.mockResolvedValue(pricedWith(locatedRestaurant));

    const res = await request(app)
      .post("/orders")
      .set(asCustomer)
      .send({ ...body, dropoff: DROPOFF });

    expect(res.status).toBe(201);
    expect(res.body.order.restaurantLocation).toEqual(RESTAURANT_POINT);
    expect(res.body.order.dropoff).toEqual(DROPOFF);
  });

  it("accepts the order without tracking when the restaurant has no position", async () => {
    priceOrder.mockResolvedValue(pricedWith({}));

    const res = await request(app)
      .post("/orders")
      .set(asCustomer)
      .send({ ...body, dropoff: DROPOFF });

    expect(res.status).toBe(201);
    expect(res.body.order.restaurantLocation).toBeUndefined();
    expect(res.body.order.dropoff).toBeUndefined();
  });

  it("rejects a drop-off far outside the delivery range", async () => {
    priceOrder.mockResolvedValue(pricedWith(locatedRestaurant));

    const res = await request(app)
      .post("/orders")
      .set(asCustomer)
      .send({ ...body, dropoff: { lat: 40.7128, lng: -74.006 } });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("DROPOFF_OUT_OF_RANGE");
    expect(await Order.countDocuments()).toBe(0);
  });

  it("rejects coordinates that are not on Earth", async () => {
    priceOrder.mockResolvedValue(pricedWith(locatedRestaurant));

    const res = await request(app)
      .post("/orders")
      .set(asCustomer)
      .send({ ...body, dropoff: { lat: 123, lng: 0 } });

    expect(res.status).toBe(400);
  });
});

describe("PUT /orders/:id/status (dispatch)", () => {
  beforeEach(() => {
    planRoute.mockResolvedValue({ route: ROUTE, distanceM: 420, durationS: 120, source: "osrm" });
    currentWeather.mockResolvedValue({ code: 61, label: "Rain", delayFactor: 1.25 });
  });

  it("plans the delivery and starts the courier when an order is dispatched", async () => {
    const order = await seedOrder({ restaurantLocation: RESTAURANT_POINT, dropoff: DROPOFF });

    const res = await request(app)
      .put(`/orders/${order._id}/status`)
      .set(asAdmin)
      .send({ status: "on-the-way" });

    expect(res.status).toBe(200);
    expect(res.body.order.delivery.route).toEqual(ROUTE);
    expect(res.body.order.delivery.distanceM).toBe(420);
    expect(res.body.order.delivery.estimatedS).toBe(150); // 120s stretched by rain
    expect(res.body.order.delivery.weather.label).toBe("Rain");
    expect(startCourier).toHaveBeenCalledTimes(1);
  });

  it("dispatches an order that has no drop-off, just without a delivery plan", async () => {
    const order = await seedOrder();

    const res = await request(app)
      .put(`/orders/${order._id}/status`)
      .set(asAdmin)
      .send({ status: "on-the-way" });

    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe("on-the-way");
    expect(res.body.order.delivery).toBeUndefined();
    expect(planRoute).not.toHaveBeenCalled();
    expect(startCourier).not.toHaveBeenCalled();
  });

  it("still dispatches when delivery planning throws", async () => {
    planRoute.mockRejectedValue(new Error("map service exploded"));
    const order = await seedOrder({ restaurantLocation: RESTAURANT_POINT, dropoff: DROPOFF });

    const res = await request(app)
      .put(`/orders/${order._id}/status`)
      .set(asAdmin)
      .send({ status: "on-the-way" });

    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe("on-the-way");
    expect(startCourier).not.toHaveBeenCalled();
  });
});

describe("list endpoints", () => {
  it("leave the route polyline out of order history", async () => {
    await seedOrder({
      status: "on-the-way",
      delivery: { route: ROUTE, distanceM: 420, startedAt: new Date(), etaAt: new Date() },
    });

    const res = await request(app).get("/orders/history").set(asCustomer);

    expect(res.status).toBe(200);
    expect(res.body.orders[0].delivery.distanceM).toBe(420);
    expect(res.body.orders[0].delivery.route).toBeUndefined();
  });
});

describe("completeDelivery", () => {
  it("marks an in-transit order delivered on the courier's arrival", async () => {
    const order = await seedOrder({
      status: "on-the-way",
      delivery: { route: ROUTE, startedAt: new Date(), etaAt: new Date() },
    });

    expect(await completeDelivery(order._id)).toBe(true);

    const saved = await Order.findById(order._id);
    expect(saved.status).toBe("delivered");
    expect(saved.statusHistory.at(-1)).toMatchObject({ status: "delivered", by: "system" });
    expect(saved.delivery.arrivedAt).toBeInstanceOf(Date);
    expect(publishOrderEvent).toHaveBeenCalledWith(
      expect.objectContaining({ status: "delivered", userId: CUSTOMER_ID })
    );
  });

  it("does nothing if an admin already marked the order delivered", async () => {
    const order = await seedOrder({ status: "delivered" });

    expect(await completeDelivery(order._id)).toBe(false);
    expect(publishOrderEvent).not.toHaveBeenCalled();
  });
});
