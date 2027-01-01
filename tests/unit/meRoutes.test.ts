import { vi, describe, it, expect, beforeEach } from 'vitest'
import { getAuth } from '@clerk/express'
import supertest from 'supertest'
import app from '../../src/app.js'
import * as courseService from '../../src/services/courseService.js'
import * as userCoursesService from '../../src/services/userCoursesService.js'
import * as userVideoService from '../../src/services/userVideoService.js'
import * as userSubscriptionService from '../../src/services/userSubscriptionService.js'
import { request } from '../helpers/api.js'

vi.mock('../../src/services/courseService.js', () => ({
    getCourseVideos: vi.fn(),
    getCourseVideoById: vi.fn(),
}))

vi.mock('../../src/services/userCoursesService.js', () => ({
    getUserCourses: vi.fn(),
    userHasAccessToCourse: vi.fn(),
}))

vi.mock('../../src/services/userVideoService.js', () => ({
    upsertVideoProgress: vi.fn(),
    isVideoReleasedForUser: vi.fn(),
}))

vi.mock('../../src/services/userService.js', () => ({
    getUserProfile: vi.fn(),
    getProfileByClerkUserId: vi.fn(),
}))

vi.mock('../../src/services/planService.js', () => ({
    getPlanById: vi.fn(),
}))

vi.mock('../../src/services/userSubscriptionService.js', () => ({
    createUserSubscription: vi.fn(),
}))

vi.mock('../../src/services/fulfillmentService.js', () => ({
    syncUserSubscriptions: vi.fn(),
}))

import * as fulfillmentService from '../../src/services/fulfillmentService.js'

const COURSE_ID = '123e4567-e89b-12d3-a456-426614174000'
const VIDEO_ID = '987fcdeb-51a2-43d6-be46-716614174001'

describe('POST /me/subscriptions/sync', () => {
    const SESSION_ID = 'cs_test_123'

    beforeEach(() => {
        vi.clearAllMocks()
    })

    it('returns 401 when the request is not authenticated', async () => {
        vi.mocked(getAuth).mockReturnValueOnce({ userId: null, isAuthenticated: false } as any)

        const res = await request(app).post('/me/subscriptions/sync').send({})

        expect(res.status).toBe(401)
        expect(res.body).toEqual({ success: false, error: 'Unauthorized' })
        expect(fulfillmentService.syncUserSubscriptions).not.toHaveBeenCalled()
    })

    it('reconciles with the given session id and returns the synced count', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)
        vi.mocked(fulfillmentService.syncUserSubscriptions).mockResolvedValue({ synced: 1 })

        const res = await request(app)
            .post('/me/subscriptions/sync')
            .send({ session_id: SESSION_ID })

        expect(res.status).toBe(200)
        expect(res.body).toEqual({ success: true, data: { synced: 1 } })
        expect(fulfillmentService.syncUserSubscriptions).toHaveBeenCalledWith('user-123', SESSION_ID)
    })

    it('reconciles without a session id when the body is empty', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)
        vi.mocked(fulfillmentService.syncUserSubscriptions).mockResolvedValue({ synced: 0 })

        const res = await request(app).post('/me/subscriptions/sync').send({})

        expect(res.status).toBe(200)
        expect(res.body).toEqual({ success: true, data: { synced: 0 } })
        expect(fulfillmentService.syncUserSubscriptions).toHaveBeenCalledWith('user-123', undefined)
    })

    it('accepts a request with no body at all', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)
        vi.mocked(fulfillmentService.syncUserSubscriptions).mockResolvedValue({ synced: 0 })

        const res = await request(app).post('/me/subscriptions/sync')

        expect(res.status).toBe(200)
        expect(res.body.success).toBe(true)
    })

    it('returns 400 for an invalid session_id type', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)

        const res = await request(app).post('/me/subscriptions/sync').send({ session_id: 123 })

        expect(res.status).toBe(400)
        expect(res.body).toEqual({ success: false, error: 'Invalid request body' })
        expect(fulfillmentService.syncUserSubscriptions).not.toHaveBeenCalled()
    })

    it('returns 400 for an empty session_id', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)

        const res = await request(app).post('/me/subscriptions/sync').send({ session_id: '' })

        expect(res.status).toBe(400)
        expect(fulfillmentService.syncUserSubscriptions).not.toHaveBeenCalled()
    })

    it('returns 502 when reconciliation fails', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)
        vi.mocked(fulfillmentService.syncUserSubscriptions).mockRejectedValue(new Error('stripe down'))
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

        const res = await request(app).post('/me/subscriptions/sync').send({ session_id: SESSION_ID })

        expect(res.status).toBe(502)
        expect(res.body).toEqual({ success: false, error: 'Could not verify your payment with Stripe' })
        expect(errSpy).toHaveBeenCalledWith(
            '[Sync] failed to reconcile subscriptions:',
            expect.any(Error),
        )
        errSpy.mockRestore()
    })
})

