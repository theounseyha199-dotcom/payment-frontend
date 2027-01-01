import { loadStripe, Stripe } from "@stripe/stripe-js";

const stripeCache = new Map<string, Promise<Stripe | null>>();

/**
 * Lazily initialize Stripe.js with the publishable key (pk_test_... / pk_live_...).
 * Secret keys NEVER touch the browser.
 */
export function getStripePromise(publishableKey: string): Promise<Stripe | null> {
  const key = publishableKey.trim();
  if (!key) {
    return Promise.resolve(null);
  }
  const existing = stripeCache.get(key);
  if (existing) return existing;

  const promise = loadStripe(key);
  stripeCache.set(key, promise);
  return promise;
}
