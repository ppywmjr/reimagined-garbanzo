/**
 * One-off setup: configure a course for daily drip release and create (or
 * update) its two same-priced sale plans — an **early** plan (fixed cohort
 * start date) and a **late** plan (cohort starts on the purchase day) — and
 * link both to the course.
 *
 * Usage (from reimagined-garbanzo/):
 *   pnpm tsx scripts/seed-flutters-drip.ts \
 *     --course-id <uuid> \
 *     [--early-name "Flutters Course — Early Cohort"] \
 *     [--late-name "Flutters Course — Late Cohort"] \
 *     [--early-price price_XXXXXXXXXXXX] \
 *     [--late-price price_YYYYYYYYYYYY] \
 *     [--price-pence 2500] \
 *     [--cohort-start 2027-01-18] \
 *     [--day-count 14] \
 *     [--env-file .env]
 *
 * - DATABASE_URL is read from the env file (default .env — the production
 *   Neon DB used by the Railway deployment).
 * - When a --*-price is given and STRIPE_SECRET_KEY is set, the Stripe
 *   Product id is resolved from the price automatically.
 * - The cohort start is anchored to **Europe/London midnight** on the given
 *   date (stored as a UTC instant).
 * - Safe to re-run: plans are upserted by name, the course link is idempotent,
 *   and the course drip config is simply re-applied.
 *
 * See project-planning/video-drip-release/PLAN.md for the design.
 */
import 'dotenv/config'
import Stripe from 'stripe'
import { PrismaClient } from '../prisma/generated/client.js'
import { PrismaNeon } from '@prisma/adapter-neon'
import { PrismaPg } from '@prisma/adapter-pg'
import { londonMidnightUtc } from '../src/lib/videoRelease.js'

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  if (i !== -1 && process.argv[i + 1]) return process.argv[i + 1]
  return fallback
}

/** Parses a YYYY-MM-DD arg into the London-midnight UTC instant. */
function parseCohortStart(value: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) {
    throw new Error(`--cohort-start must be YYYY-MM-DD, got "${value}"`)
  }
  return londonMidnightUtc(Number(match[1]), Number(match[2]), Number(match[3]))
}

async function resolveProductId(stripe: Stripe | null, priceId: string | undefined): Promise<string | null> {
  if (!priceId) return null
  if (!stripe) {
    console.warn('STRIPE_SECRET_KEY not set — skipping product id resolution')
    return null
  }
  const price = await stripe.prices.retrieve(priceId)
  const productId = typeof price.product === 'string' ? price.product : price.product.id
  console.log(`Resolved Stripe product ${productId} from price ${priceId}`)
  return productId
}

async function upsertDripPlan(db: PrismaClient, options: {
  name: string
  description: string
  courseId: string
  priceId?: string
  pricePence?: number
  productId: string | null
  releaseMode: 'daily_drip'
  cohortMode: 'fixed_date' | 'purchase_date'
  cohortStartDate: Date | null
}) {
  const { name, description, courseId, priceId, pricePence, productId, cohortMode, cohortStartDate } = options
  const existingPlan = await db.plan.findFirst({ where: { name } })
  const plan = existingPlan
    ? await db.plan.update({
        where: { id: existingPlan.id },
        data: {
          isActive: true,
          deactivatedAt: null,
          releaseMode: 'daily_drip',
          cohortMode,
          cohortStartDate,
          ...(priceId ? { stripePriceId: priceId } : {}),
          ...(productId ? { stripeProductId: productId } : {}),
          ...(pricePence !== undefined ? { pricePence } : {}),
        },
      })
    : await db.plan.create({
        data: {
          name,
          description,
          isFree: false,
          isActive: true,
          stripePriceId: priceId ?? null,
          stripeProductId: productId,
          pricePence: pricePence ?? null,
          billingInterval: null,
          releaseMode: 'daily_drip',
          cohortMode,
          cohortStartDate,
        },
      })
  console.log(`Plan "${plan.name}" (${plan.id}) — cohort: ${cohortMode}${cohortStartDate ? ` @ ${cohortStartDate.toISOString()}` : ''}, price: ${plan.stripePriceId ?? '(none)'}`)

  await db.planCourse.upsert({
    where: { planId_courseId: { planId: plan.id, courseId } },
    update: {},
    create: { planId: plan.id, courseId },
  })
  console.log(`Linked plan to course ${courseId}`)
  return plan
}

async function main() {
  const courseId = arg('course-id')
  if (!courseId) {
    throw new Error('--course-id is required')
  }
  const earlyName = arg('early-name', 'Flutters Course — Early Cohort')!
  const lateName = arg('late-name', 'Flutters Course — Late Cohort')!
  const earlyPriceId = arg('early-price')
  const latePriceId = arg('late-price')
  const pricePence = arg('price-pence') ? Number(arg('price-pence')) : undefined
  const dayCount = arg('day-count') ? Number(arg('day-count')) : 14
  const cohortStart = parseCohortStart(arg('cohort-start', '2027-01-18')!)

  const connectionString = process.env.DATABASE_URL
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set (check the env file)')
  }

  const adapter = connectionString.includes('.neon.tech')
    ? new PrismaNeon({ connectionString })
    : new PrismaPg({ connectionString })
  const db = new PrismaClient({ adapter })

  const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null

  // Verify the course exists
  const course = await db.course.findUnique({
    where: { id: courseId },
    select: { id: true, title: true },
  })
  if (!course) {
    throw new Error(`Course ${courseId} not found in the database — nothing to link`)
  }
  console.log(`Course found: "${course.title}" (${course.id})`)

  // Configure the course for daily drip release
  await db.course.update({
    where: { id: courseId },
    data: { releaseMode: 'daily_drip', videoReleaseDayCount: dayCount },
  })
  console.log(`Course set to daily_drip with ${dayCount} release days (cohort starts ${cohortStart.toISOString()} = London midnight)`)

  const earlyProductId = await resolveProductId(stripe, earlyPriceId)
  const lateProductId = await resolveProductId(stripe, latePriceId)

  await upsertDripPlan(db, {
    name: earlyName,
    description: `Purchase access to the "${course.title}" course — early cohort, videos release daily from ${arg('cohort-start', '2027-01-18')}.`,
    courseId,
    priceId: earlyPriceId,
    pricePence,
    productId: earlyProductId,
    releaseMode: 'daily_drip',
    cohortMode: 'fixed_date',
    cohortStartDate: cohortStart,
  })

  await upsertDripPlan(db, {
    name: lateName,
    description: `Purchase access to the "${course.title}" course — late sign-up, one video per day starting the day of purchase.`,
    courseId,
    priceId: latePriceId,
    pricePence,
    productId: lateProductId,
    releaseMode: 'daily_drip',
    cohortMode: 'purchase_date',
    cohortStartDate: null,
  })

  // Sanity check: how many videos does the course actually have?
  const videoCount = await db.courseVideo.count({ where: { courseId } })
  if (videoCount !== dayCount) {
    console.warn(
      `WARNING: course has ${videoCount} videos but day-count is ${dayCount} — ` +
        `videos beyond day ${dayCount} release with the final day.`,
    )
  } else {
    console.log(`Video count matches release days (${videoCount}).`)
  }

  console.log('Done.')
  await db.$disconnect()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})