describe('router scoping', () => {
    it('does not intercept non-/me routes with the auth middleware', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: null, isAuthenticated: false } as any)

        // An unknown path falls through to Express' default 404. If the /me
        // auth middleware were mounted on '' instead of '/me' it would
        // short-circuit this request with a 401.
        const res = await request(app).get('/definitely-not-a-known-route')

        expect(res.status).toBe(404)
    })
})

describe('meRoutes /me auth middleware', () => {
    it('returns 401 when the request is not authenticated', async () => {
        vi.mocked(getAuth).mockReturnValueOnce({ userId: null, isAuthenticated: false } as any)

        const res = await request(app).get('/me/courses')

        expect(res.status).toBe(401)
        expect(res.body).toEqual({ success: false, error: 'Unauthorized' })
    })

    it('returns 401 when authenticated but userId is missing', async () => {
        vi.mocked(getAuth).mockReturnValueOnce({ userId: null, isAuthenticated: true } as any)

        const res = await request(app).get('/me/courses')

        expect(res.status).toBe(401)
        expect(res.body).toEqual({ success: false, error: 'Unauthorized' })
    })
})

describe('GET /me/courses', () => {
    it('returns user courses with pagination', async () => {
        const courses = [{ id: 'course-1', name: 'Test Course' }]
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)
        vi.mocked(userCoursesService.getUserCourses).mockResolvedValue({ courses, total: 1 })

        const res = await request(app).get('/me/courses')

        expect(res.status).toBe(200)
        expect(res.body.success).toBe(true)
        expect(res.body.data).toEqual(courses)
        expect(res.body.pagination).toEqual({
            total: 1,
            limit: expect.any(Number),
            offset: expect.any(Number),
            hasMore: false,
        })
        expect(userCoursesService.getUserCourses).toHaveBeenCalledWith('user-123', expect.any(Number), expect.any(Number))
    })

    it('mutates hasMore to true when there are more results', async () => {
        const courses = [{ id: 'course-1', name: 'Test Course' }]
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)
        vi.mocked(userCoursesService.getUserCourses).mockResolvedValue({ courses, total: 10 })

        const res = await request(app).get('/me/courses')

        expect(res.body.pagination.hasMore).toBe(true)
    })

    it('hasMore is true when there are more videos', async () => {
        const videos = [{ id: 'video-1', title: 'Test Video' }]
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)
        vi.mocked(userCoursesService.userHasAccessToCourse).mockResolvedValue(true)
        vi.mocked(courseService.getCourseVideos).mockResolvedValue({ videos, total: 10 })

        const res = await request(app).get(`/me/courses/${COURSE_ID}/videos`)

        expect(res.body.pagination.hasMore).toBe(true)
    })
})

