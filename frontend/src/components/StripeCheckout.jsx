import { useMemo, useState } from "react";
import { loadStripe } from "@stripe/stripe-js";
import { Elements, PaymentElement, useElements, useStripe } from "@stripe/react-stripe-js";

/** Stripe.js must be loaded once per publishable key, not once per render. */
const stripePromises = new Map();
function stripeFor(publishableKey) {
  if (!stripePromises.has(publishableKey)) {
    stripePromises.set(publishableKey, loadStripe(publishableKey));
  }
  return stripePromises.get(publishableKey);
}

const APPEARANCE = {
  theme: "stripe",
  variables: {
    colorPrimary: "#b4583c",
    colorText: "#2e2721",
    colorDanger: "#8a4330",
    borderRadius: "12px",
    fontFamily: "inherit",
  },
};

function CheckoutForm({ amountLabel, onPaid, onError }) {
  const stripe = useStripe();
  const elements = useElements();
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event) {
    event.preventDefault();
    if (!stripe || !elements || submitting) return;

    setSubmitting(true);
    onError("");

    // Card details go straight from the browser to Stripe. They never touch
    // this app's servers, which keeps the project out of PCI scope.
    const { error, paymentIntent } = await stripe.confirmPayment({
      elements,
      redirect: "if_required",
    });

    // Pressing Pay again after a charge that already went through: Stripe
    // reports an error but includes the succeeded intent. Treat it as paid so
    // the server confirmation can be retried without charging twice.
    const settled = paymentIntent || (error?.payment_intent?.status === "succeeded" ? error.payment_intent : null);

    if (error && !settled) {
      onError(error.message || "Your payment could not be completed.");
      setSubmitting(false);
      return;
    }

    try {
      await onPaid(settled);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit}>
      <PaymentElement options={{ layout: "tabs" }} />
      <button type="submit" className="btn-primary mt-4 w-full" disabled={!stripe || submitting}>
        {submitting ? "Processing..." : `Pay ${amountLabel}`}
      </button>
    </form>
  );
}

/**
 * Stripe's hosted card form for one PaymentIntent.
 *
 * `onPaid` is called with the intent after Stripe reports success; the caller
 * must still have the server verify it before treating the order as paid.
 */
export default function StripeCheckout({ publishableKey, clientSecret, amountLabel, onPaid, onError }) {
  const stripePromise = useMemo(() => stripeFor(publishableKey), [publishableKey]);
  const options = useMemo(() => ({ clientSecret, appearance: APPEARANCE }), [clientSecret]);

  return (
    <Elements stripe={stripePromise} options={options}>
      <CheckoutForm amountLabel={amountLabel} onPaid={onPaid} onError={onError} />
    </Elements>
  );
}
