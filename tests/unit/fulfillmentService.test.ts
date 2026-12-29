import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'

vi.mock('../../src/lib/prisma.js', () => ({
  getPrismaClient: vi.fn(),
}))

vi.mock('../../src/lib/stripe.js', () => ({
  getStripeClient: vi.fn(),
}))

import { getPrismaClient } from '../../src/lib/prisma.js'
import { getStripeClient } from '../../src/lib/stripe.js'
import { fulfillCheckoutSession, syncUserSubscriptions, computeCohortStart } from '../../src/services/fulfillmentService.js'
import type Stripe from 'stripe'

const CLERK_USER_ID = 'user_123'
const PLAN_ID = 'plan-uuid'
// Deliberately different from the session's customer id so tests can prove
// which one wins when populating the subscription row
const DB_USER = { id: 'db-user', stripeCustomerId: 'cus_db' }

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
  // Default: a plain instant-release plan (no drip cohort).
  mockPlanFindUnique.mockResolvedValue({
    id: PLAN_ID,
    releaseMode: 'instant',
    cohortMode: null,
    cohortStartDate: null,
  })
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

  it('ignores sessions missing only the plan id', async () => {
    const result = await fulfillCheckoutSession(
      paidSession({ metadata: { clerkUserId: CLERK_USER_ID } }),
    )
    expect(result).toEqual({ fulfilled: false, reason: 'missing_metadata' })
    expect(mockSubscriptionCreate).not.toHaveBeenCalled()
  })

  it('ignores sessions missing only the clerk user id', async () => {
    const result = await fulfillCheckoutSession(
      paidSession({ metadata: { planId: PLAN_ID }, client_reference_id: null }),
    )
    expect(result).toEqual({ fulfilled: false, reason: 'missing_metadata' })
    expect(mockSubscriptionCreate).not.toHaveBeenCalled()
  })

  it('falls back to client_reference_id when metadata is entirely absent', async () => {
    const result = await fulfillCheckoutSession(
      paidSession({ metadata: undefined, client_reference_id: CLERK_USER_ID }),
    )
    // planId is also missing from metadata, so this must not fulfil
    expect(result).toEqual({ fulfilled: false, reason: 'missing_metadata' })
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
    expect(mockUserFindUnique).toHaveBeenCalledWith({ where: { clerkUserId: CLERK_USER_ID } })
    expect(mockPlanFindUnique).toHaveBeenCalledWith({
      where: { id: PLAN_ID },
      select: { id: true, releaseMode: true, cohortMode: true, cohortStartDate: true },
    })
    expect(mockSubscriptionFindFirst).toHaveBeenCalledWith({
      where: expect.objectContaining({ planId: PLAN_ID }),
    })
    expect(mockSubscriptionCreate).toHaveBeenCalledWith({
      data: {
        userId: 'db-user',
        planId: PLAN_ID,
        stripeCustomerId: 'cus_1',
        status: 'active',
        currentPeriodStart: null,
        currentPeriodEnd: null,
        cohortStartDate: null,
      },
    })
  })

  it('stamps the fixed cohort start for a fixed_date drip plan', async () => {
    const cohortStart = new Date('2027-01-18T00:00:00.000Z')
    mockPlanFindUnique.mockResolvedValue({
      id: PLAN_ID,
      releaseMode: 'daily_drip',
      cohortMode: 'fixed_date',
      cohortStartDate: cohortStart,
    })

    const result = await fulfillCheckoutSession(paidSession())

    expect(result).toEqual({ fulfilled: true })
    expect(mockSubscriptionCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ cohortStartDate: cohortStart }),
    })
  })

  it('stamps London midnight of the purchase day for a purchase_date drip plan', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2027-03-15T14:30:00Z'))
    mockPlanFindUnique.mockResolvedValue({
      id: PLAN_ID,
      releaseMode: 'daily_drip',
      cohortMode: 'purchase_date',
      cohortStartDate: null,
    })

    const result = await fulfillCheckoutSession(paidSession())

    expect(result).toEqual({ fulfilled: true })
    expect(mockSubscriptionCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        // London midnight on 2027-03-15 (GMT in March before the last Sunday)
        cohortStartDate: new Date('2027-03-15T00:00:00.000Z'),
      }),
    })
    vi.useRealTimers()
  })

  it('does not stamp a cohort for a daily_drip plan without a usable cohort mode', async () => {
    mockPlanFindUnique.mockResolvedValue({
      id: PLAN_ID,
      releaseMode: 'daily_drip',
      cohortMode: null,
      cohortStartDate: null,
    })

    const result = await fulfillCheckoutSession(paidSession())

    expect(result).toEqual({ fulfilled: true })
    expect(mockSubscriptionCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ cohortStartDate: null }),
    })
  })

  it('uses the user\'s stored Stripe customer when the session has no string customer', async () => {
    const result = await fulfillCheckoutSession(paidSession({ customer: { id: 'cus_obj' } }))

    expect(result).toEqual({ fulfilled: true })
    expect(mockSubscriptionCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ stripeCustomerId: 'cus_db' }),
      }),
    )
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
    expect(mockUserFindUnique).toHaveBeenCalledWith({
      where: { clerkUserId: CLERK_USER_ID },
      select: { stripeCustomerId: true },
    })
    expect(mockSessionsList).not.toHaveBeenCalled()
  })

  it('returns 0 when the user row does not exist at all', async () => {
    mockUserFindUnique.mockResolvedValue(null)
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
      customer: 'cus_db',
      status: 'complete',
      limit: 100,
    })
  })

  it('does not count already-subscribed sessions in the synced total', async () => {
    mockUserFindUnique.mockResolvedValue(DB_USER)
    mockSubscriptionFindFirst.mockResolvedValue({ id: 'sub-existing' })
    mockSessionsList.mockResolvedValue({ data: [paidSession()] })

    const result = await syncUserSubscriptions(CLERK_USER_ID)

    expect(result).toEqual({ synced: 0 })
    expect(mockSubscriptionCreate).not.toHaveBeenCalled()
  })

  it('falls back to client_reference_id for the ownership check when metadata lacks the user id', async () => {
    mockSessionsRetrieve.mockResolvedValue(
      paidSession({ metadata: { planId: PLAN_ID }, client_reference_id: CLERK_USER_ID }),
    )
    const result = await syncUserSubscriptions(CLERK_USER_ID, 'cs_test_1')
    // ownership resolved via client_reference_id, so fulfilment proceeds
    expect(result).toEqual({ synced: 1 })
    expect(mockSubscriptionCreate).toHaveBeenCalledTimes(1)
  })

  it('resolves the owner via client_reference_id when metadata is entirely absent', async () => {
    // session.metadata is undefined — the ownership check must not throw on
    // metadata.clerkUserId and fall back to client_reference_id instead.
    mockSessionsRetrieve.mockResolvedValue(
      paidSession({ metadata: undefined, client_reference_id: CLERK_USER_ID }),
    )
    const result = await syncUserSubscriptions(CLERK_USER_ID, 'cs_test_1')
    // Ownership matched, but fulfilment stops at missing plan metadata
    expect(result).toEqual({ synced: 0 })
    expect(mockSessionsRetrieve).toHaveBeenCalledWith('cs_test_1')
  })

  it('refuses when metadata lacks the user id and client_reference_id belongs to someone else', async () => {
    mockSessionsRetrieve.mockResolvedValue(
      paidSession({ metadata: { planId: PLAN_ID }, client_reference_id: 'other-user' }),
    )
    const result = await syncUserSubscriptions(CLERK_USER_ID, 'cs_test_1')
    expect(result).toEqual({ synced: 0 })
    expect(mockSubscriptionCreate).not.toHaveBeenCalled()
  })
})

