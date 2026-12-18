import { getPrismaClient } from '../lib/prisma.js'
import { getStripeClient, isStripeConfigured } from '../lib/stripe.js'

/** The frontend domain (Vercel app) — hosts /checkout/success and /checkout/cancel. */
function frontendDomain(): string {
  return (process.env.DOMAIN ?? 'http://localhost:3000').replace(/\/+$/, '')
}

export type CheckoutResult =
  | { checkoutUrl: string }
  | { notFound: true }
  | { notPurchasable: true }
  | { stripeUnavailable: true }

/**
 * Emails created for placeholder users (fulfillment's ensureUser) are not
 * real addresses — never prefill them into Stripe Checkout.
 */
function prefillableEmail(email: string | null | undefined): string | undefined {
  return email && !email.endsWith('.placeholder') ? email : undefined
}

/**
 * Ensures the user has a Stripe customer and returns its id, creating the
 * Stripe customer (and persisting it on the User row) if needed.
 *
 * Checkout pre-fills the email from the customer record, so for existing
 * customers we refresh the customer's email from the latest DB value here —
 * a session may not carry `customer_email` alongside `customer` (Stripe
 * rejects the combination), and the customer is otherwise only stamped at
 * creation.
 */
async function ensureStripeCustomer(clerkUserId: string): Promise<string> {
  const db = getPrismaClient()
  const user = await db.user.findUnique({ where: { clerkUserId } })
  const email = prefillableEmail(user?.email)

  const stripe = getStripeClient()

  if (user?.stripeCustomerId) {
    if (email) {
      await stripe.customers.update(user.stripeCustomerId, { email })
    }
    return user.stripeCustomerId
  }

  const customer = await stripe.customers.create({
    metadata: { clerkUserId },
    ...(email ? { email } : {}),
  })

  if (user) {
    await db.user.update({
      where: { id: user.id },
      data: { stripeCustomerId: customer.id },
    })
  }

  return customer.id
}

/**
 * Creates a Stripe Checkout Session for a one-time purchase of a plan and
 * returns the hosted-checkout URL the browser is redirected to.
 *
 * Flow: frontend SubscribeButton -> BFF POST /api/plans/[planId]/checkout ->
 * POST /plans/:planId/subscribe (this service) -> redirect to session.url.
 *
 * Fulfilment happens via the Stripe webhook (`/webhooks/stripe`, event
 * `checkout.session.completed`) with a client-side reconciliation fallback
 * (`POST /me/subscriptions/sync`) if the webhook never lands. The Clerk user
 * id and plan id travel in `client_reference_id` + `metadata` so both paths
 * can match the payment to the right user and plan.
 */
export async function createCheckoutUrl(
  planId: string,
  clerkUserId: string,
): Promise<CheckoutResult> {
  const plan = await getPrismaClient().plan.findUnique({
    where: { id: planId },
    select: { id: true, isActive: true, stripePriceId: true },
  })

  if (!plan || !plan.isActive) {
    return { notFound: true }
  }

  if (!plan.stripePriceId) {
    // Plan exists but has no Stripe price — cannot be purchased online
    // (activation-code-only plans land here).
    return { notPurchasable: true }
  }

  if (!isStripeConfigured()) {
    return { stripeUnavailable: true }
  }

  const stripe = getStripeClient()
  const customerId = await ensureStripeCustomer(clerkUserId)

  const session = await stripe.checkout.sessions.create({
    // --- sample_only parameters (real values) ---
    mode: 'payment',
    line_items: [{ price: plan.stripePriceId, quantity: 1 }],
    success_url: `${frontendDomain()}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${frontendDomain()}/checkout/cancel`,
    client_reference_id: clerkUserId,
    metadata: { clerkUserId, planId: plan.id },
    customer: customerId,
    // The email is carried on the customer record (kept fresh by
    // ensureStripeCustomer) — never send customer_email alongside customer.
    // --- fixed_by_ui parameters (configured in Checkout Studio) ---
    billing_address_collection: 'auto',
    phone_number_collection: { enabled: false },
    automatic_tax: { enabled: false },
    allow_promotion_codes: false,
    submit_type: 'auto',
    integration_identifier: 'hosted_web_0001',
    origin_context: 'web',
  })

  if (!session.url) {
    throw new Error(`Stripe checkout session ${session.id} has no URL`)
  }

  return { checkoutUrl: session.url }
}