describe('GET /me/courses/:id/videos', () => {
    it('returns 400 for invalid course ID', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)

        const res = await request(app).get('/me/courses/not-a-uuid/videos')

        expect(res.status).toBe(400)
        expect(res.body).toEqual({ success: false, error: 'Invalid course ID format' })
    })

    it('returns 401 when user does not have access', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)
        vi.mocked(userCoursesService.userHasAccessToCourse).mockResolvedValue(false)

        const res = await request(app).get(`/me/courses/${COURSE_ID}/videos`)

        expect(res.status).toBe(401)
        expect(res.body).toEqual({ success: false, error: 'Unauthorized' })
    })

    it('returns videos when user has access', async () => {
        const videos = [{ id: 'video-1', title: 'Test Video' }]
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)
        vi.mocked(userCoursesService.userHasAccessToCourse).mockResolvedValue(true)
        vi.mocked(courseService.getCourseVideos).mockResolvedValue({ videos, total: 1 })

        const res = await request(app).get(`/me/courses/${COURSE_ID}/videos`)

        expect(res.status).toBe(200)
        expect(res.body.success).toBe(true)
        expect(res.body.data).toEqual(videos)
        expect(res.body.pagination.hasMore).toBe(false)
        expect(userCoursesService.userHasAccessToCourse).toHaveBeenCalledWith('user-123', COURSE_ID)
        expect(courseService.getCourseVideos).toHaveBeenCalledWith(COURSE_ID, 'user-123', expect.any(Number), expect.any(Number))
    })

    it('returns 404 when the course no longer exists', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)
        vi.mocked(userCoursesService.userHasAccessToCourse).mockResolvedValue(true)
        vi.mocked(courseService.getCourseVideos).mockResolvedValue(null as any)

        const res = await request(app).get(`/me/courses/${COURSE_ID}/videos`)

        expect(res.status).toBe(404)
        expect(res.body).toEqual({ success: false, error: 'Course not found' })
    })
})

describe('GET /me/courses/:id/videos/:videoId', () => {
    beforeEach(() => {
        vi.clearAllMocks()
    })

    it('returns 400 for invalid course ID', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)

        const res = await request(app).get('/me/courses/not-a-uuid/videos/' + VIDEO_ID)

        expect(res.status).toBe(400)
        expect(res.body).toEqual({ success: false, error: 'Invalid course ID format' })
    })

    it('returns 400 for invalid video ID', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)

        const res = await request(app).get(`/me/courses/${COURSE_ID}/videos/not-a-uuid`)

        expect(res.status).toBe(400)
        expect(res.body).toEqual({ success: false, error: 'Invalid video ID format' })
    })

    it('returns 401 when user does not have access', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)
        vi.mocked(userCoursesService.userHasAccessToCourse).mockResolvedValue(false)

        const res = await request(app).get(`/me/courses/${COURSE_ID}/videos/${VIDEO_ID}`)

        expect(res.status).toBe(401)
        expect(res.body).toEqual({ success: false, error: 'Unauthorized' })
    })

    it('returns 404 when video is not found', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)
        vi.mocked(userCoursesService.userHasAccessToCourse).mockResolvedValue(true)
        vi.mocked(userVideoService.isVideoReleasedForUser).mockResolvedValue(true)
        vi.mocked(courseService.getCourseVideoById).mockResolvedValue(null)

        const res = await request(app).get(`/me/courses/${COURSE_ID}/videos/${VIDEO_ID}`)

        expect(res.status).toBe(404)
        expect(res.body).toEqual({ success: false, error: 'Video not found' })
    })

    it('returns 403 when the video has not been released for the user\'s cohort', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)
        vi.mocked(userCoursesService.userHasAccessToCourse).mockResolvedValue(true)
        vi.mocked(courseService.getCourseVideoById).mockResolvedValue({ id: VIDEO_ID, title: 'Test Video' })
        vi.mocked(userVideoService.isVideoReleasedForUser).mockResolvedValue(false)

        const res = await request(app).get(`/me/courses/${COURSE_ID}/videos/${VIDEO_ID}`)

        expect(res.status).toBe(403)
        expect(res.body).toEqual({ success: false, error: 'Video not released yet' })
        expect(userVideoService.isVideoReleasedForUser).toHaveBeenCalledWith(
            'user-123',
            COURSE_ID,
            VIDEO_ID,
        )
    })

    it('returns the video when found', async () => {
        const video = { id: VIDEO_ID, title: 'Test Video' }
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)
        vi.mocked(userCoursesService.userHasAccessToCourse).mockResolvedValue(true)
        vi.mocked(userVideoService.isVideoReleasedForUser).mockResolvedValue(true)
        vi.mocked(courseService.getCourseVideoById).mockResolvedValue(video)

        const res = await request(app).get(`/me/courses/${COURSE_ID}/videos/${VIDEO_ID}`)

        expect(res.status).toBe(200)
        expect(res.body.success).toBe(true)
        expect(res.body.data).toEqual(video)
    })
})