describe('computeCohortStart', () => {
  const now = new Date('2027-03-15T14:30:00Z')

  it('returns null for instant-release plans', () => {
    expect(
      computeCohortStart({ releaseMode: 'instant', cohortMode: null, cohortStartDate: null }, now),
    ).toBeNull()
  })

  it('ignores cohort config on instant-release plans even when set', () => {
    const date = new Date('2027-01-18T00:00:00.000Z')
    expect(
      computeCohortStart({ releaseMode: 'instant', cohortMode: 'fixed_date', cohortStartDate: date }, now),
    ).toBeNull()
  })

  it('returns the pinned date for fixed_date drip plans', () => {
    const date = new Date('2027-01-18T00:00:00.000Z')
    expect(
      computeCohortStart({ releaseMode: 'daily_drip', cohortMode: 'fixed_date', cohortStartDate: date }, now),
    ).toBe(date)
  })

  it('returns London midnight of the purchase day for purchase_date plans', () => {
    // 2027-03-15 is GMT in London (BST starts the last Sunday of March).
    expect(
      computeCohortStart({ releaseMode: 'daily_drip', cohortMode: 'purchase_date', cohortStartDate: null }, now),
    ).toEqual(new Date('2027-03-15T00:00:00.000Z'))
  })

  it('returns null for drip plans without a usable cohort mode', () => {
    expect(
      computeCohortStart({ releaseMode: 'daily_drip', cohortMode: null, cohortStartDate: null }, now),
    ).toBeNull()
  })
})