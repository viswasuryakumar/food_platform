import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import api from "../api/axiosInstance";

// Stripe.js is only needed when the server has Stripe configured.
const StripeCheckout = lazy(() => import("../components/StripeCheckout"));

export default function PaymentPage() {
  const { orderId } = useParams();
  const navigate = useNavigate();

  const [order, setOrder] = useState(null);
  /** `{provider: "simulated"}` or `{provider: "stripe", publishableKey, testMode}`. */
  const [config, setConfig] = useState(null);
  const [clientSecret, setClientSecret] = useState("");
  const [method, setMethod] = useState("card");
  const [loading, setLoading] = useState(true);
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;

    async function load() {
      setLoading(true);
      setError("");
      try {
        const [orderRes, configRes] = await Promise.all([
          api.get(`/api/orders/${orderId}`),
          // If the config call fails, fall back to the simulated flow; the
          // server rejects it anyway when Stripe is actually required.
          api.get("/api/payments/config").catch(() => ({ data: { provider: "simulated" } })),
        ]);
        if (cancelled) return;

        setOrder(orderRes.data);
        setConfig(configRes.data);

        if (configRes.data.provider === "stripe" && orderRes.data.status === "pending") {
          // The server prices the intent from the stored order. Its Stripe
          // idempotency key is derived from the order, so reloading this page
          // returns the same intent rather than opening a second one.
          const intentRes = await api.post("/api/payments/intent", { orderId });
          if (cancelled) return;

          if (intentRes.data.status === "succeeded") {
            // The card was charged on an earlier visit but the order was never
            // marked paid (e.g. the tab closed mid-checkout). Finish the job.
            await api.post("/api/payments/confirm", {
              orderId,
              paymentIntentId: intentRes.data.paymentIntentId,
            });
            if (!cancelled) navigate(`/track/${orderId}`);
            return;
          }
          setClientSecret(intentRes.data.clientSecret);
        }
      } catch (err) {
        console.error("Failed to load checkout:", err);
        if (!cancelled) setError(err.apiMessage || "Unable to load this order.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [orderId, navigate]);

  /**
   * Generated once per mounted checkout, so a double-click or a retry after a
   * network blip reuses the same key and the server returns the original
   * payment instead of charging twice.
   */
  const idempotencyKey = useMemo(() => `pay_${orderId}_${crypto.randomUUID()}`, [orderId]);

  /** Simulated processor, used when the server has no Stripe keys. */
  async function handleSimulatedPayment() {
    if (!order || paying) return;

    setPaying(true);
    setError("");
    try {
      // No `amount` is sent: the server charges the order's stored total.
      await api.post(
        "/api/payments/charge",
        { orderId, method },
        { headers: { "Idempotency-Key": idempotencyKey } }
      );

      navigate(`/track/${orderId}`);
    } catch (err) {
      console.error("Payment failed:", err);
      setError(err.apiMessage || "Payment failed. Please try again.");
    } finally {
      setPaying(false);
    }
  }

  /**
   * Stripe says the card was charged. The server now verifies that with Stripe
   * directly before marking the order paid — the browser's word is not enough.
   */
  async function handleStripePaid(paymentIntent) {
    try {
      await api.post("/api/payments/confirm", { orderId, paymentIntentId: paymentIntent.id });
      navigate(`/track/${orderId}`);
    } catch (err) {
      console.error("Payment confirmation failed:", err);
      setError(
        (err.apiMessage || "We could not confirm your payment.") +
          " Your card was charged; press Pay again to retry the confirmation — you will not be charged twice."
      );
    }
  }

  const totalLabel = order ? `$${Number(order.totalPrice).toFixed(2)}` : "";
  const stripeMode = config?.provider === "stripe";
  const alreadyPaid = order && order.status !== "pending";

  return (
    <section className="view-shell space-y-6">
      <header className="surface p-6 md:p-7">
        <p className="text-xs uppercase tracking-[0.2em] text-[#8a7c6d]">Checkout</p>
        <h1 className="title-display mt-2">Payment</h1>
        <p className="muted mt-2 text-sm">Review your order and complete payment securely.</p>
      </header>

      {error && (
        <p role="alert" className="rounded-xl border border-[#e8c9bc] bg-[#f9e7df] px-4 py-3 text-sm text-[#8a4330]">
          {error}
        </p>
      )}

      {loading ? (
        <div className="surface h-64 animate-pulse" />
      ) : !order ? (
        <div className="surface p-6">
          <p className="muted">Order not found.</p>
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[1.2fr_0.8fr]">
          <div className="surface p-5 md:p-6">
            <h2 className="text-xl font-semibold">Order Summary</h2>
            {order.restaurantName && <p className="muted mt-1 text-sm">{order.restaurantName}</p>}
            <div className="mt-4 space-y-3">
              {order.items.map((item, i) => (
                <div key={i} className="surface-soft flex items-center justify-between p-3">
                  <p className="text-sm font-medium text-[#352f28]">
                    {item.name} x {item.quantity}
                  </p>
                  <p className="text-sm font-semibold">
                    ${(Number(item.price) * Number(item.quantity)).toFixed(2)}
                  </p>
                </div>
              ))}
            </div>
            {order.dropoff?.label && (
              <p className="muted mt-4 text-sm">
                Delivering to <span className="font-medium text-[#352f28]">{order.dropoff.label}</span>
              </p>
            )}
          </div>

          <aside className="surface h-fit p-5 md:p-6">
            <h2 className="text-xl font-semibold">Pay</h2>

            <p className="mt-4 flex items-center justify-between border-b border-[#eadfce] pb-4 text-sm">
              <span className="muted">Total</span>
              <span className="text-lg font-semibold text-[#2e2721]">{totalLabel}</span>
            </p>

            {alreadyPaid ? (
              <div className="mt-4">
                <p className="muted text-sm">This order has already been paid.</p>
                <button onClick={() => navigate(`/track/${orderId}`)} className="btn-primary mt-4 w-full">
                  Track order
                </button>
              </div>
            ) : stripeMode ? (
              <div className="mt-4">
                {config.testMode && (
                  <p className="mb-4 rounded-xl border border-[#e4d6c6] bg-[#f8efe5] px-3 py-2 text-xs text-[#5f5143]">
                    Stripe test mode: no real money moves. Use card{" "}
                    <span className="font-mono font-semibold">4242 4242 4242 4242</span>, any future
                    expiry, any CVC.
                  </p>
                )}
                {clientSecret ? (
                  <Suspense fallback={<div className="h-40 animate-pulse rounded-xl bg-[#f3e9dc]" />}>
                    <StripeCheckout
                      publishableKey={config.publishableKey}
                      clientSecret={clientSecret}
                      amountLabel={totalLabel}
                      onPaid={handleStripePaid}
                      onError={setError}
                    />
                  </Suspense>
                ) : (
                  <p className="muted text-sm">The card form could not be loaded. Refresh to try again.</p>
                )}
              </div>
            ) : (
              <div className="mt-4">
                <label htmlFor="method" className="mb-1.5 block text-sm font-medium text-[#554a3f]">
                  Method
                </label>
                <select
                  id="method"
                  className="input-field"
                  value={method}
                  onChange={(e) => setMethod(e.target.value)}
                >
                  <option value="card">Credit / Debit Card</option>
                  <option value="upi">UPI</option>
                  <option value="wallet">Wallet</option>
                </select>
                <p className="muted mt-2 text-xs">Simulated payment: no card is charged.</p>
                <button onClick={handleSimulatedPayment} className="btn-primary mt-4 w-full" disabled={paying}>
                  {paying ? "Processing..." : "Confirm Payment"}
                </button>
              </div>
            )}
          </aside>
        </div>
      )}
    </section>
  );
}