describe('POST /me/courses/:id/videos/:videoId/progress', () => {
    it('returns 400 for invalid course ID', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)

        const res = await request(app).post('/me/courses/not-a-uuid/videos/' + VIDEO_ID + '/progress').send({ watched: true })

        expect(res.status).toBe(400)
        expect(res.body).toEqual({ success: false, error: 'Invalid course ID format' })
    })

    it('returns 400 for invalid video ID', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)

        const res = await request(app).post(`/me/courses/${COURSE_ID}/videos/not-a-uuid/progress`).send({ watched: true })

        expect(res.status).toBe(400)
        expect(res.body).toEqual({ success: false, error: 'Invalid video ID format' })
    })

    it('returns 400 when body validation fails', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)

        const res = await request(app).post(`/me/courses/${COURSE_ID}/videos/${VIDEO_ID}/progress`).send({ watched: 'not-a-boolean' })

        expect(res.status).toBe(400)
        expect(res.body.success).toBe(false)
        // The Zod issue message is surfaced, not the generic fallback
        expect(res.body.error).toContain('boolean')
        expect(res.body.error).not.toBe('Invalid request body')
    })

    it('returns 400 with the refine message when neither watched nor progressSecs is provided', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)

        const res = await request(app).post(`/me/courses/${COURSE_ID}/videos/${VIDEO_ID}/progress`).send({})

        expect(res.status).toBe(400)
        expect(res.body).toEqual({
            success: false,
            error: 'At least one of watched or progressSecs must be provided',
        })
    })

    it('accepts progressSecs alone (without watched)', async () => {
        const progress = { id: 'progress-2', watched: false, progressSecs: 30 }
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)
        vi.mocked(userCoursesService.userHasAccessToCourse).mockResolvedValue(true)
        vi.mocked(userVideoService.upsertVideoProgress).mockResolvedValue(progress)

        const res = await request(app).post(`/me/courses/${COURSE_ID}/videos/${VIDEO_ID}/progress`).send({ progressSecs: 30 })

        expect(res.status).toBe(204)
        expect(userVideoService.upsertVideoProgress).toHaveBeenCalledWith(
            'user-123',
            COURSE_ID,
            VIDEO_ID,
            { progressSecs: 30 },
        )
    })

    it('returns 400 for a negative progressSecs', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)

        const res = await request(app).post(`/me/courses/${COURSE_ID}/videos/${VIDEO_ID}/progress`).send({ progressSecs: -5 })

        expect(res.status).toBe(400)
        expect(res.body.success).toBe(false)
    })

    it('returns 401 when user does not have access', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)
        vi.mocked(userCoursesService.userHasAccessToCourse).mockResolvedValue(false)

        const res = await request(app).post(`/me/courses/${COURSE_ID}/videos/${VIDEO_ID}/progress`).send({ watched: true })

        expect(res.status).toBe(401)
        expect(res.body).toEqual({ success: false, error: 'Unauthorized' })
    })

    it('returns 404 when progress is not found', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)
        vi.mocked(userCoursesService.userHasAccessToCourse).mockResolvedValue(true)
        vi.mocked(userVideoService.upsertVideoProgress).mockResolvedValue(null)

        const res = await request(app).post(`/me/courses/${COURSE_ID}/videos/${VIDEO_ID}/progress`).send({ watched: true })

        expect(res.status).toBe(404)
        expect(res.body).toEqual({ success: false, error: 'Video not found' })
    })

    it('returns 204 No Content on success', async () => {
        const progress = { id: 'progress-1', watched: true, progressSecs: 60 }
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)
        vi.mocked(userCoursesService.userHasAccessToCourse).mockResolvedValue(true)
        vi.mocked(userVideoService.upsertVideoProgress).mockResolvedValue(progress)

        const res = await request(app).post(`/me/courses/${COURSE_ID}/videos/${VIDEO_ID}/progress`).send({ watched: true })

        expect(res.status).toBe(204)
        expect(res.body).toEqual({})
    })
})

