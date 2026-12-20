import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'
import express from 'express'
import request from 'supertest'

vi.mock('../../src/lib/prisma.js', () => ({
  getPrismaClient: vi.fn(),
}))

vi.mock('../../src/lib/stripe.js', () => ({
  getStripeClient: vi.fn(),
}))

import { getPrismaClient } from '../../src/lib/prisma.js'
import { getStripeClient } from '../../src/lib/stripe.js'
import { stripeWebhookHandler } from '../../src/routes/webhookRoutes.js'
import { Prisma } from '../../prisma/generated/client.js'

function p2002Error() {
  return new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: '7.8.0',
  })
}

const SECRET = 'whsec_test'

const mockConstructEvent = vi.fn()
const mockWebhookCreate = vi.fn()
const mockWebhookUpdate = vi.fn()
const mockWebhookUpdateMany = vi.fn()
const mockWebhookFindUnique = vi.fn()

// fulfillment is mocked so webhook tests focus on the routing/idempotency layer
vi.mock('../../src/services/fulfillmentService.js', () => ({
  fulfillCheckoutSession: vi.fn(),
}))

import * as fulfillmentService from '../../src/services/fulfillmentService.js'
const mockFulfill = vi.mocked(fulfillmentService.fulfillCheckoutSession)

function buildApp() {
  const app = express()
  app.post(
    '/webhooks/stripe',
    express.raw({ type: 'application/json' }),
    stripeWebhookHandler,
  )
  return app
}

function stripeEvent(overrides: Record<string, unknown> = {}) {
  return {
    id: 'evt_1',
    type: 'checkout.session.completed',
    data: { object: { id: 'cs_test_1', mode: 'payment' } },
    ...overrides,
  } as any
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.STRIPE_WEBHOOK_SECRET = SECRET
  vi.mocked(getStripeClient).mockReturnValue({
    webhooks: { constructEvent: mockConstructEvent },
  } as any)
  vi.mocked(getPrismaClient).mockReturnValue({
    webhookEvent: {
      create: mockWebhookCreate,
      update: mockWebhookUpdate,
      updateMany: mockWebhookUpdateMany,
      findUnique: mockWebhookFindUnique,
    },
  } as any)
  mockWebhookCreate.mockResolvedValue({})
  mockWebhookUpdate.mockResolvedValue({})
  mockWebhookUpdateMany.mockResolvedValue({})
  mockFulfill.mockResolvedValue({ fulfilled: true })
})

afterEach(() => {
  vi.restoreAllMocks()
  delete process.env.STRIPE_WEBHOOK_SECRET
})

