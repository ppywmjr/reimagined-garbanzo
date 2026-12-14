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

    const res = await request(buildApp())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 'bad')
      .send(Buffer.from('{}'))

    expect(res.status).toBe(400)
    expect(mockWebhookCreate).not.toHaveBeenCalled()
  })

  it('returns 500 when STRIPE_WEBHOOK_SECRET is not configured', async () => {
    delete process.env.STRIPE_WEBHOOK_SECRET
    const res = await request(buildApp())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 'sig')
      .send(Buffer.from('{}'))
    expect(res.status).toBe(500)
  })

  it('fulfils checkout.session.completed and marks the event processed', async () => {
    mockConstructEvent.mockReturnValue(stripeEvent())

    const res = await request(buildApp())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 'sig')
      .send(Buffer.from('{}'))

    expect(res.status).toBe(200)
    expect(mockFulfill).toHaveBeenCalledTimes(1)
    expect(mockWebhookUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'processed' }),
      }),
    )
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

    const res = await request(buildApp())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 'sig')
      .send(Buffer.from('{}'))

    expect(res.status).toBe(500)
    expect(mockWebhookUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: 'failed' },
      }),
    )
  })

  it('acknowledges unhandled event types without fulfilment', async () => {
    mockConstructEvent.mockReturnValue(stripeEvent({ type: 'customer.created' }))

    const res = await request(buildApp())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 'sig')
      .send(Buffer.from('{}'))

    expect(res.status).toBe(200)
    expect(mockFulfill).not.toHaveBeenCalled()
  })
})