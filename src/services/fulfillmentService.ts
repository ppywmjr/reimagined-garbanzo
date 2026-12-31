import type Stripe from 'stripe'
import { getPrismaClient } from '../lib/prisma.js'
import { activeSubscriptionFilter } from '../lib/subscriptionFilter.js'
import { getStripeClient } from '../lib/stripe.js'
import { londonDateParts, londonMidnightUtc } from '../lib/videoRelease.js'

/**
 * The plan fields needed to decide a subscription's drip cohort. Structurally
 * typed so the pure helper is trivially testable without Prisma types.
 */
export interface PlanCohortConfig {
  releaseMode: string
  cohortMode: string | null
  cohortStartDate: Date | null
}

/**
 * Computes the cohort start date to stamp on a new subscription.
 *
 * - Instant-release plans (the default) get no cohort → all videos visible.
 * - `fixed_date` drip plans (early buyers) get the plan's pinned cohort start
 *   (e.g. 2027-01-18 London midnight) — bought before, during, or after the
 *   cohort, the stamp is the same fixed date, so mid-course buyers see the
 *   catch-up bundle and early buyers see nothing until day one.
 * - `purchase_date` drip plans (late buyers) get London midnight of the
 *   purchase day → their own private cohort, one video per day from day zero.
 *
 * Pure function; the caller decides `now`.
 */
export function computeCohortStart(plan: PlanCohortConfig, now: Date): Date | null {
  if (plan.releaseMode !== 'daily_drip') {
    return null
  }
  if (plan.cohortMode === 'fixed_date') {
    return plan.cohortStartDate
  }
  if (plan.cohortMode === 'purchase_date') {
    const p = londonDateParts(now)
    return londonMidnightUtc(p.year, p.month, p.day)
  }
  // daily_drip without a usable cohort mode: treat as instant (no stamp).
  return null
}

export interface FulfillmentResult {
  fulfilled: boolean
  reason?:
    | 'not_payment_mode'
    | 'not_paid'
    | 'missing_metadata'
    | 'plan_not_found'
    | 'already_subscribed'
}

/**
 * Finds the User row for a Clerk user id, creating a placeholder row if it
 * does not exist yet (mirrors the activation-code flow, but with a
 * deterministic, collision-free placeholder email so the unique constraint
 * on email is never violated).
 */
async function ensureUser(clerkUserId: string) {
  const db = getPrismaClient()
  const existing = await db.user.findUnique({ where: { clerkUserId } })
  if (existing) {
    return existing
  }
  return db.user.create({
    data: {
      clerkUserId,
      email: `${clerkUserId}@users.noreply.placeholder`,
      displayName: 'New User',
    },
  })
}

/**
 * Grants (or confirms) access for a completed one-time Checkout Session.
 *
 * Idempotent: if the user already has an active subscription to the plan the
 * session's metadata points at, this is a no-op (`already_subscribed`). Safe
 * to call from the webhook (which may retry) and from the manual sync
 * fallback (user returns from checkout, webhook missed or failed).
 *
 * One-time purchases create a subscription row with no billing period, which
 * `activeSubscriptionFilter` treats as active indefinitely (lifetime access).
 */
export async function fulfillCheckoutSession(
  session: Stripe.Checkout.Session,
): Promise<FulfillmentResult> {
  if (session.mode !== 'payment') {
    return { fulfilled: false, reason: 'not_payment_mode' }
  }
  if (session.payment_status !== 'paid') {
    return { fulfilled: false, reason: 'not_paid' }
  }

  const clerkUserId = session.metadata?.clerkUserId ?? session.client_reference_id ?? null
  const planId = session.metadata?.planId ?? null
  if (!clerkUserId || !planId) {
    return { fulfilled: false, reason: 'missing_metadata' }
  }

  const db = getPrismaClient()

  const plan = await db.plan.findUnique({
    where: { id: planId },
    select: { id: true, releaseMode: true, cohortMode: true, cohortStartDate: true },
  })
  if (!plan) {
    return { fulfilled: false, reason: 'plan_not_found' }
  }

  const user = await ensureUser(clerkUserId)

  const existing = await db.subscription.findFirst({
    where: {
      ...activeSubscriptionFilter(clerkUserId),
      planId,
    },
  })
  if (existing) {
    return { fulfilled: true, reason: 'already_subscribed' }
  }

  await db.subscription.create({
    data: {
      userId: user.id,
      planId,
      stripeCustomerId: typeof session.customer === 'string' ? session.customer : user.stripeCustomerId,
      status: 'active',
      currentPeriodStart: null,
      currentPeriodEnd: null,
      cohortStartDate: computeCohortStart(plan, new Date()),
    },
  })

  return { fulfilled: true }
}

/**
 * Fallback ("reconciliation") path: make sure the user's database reflects
 * what Stripe says they have paid for.
 *
 * - With `sessionId` (the `{CHECKOUT_SESSION_ID}` from the success URL): fetch
 *   that exact session from Stripe and fulfil it. The session is verified to
 *   belong to this user before anything is granted.
 * - Without `sessionId`: list this user's completed, paid checkout sessions
 *   from Stripe (by Stripe customer id) and fulfil any that carry plan
 *   metadata.
 *
 * Returns the number of sessions that resulted in a granted subscription.
 */
export async function syncUserSubscriptions(
  clerkUserId: string,
  sessionId?: string,
): Promise<{ synced: number }> {
  const stripe = getStripeClient()

  if (sessionId) {
    const session = await stripe.checkout.sessions.retrieve(sessionId)
    const owner = session.metadata?.clerkUserId ?? session.client_reference_id
    if (owner !== clerkUserId) {
      // Never fulfil someone else's session
      return { synced: 0 }
    }
    const result = await fulfillCheckoutSession(session)
    return { synced: result.fulfilled ? 1 : 0 }
  }

  const user = await getPrismaClient().user.findUnique({
    where: { clerkUserId },
    select: { stripeCustomerId: true },
  })
  if (!user?.stripeCustomerId) {
    return { synced: 0 }
  }

  const sessions = await stripe.checkout.sessions.list({
    customer: user.stripeCustomerId,
    status: 'complete',
    limit: 100,
  })

  let synced = 0
  for (const session of sessions.data) {
    // No payment_status pre-filter here: fulfillCheckoutSession re-checks it
    // and rejects unpaid sessions, so the outcome is identical either way.
    const result = await fulfillCheckoutSession(session)
    if (result.fulfilled && !result.reason) {
      synced += 1
    }
  }
  return { synced }
}