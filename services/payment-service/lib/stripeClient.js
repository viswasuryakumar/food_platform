const Stripe = require("stripe");

let client = null;
let clientKey = null;

/**
 * Returns a Stripe client when a secret key is configured, otherwise null.
 *
 * Stripe is opt-in: without STRIPE_SECRET_KEY the service keeps its built-in
 * simulated processor, so the project still runs end to end for anyone who
 * clones it without a Stripe account.
 */
function getStripe() {
  const key = (process.env.STRIPE_SECRET_KEY || "").trim();
  if (!key) return null;

  if (!client || clientKey !== key) {
    client = new Stripe(key);
    clientKey = key;
  }
  return client;
}

/** Publishable keys are safe to hand to the browser; secret keys never are. */
function getPublishableKey() {
  return (process.env.STRIPE_PUBLISHABLE_KEY || "").trim();
}

/** True only when both halves of the key pair are present. */
function stripeEnabled() {
  return Boolean(getStripe() && getPublishableKey());
}

/** A live secret key would move real money; this project is test-mode only. */
function isLiveKey() {
  return /^(sk|rk)_live_/.test((process.env.STRIPE_SECRET_KEY || "").trim());
}

module.exports = { getStripe, getPublishableKey, stripeEnabled, isLiveKey };
