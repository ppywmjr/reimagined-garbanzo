import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'

vi.mock('../../src/lib/prisma.js', () => ({
  getPrismaClient: vi.fn(),
}))

vi.mock('../../src/lib/stripe.js', () => ({
  getStripeClient: vi.fn(),
  isStripeConfigured: vi.fn(),
}))

import { getPrismaClient } from '../../src/lib/prisma.js'
import { getStripeClient, isStripeConfigured } from '../../src/lib/stripe.js'
import { createCheckoutUrl } from '../../src/services/checkoutService.js'

const PLAN_ID = '123e4567-e89b-12d3-a456-426614174000'
const CLERK_USER_ID = 'user_123'
const PRICE_ID = 'price_test_123'
const CUSTOMER_ID = 'cus_test_123'

const mockPlanFindUnique = vi.fn()
const mockUserFindUnique = vi.fn()
const mockUserUpdate = vi.fn()
const mockCustomersCreate = vi.fn()
const mockCustomersUpdate = vi.fn()
const mockSessionsCreate = vi.fn()

function applyMocks(plan: Record<string, unknown> | null = null) {
  vi.mocked(getPrismaClient).mockReturnValue({
    plan: { findUnique: mockPlanFindUnique },
    user: { findUnique: mockUserFindUnique, update: mockUserUpdate },
  } as any)
  mockPlanFindUnique.mockResolvedValue(plan)
  vi.mocked(isStripeConfigured).mockReturnValue(true)
  vi.mocked(getStripeClient).mockReturnValue({
    customers: { create: mockCustomersCreate, update: mockCustomersUpdate },
    checkout: { sessions: { create: mockSessionsCreate } },
  } as any)
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.DOMAIN = 'https://example.vercel.app'
})

afterEach(() => {
  vi.restoreAllMocks()
  delete process.env.DOMAIN
})

