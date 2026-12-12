import { getPrismaClient } from '../lib/prisma.js'

/**
 * Creates the checkout URL for subscribing to a plan.
 *
 * The front end (BFF route `POST /api/plans/[planId]/checkout`) calls
 * `POST /plans/:planId/subscribe` and redirects the browser to the returned
 * `checkoutUrl`.
 *
 * NOTE: this service has no Stripe integration yet — no Stripe account is
 * provisioned for this environment, so (like the front end's mock upstream)
 * it returns a placeholder checkout URL built from the CHECKOUT_BASE_URL
 * environment variable. When a Stripe account is provisioned, replace the
 * placeholder below with a real checkout-session creation (the plan already
 * carries `stripePriceId` for this purpose).
 */
export async function createCheckoutUrl(
  planId: string,
): Promise<{ checkoutUrl: string } | { notFound: true }> {
  const plan = await getPrismaClient().plan.findUnique({
    where: { id: planId },
    select: { id: true, isActive: true },
  })

  if (!plan || !plan.isActive) {
    return { notFound: true }
  }

  const base = (process.env.CHECKOUT_BASE_URL ?? 'https://checkout.example.com').replace(/\/+$/, '')
  return { checkoutUrl: `${base}/${plan.id}` }
}