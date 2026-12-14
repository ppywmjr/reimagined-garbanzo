import Stripe from 'stripe'

let client: Stripe | null = null

/**
 * Returns the shared Stripe client, constructed lazily from
 * STRIPE_SECRET_KEY. The API version argument is intentionally left empty
 * (per integration instructions — do not guess an API version).
 *
 * Throws if STRIPE_SECRET_KEY is not configured; callers that can degrade
 * gracefully should check `isStripeConfigured()` first.
 */
export function getStripeClient(): Stripe {
  if (!client) {
    const key = process.env.STRIPE_SECRET_KEY
    if (!key) {
      throw new Error('STRIPE_SECRET_KEY is not set')
    }
    client = new Stripe(key)
  }
  return client
}

export function isStripeConfigured(): boolean {
  return Boolean(process.env.STRIPE_SECRET_KEY)
}

/* v8 ignore next 3 -- test helper: reset the cached client between tests */
export function __resetStripeClient(): void {
  client = null
}