describe('createCheckoutUrl', () => {
  it('returns notFound when the plan does not exist', async () => {
    applyMocks(null)
    const result = await createCheckoutUrl(PLAN_ID, CLERK_USER_ID)
    expect(result).toEqual({ notFound: true })
    expect(mockPlanFindUnique).toHaveBeenCalledWith({
      where: { id: PLAN_ID },
      select: { id: true, isActive: true, stripePriceId: true },
    })
    expect(mockSessionsCreate).not.toHaveBeenCalled()
  })

  it('returns notFound when the plan is inactive', async () => {
    applyMocks({ id: PLAN_ID, isActive: false, stripePriceId: PRICE_ID })
    const result = await createCheckoutUrl(PLAN_ID, CLERK_USER_ID)
    expect(result).toEqual({ notFound: true })
  })

  it('returns notPurchasable when the plan has no Stripe price', async () => {
    applyMocks({ id: PLAN_ID, isActive: true, stripePriceId: null })
    const result = await createCheckoutUrl(PLAN_ID, CLERK_USER_ID)
    expect(result).toEqual({ notPurchasable: true })
    expect(mockSessionsCreate).not.toHaveBeenCalled()
  })

  it('returns stripeUnavailable when Stripe is not configured', async () => {
    applyMocks({ id: PLAN_ID, isActive: true, stripePriceId: PRICE_ID })
    vi.mocked(isStripeConfigured).mockReturnValue(false)
    const result = await createCheckoutUrl(PLAN_ID, CLERK_USER_ID)
    expect(result).toEqual({ stripeUnavailable: true })
    expect(mockSessionsCreate).not.toHaveBeenCalled()
  })

  it('creates a session with the Checkout Studio parameters and returns its URL', async () => {
    applyMocks({ id: PLAN_ID, isActive: true, stripePriceId: PRICE_ID })
    mockUserFindUnique.mockResolvedValue({ id: 'db-user', stripeCustomerId: CUSTOMER_ID, email: 'a@b.c' })
    mockSessionsCreate.mockResolvedValue({ id: 'cs_test_1', url: 'https://checkout.stripe.com/pay/cs_test_1' })

    const result = await createCheckoutUrl(PLAN_ID, CLERK_USER_ID)

    expect(result).toEqual({ checkoutUrl: 'https://checkout.stripe.com/pay/cs_test_1' })
    expect(mockSessionsCreate).toHaveBeenCalledTimes(1)
    const params = mockSessionsCreate.mock.calls[0][0]
    // sample_only values
    expect(params.mode).toBe('payment')
    expect(params.line_items).toEqual([{ price: PRICE_ID, quantity: 1 }])
    expect(params.success_url).toBe('https://example.vercel.app/checkout/success?session_id={CHECKOUT_SESSION_ID}')
    expect(params.cancel_url).toBe('https://example.vercel.app/checkout/cancel')
    expect(params.client_reference_id).toBe(CLERK_USER_ID)
    expect(params.metadata).toEqual({ clerkUserId: CLERK_USER_ID, planId: PLAN_ID })
    expect(params.customer).toBe(CUSTOMER_ID)
    // fixed_by_ui values
    expect(params.billing_address_collection).toBe('auto')
    expect(params.phone_number_collection).toEqual({ enabled: false })
    expect(params.automatic_tax).toEqual({ enabled: false })
    expect(params.allow_promotion_codes).toBe(false)
    expect(params.submit_type).toBe('auto')
    expect(params.integration_identifier).toBe('hosted_web_0001')
    expect(params.origin_context).toBe('web')
    // payment_method_collection is subscription-only and must be absent
    expect(params.payment_method_collection).toBeUndefined()
  })

  it('refreshes the Stripe customer email from the current DB email', async () => {
    applyMocks({ id: PLAN_ID, isActive: true, stripePriceId: PRICE_ID })
    mockUserFindUnique.mockResolvedValue({ id: 'db-user', stripeCustomerId: CUSTOMER_ID, email: 'current@b.c' })
    mockCustomersUpdate.mockResolvedValue({})
    mockSessionsCreate.mockResolvedValue({ id: 'cs_test_email', url: 'https://checkout.stripe.com/pay/cs_test_email' })

    await createCheckoutUrl(PLAN_ID, CLERK_USER_ID)

    // The email travels on the customer record, never alongside `customer`
    expect(mockCustomersUpdate).toHaveBeenCalledWith(CUSTOMER_ID, { email: 'current@b.c' })
    const params = mockSessionsCreate.mock.calls[0][0]
    expect(params.customer).toBe(CUSTOMER_ID)
    expect(params.customer_email).toBeUndefined()
  })

  it('does not touch the customer email for placeholder addresses', async () => {
    applyMocks({ id: PLAN_ID, isActive: true, stripePriceId: PRICE_ID })
    mockUserFindUnique.mockResolvedValue({
      id: 'db-user',
      stripeCustomerId: CUSTOMER_ID,
      email: `${CLERK_USER_ID}@users.noreply.placeholder`,
    })
    mockSessionsCreate.mockResolvedValue({ id: 'cs_test_ph', url: 'https://checkout.stripe.com/pay/cs_test_ph' })

    await createCheckoutUrl(PLAN_ID, CLERK_USER_ID)

    expect(mockCustomersUpdate).not.toHaveBeenCalled()
    expect(mockSessionsCreate.mock.calls[0][0].customer_email).toBeUndefined()
  })

  it('does not update the customer email when the user has none', async () => {
    applyMocks({ id: PLAN_ID, isActive: true, stripePriceId: PRICE_ID })
    mockUserFindUnique.mockResolvedValue({ id: 'db-user', stripeCustomerId: CUSTOMER_ID, email: null })
    mockSessionsCreate.mockResolvedValue({ id: 'cs_test_noemail', url: 'https://checkout.stripe.com/pay/cs_test_noemail' })

    await createCheckoutUrl(PLAN_ID, CLERK_USER_ID)

    expect(mockCustomersUpdate).not.toHaveBeenCalled()
    expect(mockSessionsCreate.mock.calls[0][0].customer_email).toBeUndefined()
  })

  it('creates and persists a Stripe customer when the user has none', async () => {
    applyMocks({ id: PLAN_ID, isActive: true, stripePriceId: PRICE_ID })
    mockUserFindUnique.mockResolvedValue({ id: 'db-user', stripeCustomerId: null, email: 'a@b.c' })
    mockCustomersCreate.mockResolvedValue({ id: 'cus_new' })
    mockUserUpdate.mockResolvedValue({})
    mockSessionsCreate.mockResolvedValue({ id: 'cs_test_2', url: 'https://checkout.stripe.com/pay/cs_test_2' })

    const result = await createCheckoutUrl(PLAN_ID, CLERK_USER_ID)

    expect(result).toEqual({ checkoutUrl: 'https://checkout.stripe.com/pay/cs_test_2' })
    expect(mockUserFindUnique).toHaveBeenCalledWith({ where: { clerkUserId: CLERK_USER_ID } })
    expect(mockCustomersCreate).toHaveBeenCalledWith({
      metadata: { clerkUserId: CLERK_USER_ID },
      email: 'a@b.c',
    })
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: 'db-user' },
      data: { stripeCustomerId: 'cus_new' },
    })
    expect(mockSessionsCreate.mock.calls[0][0].customer).toBe('cus_new')
  })

  it('strips trailing slashes from DOMAIN when building URLs', async () => {
    // Multiple trailing slashes must all be stripped, not just one
    process.env.DOMAIN = 'https://example.vercel.app//'
    applyMocks({ id: PLAN_ID, isActive: true, stripePriceId: PRICE_ID })
    mockUserFindUnique.mockResolvedValue({ id: 'db-user', stripeCustomerId: CUSTOMER_ID, email: 'a@b.c' })
    mockSessionsCreate.mockResolvedValue({ id: 'cs_test_4', url: 'https://checkout.stripe.com/pay/cs_test_4' })

    await createCheckoutUrl(PLAN_ID, CLERK_USER_ID)

    const params = mockSessionsCreate.mock.calls[0][0]
    expect(params.success_url).toBe('https://example.vercel.app/checkout/success?session_id={CHECKOUT_SESSION_ID}')
    expect(params.cancel_url).toBe('https://example.vercel.app/checkout/cancel')
  })

  it('falls back to localhost when DOMAIN is not set', async () => {
    delete process.env.DOMAIN
    applyMocks({ id: PLAN_ID, isActive: true, stripePriceId: PRICE_ID })
    mockUserFindUnique.mockResolvedValue({ id: 'db-user', stripeCustomerId: CUSTOMER_ID, email: 'a@b.c' })
    mockSessionsCreate.mockResolvedValue({ id: 'cs_test_5', url: 'https://checkout.stripe.com/pay/cs_test_5' })

    await createCheckoutUrl(PLAN_ID, CLERK_USER_ID)

    const params = mockSessionsCreate.mock.calls[0][0]
    expect(params.success_url).toBe('http://localhost:3000/checkout/success?session_id={CHECKOUT_SESSION_ID}')
  })

  it('creates a customer without email and without persisting when the user is unknown', async () => {
    applyMocks({ id: PLAN_ID, isActive: true, stripePriceId: PRICE_ID })
    mockUserFindUnique.mockResolvedValue(null)
    mockCustomersCreate.mockResolvedValue({ id: 'cus_new' })
    mockSessionsCreate.mockResolvedValue({ id: 'cs_test_6', url: 'https://checkout.stripe.com/pay/cs_test_6' })

    const result = await createCheckoutUrl(PLAN_ID, CLERK_USER_ID)

    expect(result).toEqual({ checkoutUrl: 'https://checkout.stripe.com/pay/cs_test_6' })
    expect(mockCustomersCreate).toHaveBeenCalledWith({ metadata: { clerkUserId: CLERK_USER_ID } })
    expect(mockUserUpdate).not.toHaveBeenCalled()
  })

  it('throws when Stripe returns a session without a URL', async () => {
    applyMocks({ id: PLAN_ID, isActive: true, stripePriceId: PRICE_ID })
    mockUserFindUnique.mockResolvedValue({ id: 'db-user', stripeCustomerId: CUSTOMER_ID, email: 'a@b.c' })
    mockSessionsCreate.mockResolvedValue({ id: 'cs_test_3', url: null })

    await expect(createCheckoutUrl(PLAN_ID, CLERK_USER_ID)).rejects.toThrow(/no URL/)
  })
})