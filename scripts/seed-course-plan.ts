/**
 * One-off setup: create (or update) the purchasable plan for the
 * "Do You Love Me?" course, link it to the course, and optionally mint an
 * activation code.
 *
 * Usage (from reimagined-garbanzo/):
 *   pnpm tsx scripts/seed-course-plan.ts \
 *     [--name "Do You Love Me?"] \
 *     [--course-id 94aebc29-65c5-4fe4-8f7e-4c54f9d3ec84] \
 *     [--price price_XXXXXXXXXXXX] \
 *     [--price-pence 2500] \
 *     [--interval monthly] \
 *     [--code LOVE-ME-2026] \
 *     [--env-file .env]
 *
 * - DATABASE_URL is read from the env file (default .env — the production
 *   Neon DB used by the Railway deployment).
 * - When --price is given and STRIPE_SECRET_KEY is set, the Stripe Product id
 *   is resolved from the price automatically.
 * - Safe to re-run: the plan is upserted by name and the course link /
 *   activation code are idempotent.
 */
import 'dotenv/config'
import Stripe from 'stripe'
import { PrismaClient } from '../prisma/generated/client.js'
import { PrismaNeon } from '@prisma/adapter-neon'
import { PrismaPg } from '@prisma/adapter-pg'

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  if (i !== -1 && process.argv[i + 1]) return process.argv[i + 1]
  return fallback
}

async function main() {
  const name = arg('name', 'Do You Love Me?')!
  const courseId = arg('course-id', '94aebc29-65c5-4fe4-8f7e-4c54f9d3ec84')!
  const priceId = arg('price')
  const pricePence = arg('price-pence') ? Number(arg('price-pence')) : undefined
  const interval = arg('interval') as
    | 'daily' | 'weekly' | 'monthly' | 'yearly' | undefined
  const code = arg('code')

  const connectionString = process.env.DATABASE_URL
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set (check the env file)')
  }

  const adapter = connectionString.includes('.neon.tech')
    ? new PrismaNeon({ connectionString })
    : new PrismaPg({ connectionString })
  const db = new PrismaClient({ adapter })

  // Resolve the Stripe product id from the price when possible
  let productId: string | null = null
  if (priceId) {
    if (process.env.STRIPE_SECRET_KEY) {
      const stripe = new Stripe(process.env.STRIPE_SECRET_KEY)
      const price = await stripe.prices.retrieve(priceId)
      productId = typeof price.product === 'string' ? price.product : price.product.id
      console.log(`Resolved Stripe product ${productId} from price ${priceId}`)
    } else {
      console.warn('STRIPE_SECRET_KEY not set — skipping product id resolution')
    }
  }

  // Verify the course exists
  const course = await db.course.findUnique({ where: { id: courseId }, select: { id: true, title: true } })
  if (!course) {
    throw new Error(`Course ${courseId} not found in the database — nothing to link`)
  }
  console.log(`Course found: "${course.title}" (${course.id})`)

  // Upsert the plan (name is not unique, so find-then-create/update)
  const existingPlan = await db.plan.findFirst({ where: { name } })
  const plan = existingPlan
    ? await db.plan.update({
        where: { id: existingPlan.id },
        data: {
          isActive: true,
          deactivatedAt: null,
          ...(priceId ? { stripePriceId: priceId } : {}),
          ...(productId ? { stripeProductId: productId } : {}),
          ...(pricePence !== undefined ? { pricePence } : {}),
          ...(interval ? { billingInterval: interval } : {}),
        },
      })
    : await db.plan.create({
        data: {
          name,
          description: `Purchase access to the "${course.title}" course.`,
          isFree: false,
          isActive: true,
          stripePriceId: priceId ?? null,
          stripeProductId: productId,
          pricePence: pricePence ?? null,
          billingInterval: interval ?? null,
        },
      })
  console.log(`Plan "${plan.name}" (${plan.id}) — price: ${plan.stripePriceId ?? '(none)'}`)

  // Link plan <-> course
  await db.planCourse.upsert({
    where: { planId_courseId: { planId: plan.id, courseId } },
    update: {},
    create: { planId: plan.id, courseId },
  })
  console.log(`Linked plan to course ${courseId}`)

  // Optional activation code
  if (code) {
    await db.activationCode.upsert({
      where: { code: code.toUpperCase() },
      update: { isActive: true },
      create: { code: code.toUpperCase(), planId: plan.id, isActive: true },
    })
    console.log(`Activation code ${code.toUpperCase()} created for the plan`)
  }

  console.log('Done.')
  await db.$disconnect()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})