describe('POST /webhooks/stripe', () => {
  it('returns 400 when signature verification fails', async () => {
    mockConstructEvent.mockImplementation(() => {
      throw new Error('signature mismatch')
    })
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const res = await request(buildApp())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 'bad')
      .send(Buffer.from('{}'))

    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: 'Invalid signature' })
    expect(errSpy).toHaveBeenCalledWith(
      '[Stripe webhook] signature verification failed:',
      'signature mismatch',
    )
    errSpy.mockRestore()
    expect(mockWebhookCreate).not.toHaveBeenCalled()
  })

  it('returns 400 when the stripe-signature header is missing', async () => {
    const res = await request(buildApp())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .send(Buffer.from('{}'))

    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: 'Missing signature or raw body' })
    expect(mockConstructEvent).not.toHaveBeenCalled()
  })

  it('returns 400 when the body was not parsed as raw bytes', async () => {
    // A content type no body parser handles -> req.body is not a Buffer, so
    // signature verification is skipped with a 400
    const res = await request(buildApp())
      .post('/webhooks/stripe')
      .set('Content-Type', 'text/plain')
      .set('stripe-signature', 'sig')
      .send('not json')

    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: 'Missing signature or raw body' })
    expect(mockConstructEvent).not.toHaveBeenCalled()
  })

  it('returns 500 when STRIPE_WEBHOOK_SECRET is not configured', async () => {
    delete process.env.STRIPE_WEBHOOK_SECRET
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await request(buildApp())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 'sig')
      .send(Buffer.from('{}'))
    expect(res.status).toBe(500)
    expect(res.body).toEqual({ error: 'Webhook not configured' })
    expect(errSpy).toHaveBeenCalledWith('[Stripe webhook] STRIPE_WEBHOOK_SECRET is not set')
    errSpy.mockRestore()
  })

  it('fulfils checkout.session.completed and marks the event processed', async () => {
    mockConstructEvent.mockReturnValue(stripeEvent())

    const res = await request(buildApp())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 'sig')
      .send(Buffer.from('{}'))

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ received: true })
    expect(mockFulfill).toHaveBeenCalledTimes(1)
    expect(mockWebhookCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          stripeEventId: 'evt_1',
          eventType: 'checkout.session.completed',
          status: 'pending',
        }),
      }),
    )
    expect(mockWebhookUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { stripeEventId: 'evt_1' },
        data: expect.objectContaining({ status: 'processed' }),
      }),
    )
  })

  it('acknowledges (200) non-fulfillable checkouts without marking them failed', async () => {
    mockConstructEvent.mockReturnValue(stripeEvent())
    mockFulfill.mockResolvedValue({ fulfilled: false, reason: 'not_paid' })
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const res = await request(buildApp())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 'sig')
      .send(Buffer.from('{}'))

    expect(res.status).toBe(200)
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('not fulfilled: not_paid'))
    expect(mockWebhookUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'processed' }),
      }),
    )
    warnSpy.mockRestore()
  })

  it('does not warn for already-subscribed outcomes', async () => {
    mockConstructEvent.mockReturnValue(stripeEvent())
    mockFulfill.mockResolvedValue({ fulfilled: true, reason: 'already_subscribed' })
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const res = await request(buildApp())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 'sig')
      .send(Buffer.from('{}'))

    expect(res.status).toBe(200)
    expect(warnSpy).not.toHaveBeenCalled()
    warnSpy.mockRestore()
  })

  it('does not warn for an unfulfilled already_subscribed outcome', async () => {
    // already_subscribed is never a warning-worthy condition, fulfilled or not
    mockConstructEvent.mockReturnValue(stripeEvent())
    mockFulfill.mockResolvedValue({ fulfilled: false, reason: 'already_subscribed' })
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const res = await request(buildApp())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 'sig')
      .send(Buffer.from('{}'))

    expect(res.status).toBe(200)
    expect(warnSpy).not.toHaveBeenCalled()
    expect(mockWebhookUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'processed' }),
      }),
    )
    warnSpy.mockRestore()
  })

  it('acknowledges duplicate deliveries of processed events without reprocessing', async () => {
    mockConstructEvent.mockReturnValue(stripeEvent())
    mockWebhookCreate.mockRejectedValue(p2002Error())
    mockWebhookFindUnique.mockResolvedValue({ status: 'processed' })

    const res = await request(buildApp())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 'sig')
      .send(Buffer.from('{}'))

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ received: true, duplicate: true })
    expect(mockWebhookFindUnique).toHaveBeenCalledWith({ where: { stripeEventId: 'evt_1' } })
    expect(mockFulfill).not.toHaveBeenCalled()
  })

  it('reprocesses when the stored event record is missing', async () => {
    mockConstructEvent.mockReturnValue(stripeEvent())
    mockWebhookCreate.mockRejectedValue(p2002Error())
    mockWebhookFindUnique.mockResolvedValue(null)

    const res = await request(buildApp())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 'sig')
      .send(Buffer.from('{}'))

    // No record to compare against — fall through and process the event
    expect(res.status).toBe(200)
    expect(mockFulfill).toHaveBeenCalledTimes(1)
  })

  it('rethrows non-duplicate database errors', async () => {
    mockConstructEvent.mockReturnValue(stripeEvent())
    mockWebhookCreate.mockRejectedValue(new Error('connection lost'))

    const res = await request(buildApp())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 'sig')
      .send(Buffer.from('{}'))

    expect(res.status).toBe(500)
    expect(mockFulfill).not.toHaveBeenCalled()
  })

  it('rethrows a P2002-coded error that is not a Prisma known request error', async () => {
    // Only genuine Prisma P2002 errors take the duplicate-delivery path; a
    // plain error that merely carries code 'P2002' must still be rethrown.
    mockConstructEvent.mockReturnValue(stripeEvent())
    mockWebhookCreate.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }))

    const res = await request(buildApp())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 'sig')
      .send(Buffer.from('{}'))

    expect(res.status).toBe(500)
    expect(mockWebhookFindUnique).not.toHaveBeenCalled()
    expect(mockFulfill).not.toHaveBeenCalled()
  })

  it('rethrows a Prisma known request error with a code other than P2002', async () => {
    mockConstructEvent.mockReturnValue(stripeEvent())
    mockWebhookCreate.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('FK constraint failed', {
        code: 'P2003',
        clientVersion: '7.8.0',
      }),
    )

    const res = await request(buildApp())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 'sig')
      .send(Buffer.from('{}'))

    expect(res.status).toBe(500)
    expect(mockWebhookFindUnique).not.toHaveBeenCalled()
    expect(mockFulfill).not.toHaveBeenCalled()
  })

  it('reprocesses events whose first attempt failed', async () => {
    mockConstructEvent.mockReturnValue(stripeEvent())
    mockWebhookCreate.mockRejectedValue(p2002Error())
    mockWebhookFindUnique.mockResolvedValue({ status: 'failed' })

    const res = await request(buildApp())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 'sig')
      .send(Buffer.from('{}'))

    expect(res.status).toBe(200)
    expect(mockFulfill).toHaveBeenCalledTimes(1)
  })

  it('returns 500 (for Stripe retry) and marks the event failed when fulfilment throws', async () => {
    mockConstructEvent.mockReturnValue(stripeEvent())
    mockFulfill.mockRejectedValue(new Error('db down'))
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const res = await request(buildApp())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 'sig')
      .send(Buffer.from('{}'))

    expect(res.status).toBe(500)
    expect(res.body).toEqual({ error: 'Processing failed' })
    expect(mockWebhookUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { stripeEventId: 'evt_1' },
        data: { status: 'failed' },
      }),
    )
    expect(errSpy).toHaveBeenCalledWith(
      expect.stringContaining('failed to process checkout.session.completed'),
      expect.any(Error),
    )
    errSpy.mockRestore()
  })

  it('acknowledges unhandled event types without fulfilment', async () => {
    mockConstructEvent.mockReturnValue(stripeEvent({ type: 'customer.created' }))
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    const res = await request(buildApp())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 'sig')
      .send(Buffer.from('{}'))

    expect(res.status).toBe(200)
    expect(mockFulfill).not.toHaveBeenCalled()
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('unhandled event type: customer.created'))
    logSpy.mockRestore()
  })
})