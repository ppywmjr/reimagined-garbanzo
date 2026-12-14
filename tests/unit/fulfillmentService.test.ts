import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'

vi.mock('../../src/lib/prisma.js', () => ({
  getPrismaClient: vi.fn(),
}))

vi.mock('../../src/lib/stripe.js', () => ({
  getStripeClient: vi.fn(),
}))

import { getPrismaClient } from '../../src/lib/prisma.js'
import { getStripeClient } from '../../src/lib/stripe.js'
import { fulfillCheckoutSession, syncUserSubscriptions } from '../../src/services/fulfillmentService.js'
import type Stripe from 'stripe'

const CLERK_USER_ID = 'user_123'
const PLAN_ID = 'plan-uuid'
const DB_USER = { id: 'db-user', stripeCustomerId: 'cus_1' }

const mockUserFindUnique = vi.fn()
const mockUserCreate = vi.fn()
const mockPlanFindUnique = vi.fn()
const mockSubscriptionFindFirst = vi.fn()
const mockSubscriptionCreate = vi.fn()
const mockSessionsRetrieve = vi.fn()
const mockSessionsList = vi.fn()

function applyMocks() {
  vi.mocked(getPrismaClient).mockReturnValue({
    user: { findUnique: mockUserFindUnique, create: mockUserCreate },
    plan: { findUnique: mockPlanFindUnique },
    subscription: { findFirst: mockSubscriptionFindFirst, create: mockSubscriptionCreate },
  } as any)
  vi.mocked(getStripeClient).mockReturnValue({
    checkout: { sessions: { retrieve: mockSessionsRetrieve, list: mockSessionsList } },
  } as any)
}

function paidSession(overrides: Record<string, unknown> = {}): Stripe.Checkout.Session {
  return {
    id: 'cs_test_1',
    mode: 'payment',
    payment_status: 'paid',
    customer: 'cus_1',
    client_reference_id: CLERK_USER_ID,
    metadata: { clerkUserId: CLERK_USER_ID, planId: PLAN_ID },
    ...overrides,
  } as unknown as Stripe.Checkout.Session
}

beforeEach(() => {
  vi.clearAllMocks()
  applyMocks()
  mockUserFindUnique.mockResolvedValue(DB_USER)
  mockPlanFindUnique.mockResolvedValue({ id: PLAN_ID })
  mockSubscriptionFindFirst.mockResolvedValue(null)
  mockSubscriptionCreate.mockResolvedValue({})
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('fulfillCheckoutSession', () => {
  it('ignores non-payment sessions', async () => {
    const result = await fulfillCheckoutSession(paidSession({ mode: 'subscription' }))
    expect(result).toEqual({ fulfilled: false, reason: 'not_payment_mode' })
    expect(mockSubscriptionCreate).not.toHaveBeenCalled()
  })

  it('ignores unpaid sessions', async () => {
    const result = await fulfillCheckoutSession(paidSession({ payment_status: 'unpaid' }))
    expect(result).toEqual({ fulfilled: false, reason: 'not_paid' })
  })

  it('ignores sessions without user/plan metadata', async () => {
    const result = await fulfillCheckoutSession(
      paidSession({ metadata: {}, client_reference_id: null }),
    )
    expect(result).toEqual({ fulfilled: false, reason: 'missing_metadata' })
  })

  it('falls back to client_reference_id when metadata is missing', async () => {
    mockPlanFindUnique.mockResolvedValue({ id: PLAN_ID })
    const result = await fulfillCheckoutSession(
      paidSession({ metadata: { planId: PLAN_ID } }),
    )
    expect(result.fulfilled).toBe(true)
    expect(mockSubscriptionCreate).toHaveBeenCalled()
  })

  it('ignores sessions whose plan no longer exists', async () => {
    mockPlanFindUnique.mockResolvedValue(null)
    const result = await fulfillCheckoutSession(paidSession())
    expect(result).toEqual({ fulfilled: false, reason: 'plan_not_found' })
    expect(mockSubscriptionCreate).not.toHaveBeenCalled()
  })

  it('creates an active lifetime subscription (no billing period)', async () => {
    const result = await fulfillCheckoutSession(paidSession())
    expect(result).toEqual({ fulfilled: true })
    expect(mockSubscriptionCreate).toHaveBeenCalledWith({
      data: {
        userId: 'db-user',
        planId: PLAN_ID,
        stripeCustomerId: 'cus_1',
        status: 'active',
        currentPeriodStart: null,
        currentPeriodEnd: null,
      },
    })
  })

  it('is idempotent when an active subscription already exists', async () => {
    mockSubscriptionFindFirst.mockResolvedValue({ id: 'sub-existing' })
    const result = await fulfillCheckoutSession(paidSession())
    expect(result).toEqual({ fulfilled: true, reason: 'already_subscribed' })
    expect(mockSubscriptionCreate).not.toHaveBeenCalled()
  })

  it('creates a placeholder user row when the user is unknown', async () => {
    mockUserFindUnique.mockResolvedValue(null)
    mockUserCreate.mockResolvedValue({ id: 'db-user-new', stripeCustomerId: null })

    await fulfillCheckoutSession(paidSession())

    expect(mockUserCreate).toHaveBeenCalledWith({
      data: {
        clerkUserId: CLERK_USER_ID,
        email: `${CLERK_USER_ID}@users.noreply.placeholder`,
        displayName: 'New User',
      },
    })
  })
})

describe('syncUserSubscriptions', () => {
  it('fulfils the given session when it belongs to the user', async () => {
    mockSessionsRetrieve.mockResolvedValue(paidSession())
    const result = await syncUserSubscriptions(CLERK_USER_ID, 'cs_test_1')
    expect(result).toEqual({ synced: 1 })
    expect(mockSubscriptionCreate).toHaveBeenCalledTimes(1)
  })

  it('refuses to fulfil a session belonging to someone else', async () => {
    mockSessionsRetrieve.mockResolvedValue(paidSession({ client_reference_id: 'other-user', metadata: { clerkUserId: 'other-user', planId: PLAN_ID } }))
    const result = await syncUserSubscriptions(CLERK_USER_ID, 'cs_test_1')
    expect(result).toEqual({ synced: 0 })
    expect(mockSubscriptionCreate).not.toHaveBeenCalled()
  })

  it('returns 0 when no session id is given and the user has no Stripe customer', async () => {
    mockUserFindUnique.mockResolvedValue({ stripeCustomerId: null })
    const result = await syncUserSubscriptions(CLERK_USER_ID)
    expect(result).toEqual({ synced: 0 })
    expect(mockSessionsList).not.toHaveBeenCalled()
  })

  it('reconciles paid sessions from Stripe, skipping unpaid ones', async () => {
    mockUserFindUnique.mockResolvedValue(DB_USER)
    mockSessionsList.mockResolvedValue({
      data: [paidSession(), paidSession({ payment_status: 'unpaid' })],
    })
    const result = await syncUserSubscriptions(CLERK_USER_ID)
    expect(result).toEqual({ synced: 1 })
    expect(mockSessionsList).toHaveBeenCalledWith({
      customer: 'cus_1',
      status: 'complete',
      limit: 100,
    })
  })
})