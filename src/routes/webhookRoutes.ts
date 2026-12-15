import type { Request, Response } from 'express'
import type Stripe from 'stripe'
import { Prisma } from '../../prisma/generated/client.js'
import { getPrismaClient } from '../lib/prisma.js'
import { getStripeClient } from '../lib/stripe.js'
import * as fulfillmentService from '../services/fulfillmentService.js'

/**
 * Stripe webhook endpoint. Registered in app.ts with
 * `express.raw({ type: 'application/json' })` BEFORE express.json() and the
 * internalApiKey middleware, so req.body is the raw Buffer Stripe signs.
 *
 * Reliability model:
 *  - Every event id is recorded in the `webhook_events` table (unique on
 *    stripe_event_id). Duplicate deliveries are acknowledged without
 *    reprocessing.
 *  - Processing errors mark the event `failed` and return 500, so Stripe
 *    retries with backoff; retries are safe because fulfilment is idempotent.
 */
export async function stripeWebhookHandler(req: Request, res: Response) {
  const signature = req.headers['stripe-signature']
  const secret = process.env.STRIPE_WEBHOOK_SECRET

  if (!secret) {
    console.error('[Stripe webhook] STRIPE_WEBHOOK_SECRET is not set')
    return res.status(500).json({ error: 'Webhook not configured' })
  }

  if (typeof signature !== 'string' || !Buffer.isBuffer(req.body)) {
    return res.status(400).json({ error: 'Missing signature or raw body' })
  }

  let event: Stripe.Event
  try {
    event = getStripeClient().webhooks.constructEvent(req.body, signature, secret)
  } catch (err) {
    console.error('[Stripe webhook] signature verification failed:', (err as Error).message)
    return res.status(400).json({ error: 'Invalid signature' })
  }

  const db = getPrismaClient()

  // Idempotency: claim this event id. A unique-constraint violation means we
  // have seen it before — only reprocess if the first attempt failed.
  try {
    await db.webhookEvent.create({
      data: {
        stripeEventId: event.id,
        eventType: event.type,
        payload: event as unknown as Prisma.InputJsonValue,
        status: 'pending',
      },
    })
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      const existing = await db.webhookEvent.findUnique({
        where: { stripeEventId: event.id },
      })
      if (existing?.status === 'processed') {
        return res.status(200).json({ received: true, duplicate: true })
      }
      // Failed or still pending from a crashed run — fall through and retry.
    } else {
      throw err
    }
  }

  try {
    await handleEvent(event)
    await db.webhookEvent.update({
      where: { stripeEventId: event.id },
      data: { status: 'processed', processedAt: new Date() },
    })
    return res.status(200).json({ received: true })
  } catch (err) {
    console.error(`[Stripe webhook] failed to process ${event.type} (${event.id}):`, err)
    await db.webhookEvent.updateMany({
      where: { stripeEventId: event.id },
      data: { status: 'failed' },
    })
    // 500 -> Stripe retries the delivery
    return res.status(500).json({ error: 'Processing failed' })
  }
}

async function handleEvent(event: Stripe.Event) {
  switch (event.type) {
    case 'checkout.session.completed': {
      const result = await fulfillmentService.fulfillCheckoutSession(
        event.data.object as Stripe.Checkout.Session,
      )
      if (!result.fulfilled && result.reason !== 'already_subscribed') {
        // Not a fatal condition (e.g. unpaid, missing metadata) — record and
        // move on rather than retrying forever.
        console.warn(`[Stripe webhook] checkout.session.completed not fulfilled: ${result.reason}`)
      }
      break
    }
    default:
      // Unhandled event types are acknowledged (marked processed) so Stripe
      // does not keep retrying them.
      console.log(`[Stripe webhook] unhandled event type: ${event.type}`)
  }
}