describe('POST /me/subscriptions', () => {
    it('returns 201 with success true when activation succeeds', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)
        vi.mocked(userSubscriptionService.createUserSubscription).mockResolvedValue({ success: true })

        const res = await request(app).post('/me/subscriptions').send({ activationCode: 'BDL-2024-XK9P' })

        expect(res.status).toBe(201)
        expect(res.body).toEqual({ success: true })
        expect(userSubscriptionService.createUserSubscription).toHaveBeenCalledWith('user-123', 'BDL-2024-XK9P')
    })

    it('forwards the 400 status for an invalid activation code', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)
        vi.mocked(userSubscriptionService.createUserSubscription).mockResolvedValue({
            success: false,
            status: 400,
            error: 'Invalid code',
        })

        const res = await request(app).post('/me/subscriptions').send({ activationCode: 'INVALID-CODE' })

        expect(res.status).toBe(400)
        expect(res.body).toEqual({ success: false, error: 'Invalid code' })
    })

    it('forwards the 409 status when already subscribed', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)
        vi.mocked(userSubscriptionService.createUserSubscription).mockResolvedValue({
            success: false,
            status: 409,
            error: 'You already have a subscription to this plan',
        })

        const res = await request(app).post('/me/subscriptions').send({ activationCode: 'BDL-2024-XK9P' })

        expect(res.status).toBe(409)
        expect(res.body).toEqual({ success: false, error: 'You already have a subscription to this plan' })
    })

    it('returns 400 when activationCode is missing', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)

        const res = await request(app).post('/me/subscriptions').send({})

        expect(res.status).toBe(400)
        expect(res.body.success).toBe(false)
    })
})

describe('GET /me', () => {
    beforeEach(() => {
        vi.clearAllMocks()
    })

    it('returns 401 when the request is not authenticated', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: null, isAuthenticated: false } as any)

        const res = await request(app).get('/me')
        expect(res.status).toBe(401)
    })

    it('returns the profile with the superAdmin flag', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-123', isAuthenticated: true } as any)
        const userService = await import('../../src/services/userService.js')
        vi.mocked(userService.getProfileByClerkUserId).mockResolvedValue({
            id: 'local-1',
            email: 'admin@test.com',
            displayName: null,
            superAdmin: true,
        } as any)

        const res = await request(app).get('/me')

        expect(res.status).toBe(200)
        expect(userService.getProfileByClerkUserId).toHaveBeenCalledWith('user-123')
        expect(res.body.success).toBe(true)
        expect(res.body.data).toMatchObject({ email: 'admin@test.com', superAdmin: true })
    })

    it('returns 404 when the Clerk user has no local row', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: 'user-unknown', isAuthenticated: true } as any)
        const userService = await import('../../src/services/userService.js')
        vi.mocked(userService.getProfileByClerkUserId).mockResolvedValue(null)

        const res = await request(app).get('/me')

        expect(res.status).toBe(404)
        expect(res.body).toEqual({ success: false, error: 'User not found' })
    })
})

