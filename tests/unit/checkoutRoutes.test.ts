import { vi, describe, it, expect, beforeEach } from 'vitest'
import { getAuth } from '@clerk/express'
import app from '../../src/app.js'
import * as checkoutService from '../../src/services/checkoutService.js'
import { request } from '../helpers/api.js'

vi.mock('../../src/services/checkoutService.js', () => ({
    createCheckoutUrl: vi.fn(),
}))

const PLAN_ID = '123e4567-e89b-12d3-a456-426614174000'

describe('POST /plans/:planId/subscribe', () => {
    beforeEach(() => {
        vi.clearAllMocks()
    })

    it('returns 200 with the checkout URL (no success wrapper)', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)
        vi.mocked(checkoutService.createCheckoutUrl).mockResolvedValue({
            checkoutUrl: 'https://checkout.example.com/123e4567-e89b-12d3-a456-426614174000',
        })

        const res = await request(app).post(`/plans/${PLAN_ID}/subscribe`)

        expect(res.status).toBe(200)
        expect(res.body).toEqual({
            checkoutUrl: 'https://checkout.example.com/123e4567-e89b-12d3-a456-426614174000',
        })
        expect(checkoutService.createCheckoutUrl).toHaveBeenCalledWith(PLAN_ID, 'user-123')
    })

    it('returns 422 when the plan is not purchasable online', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)
        vi.mocked(checkoutService.createCheckoutUrl).mockResolvedValue({ notPurchasable: true })

        const res = await request(app).post(`/plans/${PLAN_ID}/subscribe`)

        expect(res.status).toBe(422)
        expect(res.body.success).toBe(false)
        expect(res.body.error).toContain('not available for purchase')
    })

    it('returns 503 when Stripe is not configured', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)
        vi.mocked(checkoutService.createCheckoutUrl).mockResolvedValue({ stripeUnavailable: true })

        const res = await request(app).post(`/plans/${PLAN_ID}/subscribe`)

        expect(res.status).toBe(503)
        expect(res.body.success).toBe(false)
        expect(res.body.error).toBe('Payment service is unavailable')
    })

    it('returns 401 when authenticated but the userId is missing', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: null, isAuthenticated: true } as any)

        const res = await request(app).post(`/plans/${PLAN_ID}/subscribe`)

        expect(res.status).toBe(401)
        expect(checkoutService.createCheckoutUrl).not.toHaveBeenCalled()
    })

    it('returns 401 when the request is not authenticated', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: null, isAuthenticated: false } as any)

        const res = await request(app).post(`/plans/${PLAN_ID}/subscribe`)

        expect(res.status).toBe(401)
        expect(res.body).toEqual({ success: false, error: 'Unauthorized' })
        expect(checkoutService.createCheckoutUrl).not.toHaveBeenCalled()
    })

    it('returns 400 for an invalid plan ID format', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)

        const res = await request(app).post('/plans/not-a-uuid/subscribe')

        expect(res.status).toBe(400)
        expect(res.body).toEqual({ success: false, error: 'Invalid plan ID format' })
        expect(checkoutService.createCheckoutUrl).not.toHaveBeenCalled()
    })

    it('returns 404 when the plan does not exist', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)
        vi.mocked(checkoutService.createCheckoutUrl).mockResolvedValue({ notFound: true })

        const res = await request(app).post(`/plans/${PLAN_ID}/subscribe`)

        expect(res.status).toBe(404)
        expect(res.body).toEqual({ success: false, error: 'Plan not found' })
    })
})