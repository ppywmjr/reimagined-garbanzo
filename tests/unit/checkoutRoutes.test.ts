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
        expect(checkoutService.createCheckoutUrl).toHaveBeenCalledWith(PLAN_ID)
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