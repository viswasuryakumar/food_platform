import { useCallback, useEffect, useState } from "react";
import api from "../api/axiosInstance";
import { adminActionsFor, STATUS_LABELS } from "../lib/orderStatus";
import OrderIdButton from "../components/OrderIdButton";

function formatTime(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

function dayLabel(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown date";
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return "Today";
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return date.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }),
  });
}

/** Orders arrive newest first; keep that order and split them into day groups. */
function groupByDay(orders) {
  const groups = [];
  for (const order of orders) {
    const day = dayLabel(order.createdAt);
    const last = groups[groups.length - 1];
    if (last && last.day === day) last.orders.push(order);
    else groups.push({ day, orders: [order] });
  }
  return groups;
}

const TABS = [
  { id: "orders", label: "Orders" },
  { id: "restaurants", label: "Restaurants" },
  { id: "create", label: "Add restaurant" },
];

export default function AdminDashboard() {
  const [orders, setOrders] = useState([]);
  const [restaurants, setRestaurants] = useState([]);
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [cuisine, setCuisine] = useState("");
  const [menu, setMenu] = useState([]);
  const [itemName, setItemName] = useState("");
  const [itemPrice, setItemPrice] = useState("");
  const [error, setError] = useState("");
  // Orders first: advancing them is the day-to-day job. Restaurants and the
  // create form are occasional tasks, so they sit behind their own tabs
  // instead of pushing the order board down the page.
  const [tab, setTab] = useState("orders");
  const [onlyActionable, setOnlyActionable] = useState(false);
  const [legacyNames, setLegacyNames] = useState({});

  const fetchOrders = useCallback(async () => {
    try {
      const res = await api.get("/api/orders");
      setOrders(res.data?.orders || []);
    } catch (err) {
      console.error("Fetch orders error:", err);
      setError(err.apiMessage || "Could not load orders.");
    }
  }, []);

  /** Only the restaurants this admin owns — not every restaurant on the platform. */
  const fetchRestaurants = useCallback(async () => {
    try {
      const res = await api.get("/api/restaurants/mine/list");
      setRestaurants(res.data?.restaurants || []);
    } catch (err) {
      console.error("Fetch restaurants error:", err);
      setError(err.apiMessage || "Could not load your restaurants.");
    }
  }, []);

  useEffect(() => {
    // Data fetching on mount. The lint rule guards against synchronous
    // setState cascades; these are async and settle after their await.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchOrders();
    fetchRestaurants();
  }, [fetchOrders, fetchRestaurants]);

  async function updateStatus(orderId, status) {
    setError("");
    try {
      await api.put(`/api/orders/${orderId}/status`, { status });
      fetchOrders();
    } catch (err) {
      console.error("Update status error:", err);
      setError(err.apiMessage || "Could not update that order.");
    }
  }

  function addMenuItem() {
    if (!itemName || !itemPrice) return;

    setMenu([...menu, { name: itemName, price: Number(itemPrice) }]);
    setItemName("");
    setItemPrice("");
  }

  async function createRestaurant() {
    setError("");
    try {
      await api.post("/api/restaurants", { name, address, cuisine, menu });

      setName("");
      setAddress("");
      setCuisine("");
      setMenu([]);
      fetchRestaurants();
      setTab("restaurants");
    } catch (err) {
      console.error("Create restaurant error:", err);
      setError(err.apiMessage || "Failed to create restaurant.");
    }
  }

  async function updateRestaurant(id) {
    const newName = window.prompt("Enter new name");
    if (!newName) return;

    setError("");
    try {
      await api.put(`/api/restaurants/${id}`, { name: newName });
      fetchRestaurants();
    } catch (err) {
      console.error("Update restaurant error:", err);
      setError(err.apiMessage || "Could not update that restaurant.");
    }
  }

  async function deleteRestaurant(id) {
    if (!window.confirm("Delete this restaurant and its menu?")) return;

    setError("");
    try {
      await api.delete(`/api/restaurants/${id}`);
      fetchRestaurants();
    } catch (err) {
      console.error("Delete restaurant error:", err);
      setError(err.apiMessage || "Could not delete that restaurant.");
    }
  }

  /**
   * Orders placed before restaurant names were stored only carry an id. Look
   * those names up once, and only when such orders are on screen.
   */
  const needsLegacyNames = orders.some((order) => !order.restaurantName);
  useEffect(() => {
    if (!needsLegacyNames) return undefined;
    let cancelled = false;
    api
      .get("/api/restaurants")
      .then((res) => {
        if (cancelled) return;
        const names = {};
        for (const restaurant of Array.isArray(res.data) ? res.data : []) names[restaurant._id] = restaurant.name;
        setLegacyNames(names);
      })
      .catch(() => {
        // Non-essential: rows fall back to a generic label.
      });
    return () => {
      cancelled = true;
    };
  }, [needsLegacyNames]);

  const needsAction = (order) => adminActionsFor(order.status).length > 0;
  const actionableCount = orders.filter(needsAction).length;
  const visibleOrders = onlyActionable ? orders.filter(needsAction) : orders;
  const tabCounts = { orders: actionableCount, restaurants: restaurants.length };

  return (
    <section className="view-shell space-y-6">
      <header className="surface p-6 md:p-7">
        <p className="text-xs uppercase tracking-[0.2em] text-[#8a7c6d]">Admin</p>
        <h1 className="title-display mt-2">Control Center</h1>
        <p className="muted mt-2 text-sm">
          Manage restaurants and keep order statuses updated for customers.
        </p>
      </header>

      {error && (
        <p className="rounded-xl border border-[#e8c9bc] bg-[#f9e7df] px-4 py-3 text-sm text-[#8a4330]">
          {error}
        </p>
      )}

      <div role="tablist" aria-label="Admin sections" className="flex flex-wrap gap-2">
        {TABS.map((t) => {
          const selected = tab === t.id;
          const count = tabCounts[t.id];
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={`admin-tab-${t.id}`}
              aria-selected={selected}
              aria-controls={`admin-panel-${t.id}`}
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-semibold transition ${
                selected
                  ? "border-[#2e2721] bg-[#2e2721] text-white"
                  : "border-[#eadfce] bg-white/70 text-[#4a4036] hover:bg-[#f6eee4]"
              }`}
            >
              {t.label}
              {count > 0 && (
                <span
                  className={`rounded-full px-2 py-0.5 text-xs ${
                    selected ? "bg-white/20 text-white" : "bg-[#efe4d6] text-[#5f5143]"
                  }`}
                  title={t.id === "orders" ? "Orders waiting for you" : undefined}
                >
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {tab === "create" && (
        <section
          role="tabpanel"
          id="admin-panel-create"
          aria-labelledby="admin-tab-create"
          className="surface max-w-2xl p-6"
        >
          <h2 className="text-xl font-semibold">Create Restaurant</h2>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <input
              placeholder="Restaurant name"
              className="input-field sm:col-span-2"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <input
              placeholder="Address"
              className="input-field sm:col-span-2"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
            />
            <input
              placeholder="Cuisine"
              className="input-field sm:col-span-2"
              value={cuisine}
              onChange={(e) => setCuisine(e.target.value)}
            />
          </div>

          <div className="mt-5">
            <h3 className="text-sm font-semibold uppercase tracking-wide text-[#6f6356]">Menu Items</h3>
            <div className="mt-2 flex flex-wrap gap-2">
              <input
                placeholder="Item name"
                className="input-field min-w-[160px] flex-1"
                value={itemName}
                onChange={(e) => setItemName(e.target.value)}
              />
              <input
                placeholder="Price"
                type="number"
                className="input-field w-28"
                value={itemPrice}
                onChange={(e) => setItemPrice(e.target.value)}
              />
              <button onClick={addMenuItem} className="btn-soft">
                Add
              </button>
            </div>

            <div className="mt-3 space-y-2">
              {menu.map((m, i) => (
                <div key={i} className="surface-soft flex items-center gap-2 p-2.5">
                  <input
                    value={m.name}
                    onChange={(e) => {
                      const updated = [...menu];
                      updated[i].name = e.target.value;
                      setMenu(updated);
                    }}
                    className="input-field"
                  />
                  <input
                    value={m.price}
                    type="number"
                    onChange={(e) => {
                      const updated = [...menu];
                      updated[i].price = Number(e.target.value);
                      setMenu(updated);
                    }}
                    className="input-field w-28"
                  />
                  <button
                    onClick={() => setMenu(menu.filter((_, index) => index !== i))}
                    className="btn-danger"
                  >
                    Delete
                  </button>
                </div>
              ))}
            </div>
          </div>

          <button onClick={createRestaurant} className="btn-primary mt-5 w-full">
            Create Restaurant
          </button>
        </section>
      )}

      {tab === "restaurants" && (
        <section
          role="tabpanel"
          id="admin-panel-restaurants"
          aria-labelledby="admin-tab-restaurants"
          className="surface p-6"
        >
            <h2 className="text-xl font-semibold">Restaurants</h2>
            <div className="mt-4 grid gap-3 md:grid-cols-2">
              {restaurants.map((rest) => (
                <article key={rest._id} className="surface-soft p-3">
                  <p className="font-semibold text-[#2f2922]">{rest.name}</p>
                  <p className="muted text-sm">{rest.address}</p>
                  <div className="mt-3 flex gap-2">
                    <button onClick={() => updateRestaurant(rest._id)} className="btn-soft">
                      Edit
                    </button>
                    <button onClick={() => deleteRestaurant(rest._id)} className="btn-danger">
                      Delete
                    </button>
                  </div>
                </article>
              ))}
              {restaurants.length === 0 && <p className="muted text-sm">No restaurants yet.</p>}
            </div>
        </section>
      )}

      {tab === "orders" && (
        <section
          role="tabpanel"
          id="admin-panel-orders"
          aria-labelledby="admin-tab-orders"
          className="surface p-6"
        >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-xl font-semibold">Orders</h2>
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex cursor-pointer items-center gap-2 text-sm text-[#4a4036]">
                  <input
                    type="checkbox"
                    checked={onlyActionable}
                    onChange={(e) => setOnlyActionable(e.target.checked)}
                    className="h-4 w-4 accent-[#b4583c]"
                  />
                  Needs action only ({actionableCount})
                </label>
                <button type="button" onClick={fetchOrders} className="btn-soft px-3 py-1.5">
                  Refresh
                </button>
              </div>
            </div>
            {/* One order per row, newest first, grouped by day: the time is the
                first thing on each row so orders can be scanned in sequence. */}
            <div className="mt-4 space-y-5">
              {groupByDay(visibleOrders).map(({ day, orders: dayOrders }) => (
                <div key={day}>
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#8a7c6d]">
                    {day} <span className="font-normal normal-case">· {dayOrders.length} order{dayOrders.length === 1 ? "" : "s"}</span>
                  </h3>
                  <ul className="divide-y divide-[#eadfce] overflow-hidden rounded-xl border border-[#eadfce] bg-[#fffcf7]">
                    {dayOrders.map((order) => {
                      // Only transitions the server will accept from this state are
                      // offered, so the dashboard cannot present a button that 409s.
                      const actions = adminActionsFor(order.status);
                      const items = order.items.map((item) => `${item.name} × ${item.quantity}`).join(", ");

                      return (
                        <li
                          key={order._id}
                          className="grid grid-cols-[4.5rem_1fr] items-center gap-x-4 gap-y-2 px-4 py-3 md:grid-cols-[4.5rem_minmax(0,1fr)_5rem_8.5rem_10rem]"
                        >
                          <time
                            dateTime={order.createdAt}
                            className="text-sm font-semibold tabular-nums text-[#2e2721]"
                          >
                            {formatTime(order.createdAt)}
                          </time>

                          <div className="min-w-0">
                            <p className="truncate font-semibold text-[#2f2922]">
                              {order.restaurantName || legacyNames[order.restaurantId] || "Restaurant"}
                            </p>
                            <p className="muted truncate text-sm" title={items}>
                              {items}
                            </p>
                            <OrderIdButton id={order._id} className="mt-1 md:hidden" />
                          </div>

                          <p className="col-start-2 text-sm font-semibold tabular-nums text-[#2e2721] md:col-start-auto md:text-right">
                            ${Number(order.totalPrice).toFixed(2)}
                          </p>

                          <div className="col-start-2 md:col-start-auto">
                            <span className="status-pill">{STATUS_LABELS[order.status] || order.status}</span>
                          </div>

                          <div className="col-start-2 flex flex-wrap items-center gap-2 md:col-start-auto md:justify-end">
                            {actions.length > 0 ? (
                              actions.map((next) => (
                                <button
                                  key={next}
                                  onClick={() => updateStatus(order._id, next)}
                                  className={`${next === "delivered" ? "btn-primary" : "btn-soft"} px-3 py-1.5`}
                                >
                                  Mark {STATUS_LABELS[next]}
                                </button>
                              ))
                            ) : (
                              <span className="muted text-xs">
                                {order.status === "pending" ? "Awaiting payment" : "Done"}
                              </span>
                            )}
                            <OrderIdButton id={order._id} className="hidden md:inline-flex" />
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
              {visibleOrders.length === 0 && (
                <p className="muted text-sm">
                  {orders.length === 0 ? "No orders yet." : "Nothing needs your attention right now."}
                </p>
              )}
            </div>
        </section>
      )}
    </section>
  );
}
