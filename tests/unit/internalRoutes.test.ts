import { vi, describe, it, expect, beforeEach } from 'vitest'
import supertest from 'supertest'
import app from '../../src/app.js'
import * as releaseEmailService from '../../src/services/releaseEmailService.js'
import { request } from '../helpers/api.js'

vi.mock('../../src/services/releaseEmailService.js', () => ({
    runReleaseEmails: vi.fn(),
}))

describe('POST /internal/drip/emails', () => {
    beforeEach(() => {
        vi.clearAllMocks()
    })

    it('returns 401 without the internal API key', async () => {
        const res = await supertest(app).post('/internal/drip/emails')

        expect(res.status).toBe(401)
        expect(releaseEmailService.runReleaseEmails).not.toHaveBeenCalled()
    })

    it('runs the drip email pass and returns its result', async () => {
        vi.mocked(releaseEmailService.runReleaseEmails).mockResolvedValue({
            sent: 2,
            failed: 0,
            skipped: 1,
            dryRun: false,
            courses: 1,
            subscriptions: 3,
        })

        const res = await request(app).post('/internal/drip/emails')

        expect(res.status).toBe(200)
        expect(res.body).toEqual({
            success: true,
            data: { sent: 2, failed: 0, skipped: 1, dryRun: false, courses: 1, subscriptions: 3 },
        })
        expect(releaseEmailService.runReleaseEmails).toHaveBeenCalled()
    })

    it('returns 500 when the run fails', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
        vi.mocked(releaseEmailService.runReleaseEmails).mockRejectedValue(new Error('db down'))

        const res = await request(app).post('/internal/drip/emails')

        expect(res.status).toBe(500)
        expect(res.body).toEqual({ success: false, error: 'Drip email run failed' })
        expect(errorSpy).toHaveBeenCalledWith(
            expect.stringContaining('Drip emails'),
            expect.any(Error),
        )
        errorSpy.mockRestore()
    })
})