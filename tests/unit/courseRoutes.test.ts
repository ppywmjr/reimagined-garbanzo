import { vi, describe, it, expect, beforeEach } from 'vitest'
import type { SessionAuthObject } from '@clerk/express'
import app from '../../src/app.js'
import * as courseService from '../../src/services/courseService.js'
import { request } from '../helpers/api.js'

vi.mock('../../src/services/courseService.js', () => ({
    getAllCourses: vi.fn(),
    getCourseById: vi.fn(),
    getCourseVideos: vi.fn(),
    getCourseVideoById: vi.fn(),
    getPublicCourseVideo: vi.fn(),
    isVideoInCourse: vi.fn(),
    createCourse: vi.fn(),
    patchCourse: vi.fn(),
    getAdminCourseById: vi.fn(),
    getCurrentPlanForCourse: vi.fn(),
}))

vi.mock('../../src/services/userService.js', () => ({
    isSuperAdmin: vi.fn(),
}))

vi.mock('@clerk/express', () => ({
    getAuth: vi.fn(),
    clerkMiddleware: vi.fn(() => async (_req: any, res: any, next: any) => next()),
}))

const { getAuth } = await import('@clerk/express')
const { isSuperAdmin } = await import('../../src/services/userService.js')

const COURSE_ID = '123e4567-e89b-12d3-a456-426614174000'
const VIDEO_ID = '223e4567-e89b-12d3-a456-426614174000'

beforeEach(() => {
    vi.clearAllMocks()
    // Default: an authenticated super admin, so admin-gated routes proceed.
    vi.mocked(getAuth).mockReturnValue({ userId: 'admin-clerk', isAuthenticated: true } as unknown as SessionAuthObject)
    vi.mocked(isSuperAdmin).mockResolvedValue(true)
    vi.mocked(courseService.isVideoInCourse).mockResolvedValue(true)
    // Default: the course exists, is published, and is listed.
    vi.mocked(courseService.getAdminCourseById).mockResolvedValue({ isPublished: true, isUnlisted: false } as any)
})

describe('POST /courses', () => {
    it('creates a course and returns 201 on success', async () => {
        const createdCourse = { id: 'course-uuid', title: 'New Course', description: 'Desc', thumbnail: null, sortOrder: 0, isPublished: false }
        vi.mocked(courseService.createCourse).mockResolvedValue(createdCourse as any)

        const res = await request(app).post('/courses').send({
            title: 'New Course',
            description: 'Desc',
        })

        expect(res.status).toBe(201)
        expect(res.body.success).toBe(true)
        expect(res.body.data.id).toBe('course-uuid')
        expect(res.body.data.title).toBe('New Course')
        expect(res.body.data.description).toBe('Desc')
    })

    it('returns 400 when body validation fails - missing title', async () => {
        const res = await request(app).post('/courses').send({ description: 'No title' })

        expect(res.status).toBe(400)
        expect(res.body.success).toBe(false)
    })

    it('returns 400 when body validation fails - empty title', async () => {
        const res = await request(app).post('/courses').send({ title: '' })

        expect(res.status).toBe(400)
        expect(res.body.success).toBe(false)
    })

    it('returns 400 when body validation fails - title too long', async () => {
        const res = await request(app).post('/courses').send({ title: 'a'.repeat(201) })

        expect(res.status).toBe(400)
        expect(res.body.success).toBe(false)
    })

    it('returns 400 when body validation fails - invalid thumbnail URL', async () => {
        const res = await request(app).post('/courses').send({ title: 'Course', thumbnail: 'not-a-url' })

        expect(res.status).toBe(400)
        expect(res.body.success).toBe(false)
    })

    it('returns 400 when body validation fails - sortOrder is negative', async () => {
        const res = await request(app).post('/courses').send({ title: 'Course', sortOrder: -1 })

        expect(res.status).toBe(400)
        expect(res.body.success).toBe(false)
    })

    it('returns 400 when body validation fails - sortOrder is not an integer', async () => {
        const res = await request(app).post('/courses').send({ title: 'Course', sortOrder: 1.5 })

        expect(res.status).toBe(400)
        expect(res.body.success).toBe(false)
    })

    it('accepts valid isPublished boolean true', async () => {
        const createdCourse = { id: 'course-uuid', title: 'Published Course', description: null, thumbnail: null, sortOrder: 0, isPublished: true, createdAt: new Date(), updatedAt: new Date() }
        vi.mocked(courseService.createCourse).mockResolvedValue(createdCourse as any)

        const res = await request(app).post('/courses').send({
            title: 'Published Course',
            isPublished: true,
        })

        expect(res.status).toBe(201)
        expect(res.body.success).toBe(true)
    })

    it('accepts valid thumbnail URL', async () => {
        const createdCourse = { id: 'course-uuid', title: 'Thumbnail Course', description: null, thumbnail: 'https://example.com/thumb.jpg', sortOrder: 0, isPublished: false, createdAt: new Date(), updatedAt: new Date() }
        vi.mocked(courseService.createCourse).mockResolvedValue(createdCourse as any)

        const res = await request(app).post('/courses').send({
            title: 'Thumbnail Course',
            thumbnail: 'https://example.com/thumb.jpg',
        })

        expect(res.status).toBe(201)
        expect(res.body.success).toBe(true)
    })

    it('accepts sortOrder of 0', async () => {
        const createdCourse = { id: 'course-uuid', title: 'Ordered Course', description: null, thumbnail: null, sortOrder: 0, isPublished: false, createdAt: new Date(), updatedAt: new Date() }
        vi.mocked(courseService.createCourse).mockResolvedValue(createdCourse as any)

        const res = await request(app).post('/courses').send({
            title: 'Ordered Course',
            sortOrder: 0,
        })

        expect(res.status).toBe(201)
    })

    it('accepts sortOrder greater than 0', async () => {
        const createdCourse = { id: 'course-uuid', title: 'Ordered Course', description: null, thumbnail: null, sortOrder: 10, isPublished: false, createdAt: new Date(), updatedAt: new Date() }
        vi.mocked(courseService.createCourse).mockResolvedValue(createdCourse as any)

        const res = await request(app).post('/courses').send({
            title: 'Ordered Course',
            sortOrder: 10,
        })

        expect(res.status).toBe(201)
    })

    it('uses default sortOrder of 0 when not provided', async () => {
        const createdCourse = { id: 'course-uuid', title: 'Default Order Course', description: null, thumbnail: null, sortOrder: 0, isPublished: false, createdAt: new Date(), updatedAt: new Date() }
        vi.mocked(courseService.createCourse).mockResolvedValue(createdCourse as any)

        const res = await request(app).post('/courses').send({
            title: 'Default Order Course',
        })

        expect(res.status).toBe(201)
        expect(res.body.data.sortOrder).toBe(0)
    })

    it('uses default isPublished false when not provided', async () => {
        const createdCourse = { id: 'course-uuid', title: 'Unpublished Course', description: null, thumbnail: null, sortOrder: 0, isPublished: false, createdAt: new Date(), updatedAt: new Date() }
        vi.mocked(courseService.createCourse).mockResolvedValue(createdCourse as any)

        const res = await request(app).post('/courses').send({
            title: 'Unpublished Course',
        })

        expect(res.status).toBe(201)
        expect(res.body.data.isPublished).toBe(false)
        // The default must be applied to the data handed to the service, not
        // just echoed back from the (mocked) stored record
        expect(courseService.createCourse).toHaveBeenCalledWith(
            expect.objectContaining({ isPublished: false }),
        )
    })

    it('accepts isFree true and passes it to the service', async () => {
        const createdCourse = { id: 'course-uuid', title: 'Free Course', description: null, thumbnail: null, sortOrder: 0, isPublished: false, isFree: true, createdAt: new Date(), updatedAt: new Date() }
        vi.mocked(courseService.createCourse).mockResolvedValue(createdCourse as any)

        const res = await request(app).post('/courses').send({
            title: 'Free Course',
            isFree: true,
        })

        expect(res.status).toBe(201)
        expect(courseService.createCourse).toHaveBeenCalledWith(
            expect.objectContaining({ title: 'Free Course', isFree: true }),
        )
    })

    it('defaults isFree to false', async () => {
        const createdCourse = { id: 'course-uuid', title: 'Paid Course', description: null, thumbnail: null, sortOrder: 0, isPublished: false, isFree: false, createdAt: new Date(), updatedAt: new Date() }
        vi.mocked(courseService.createCourse).mockResolvedValue(createdCourse as any)

        await request(app).post('/courses').send({ title: 'Paid Course' })

        expect(courseService.createCourse).toHaveBeenCalledWith(
            expect.objectContaining({ isFree: false }),
        )
    })
})

describe('GET /courses', () => {
    it('returns courses with pagination', async () => {
        const courses = [{ id: 'course-1', title: 'Test Course', description: null, thumbnail: null, sortOrder: 0 }]
        vi.mocked(courseService.getAllCourses).mockResolvedValue({ courses, total: 1 })

        const res = await request(app).get('/courses')

        expect(res.status).toBe(200)
        expect(res.body.success).toBe(true)
        expect(res.body.data).toEqual(courses)
        expect(res.body.pagination).toEqual({
            total: 1,
            limit: expect.any(Number),
            offset: expect.any(Number),
            hasMore: false,
        })
    })

    it('mutates hasMore to true when there are more results', async () => {
        const courses = [{ id: 'course-1', title: 'Test Course', description: null, thumbnail: null, sortOrder: 0 }]
        vi.mocked(courseService.getAllCourses).mockResolvedValue({ courses, total: 10 })

        const res = await request(app).get('/courses')

        expect(res.body.pagination.hasMore).toBe(true)
    })

    it('returns empty array when no courses exist', async () => {
        vi.mocked(courseService.getAllCourses).mockResolvedValue({ courses: [], total: 0 })

        const res = await request(app).get('/courses')

        expect(res.status).toBe(200)
        expect(res.body.data).toEqual([])
        expect(res.body.pagination.total).toBe(0)
        expect(res.body.pagination.hasMore).toBe(false)
    })

    it('supports custom pagination query params', async () => {
        const courses = [{ id: 'course-2', title: 'Second Course', description: null, thumbnail: null, sortOrder: 1 }]
        vi.mocked(courseService.getAllCourses).mockResolvedValue({ courses, total: 100 })

        const res = await request(app).get('/courses?limit=5&offset=10')

        expect(res.status).toBe(200)
        expect(courseService.getAllCourses).toHaveBeenCalledWith(5, 10)
    })
})

describe('GET /courses/:id', () => {
    it('returns the course when found', async () => {
        const course = { id: COURSE_ID, title: 'Test Course', description: 'A test course', thumbnail: null, sortOrder: 0 }
        vi.mocked(courseService.getCourseById).mockResolvedValue(course)

        const res = await request(app).get(`/courses/${COURSE_ID}`)

        expect(res.status).toBe(200)
        expect(res.body.success).toBe(true)
        expect(res.body.data).toEqual(course)
    })

    it('returns 404 when course is not found', async () => {
        vi.mocked(courseService.getCourseById).mockResolvedValue(null)

        const res = await request(app).get(`/courses/${COURSE_ID}`)

        expect(res.status).toBe(404)
        expect(res.body).toEqual({ success: false, error: 'Course not found' })
    })

    it('returns 400 for invalid UUID format', async () => {
        const res = await request(app).get('/courses/not-a-uuid')

        expect(res.status).toBe(400)
        expect(res.body).toEqual({ success: false, error: 'Invalid course ID format' })
    })

    it('handles trailing slash course route', async () => {
        const res = await request(app).get('/courses/')

        expect(res.status).toBe(200)
    })

    it('returns 400 for UUID with extra characters', async () => {
        const res = await request(app).get('/courses/123e4567-e89b-12d3-a456-426614174000-extra')

        expect(res.status).toBe(400)
    })
})

describe('GET /courses/:id/videos', () => {
    it('returns videos with pagination when user is authenticated', async () => {
        const mockAuth = { userId: 'user-123' } as unknown as SessionAuthObject
        vi.mocked(getAuth).mockReturnValue(mockAuth)
        const videos = [
            { id: 'video-1', title: 'Video 1', url: 'https://example.com/video1.mp4', thumbnail: '', watched: true, progressSecs: 60 },
        ]
        vi.mocked(courseService.getCourseVideos).mockResolvedValue({ videos, total: 1 })

        const res = await request(app).get(`/courses/${COURSE_ID}/videos`)

        expect(res.status).toBe(200)
        expect(res.body.success).toBe(true)
        expect(res.body.data).toEqual(videos)
        expect(res.body.pagination).toEqual({
            total: 1,
            limit: expect.any(Number),
            offset: expect.any(Number),
            hasMore: false,
        })
    })

    it('returns videos without auth when no Clerk user', async () => {
        const mockAuth = { userId: null } as unknown as SessionAuthObject
        vi.mocked(getAuth).mockReturnValue(mockAuth)
        const videos = [
            { id: 'video-1', title: 'Video 1', url: 'https://example.com/video1.mp4', thumbnail: '', watched: false, progressSecs: 0 },
        ]
        vi.mocked(courseService.getCourseVideos).mockResolvedValue({ videos, total: 1 })

        const res = await request(app).get(`/courses/${COURSE_ID}/videos`)

        expect(res.status).toBe(200)
        expect(res.body.success).toBe(true)
    })

    it('passes userId null when auth is not available', async () => {
        const mockAuth = { userId: null } as unknown as SessionAuthObject
        vi.mocked(getAuth).mockReturnValue(mockAuth)
        const videos = [{ id: 'video-1', title: 'Video 1', url: '', thumbnail: '', watched: false, progressSecs: 0 }]
        vi.mocked(courseService.getCourseVideos).mockResolvedValue({ videos, total: 1 })

        await request(app).get(`/courses/${COURSE_ID}/videos`)

        expect(courseService.getCourseVideos).toHaveBeenCalledWith(
            COURSE_ID,
            null,
            expect.any(Number),
            expect.any(Number)
        )
    })

    it('passes userId when auth is available', async () => {
        const mockAuth = { userId: 'user-123' } as unknown as SessionAuthObject
        vi.mocked(getAuth).mockReturnValue(mockAuth)
        const videos = [{ id: 'video-1', title: 'Video 1', url: '', thumbnail: '', watched: false, progressSecs: 0 }]
        vi.mocked(courseService.getCourseVideos).mockResolvedValue({ videos, total: 1 })

        await request(app).get(`/courses/${COURSE_ID}/videos`)

        expect(courseService.getCourseVideos).toHaveBeenCalledWith(
            COURSE_ID,
            'user-123',
            expect.any(Number),
            expect.any(Number)
        )
    })

    it('returns hasMore true when there are more videos', async () => {
        const mockAuth = { userId: 'user-123' } as unknown as SessionAuthObject
        vi.mocked(getAuth).mockReturnValue(mockAuth)
        const videos = [{ id: 'video-1', title: 'Video 1', url: '', thumbnail: '', watched: false, progressSecs: 0 }]
        vi.mocked(courseService.getCourseVideos).mockResolvedValue({ videos, total: 10 })

        const res = await request(app).get(`/courses/${COURSE_ID}/videos`)

        expect(res.body.pagination.hasMore).toBe(true)
    })

    it('returns 400 for invalid UUID format', async () => {
        const res = await request(app).get('/courses/not-a-uuid/videos')

        expect(res.status).toBe(400)
        expect(res.body).toEqual({ success: false, error: 'Invalid course ID format' })
    })

    it('supports custom pagination query params', async () => {
        const mockAuth = { userId: 'user-123' } as unknown as SessionAuthObject
        vi.mocked(getAuth).mockReturnValue(mockAuth)
        const videos: Array<{ id: string; title: string; url: string; thumbnail: string; watched: boolean; progressSecs: number; isLocked: boolean }> = []
        vi.mocked(courseService.getCourseVideos).mockResolvedValue({ videos, total: 100 })

        const res = await request(app).get(`/courses/${COURSE_ID}/videos?limit=5&offset=10`)

        expect(res.status).toBe(200)
        expect(courseService.getCourseVideos).toHaveBeenCalledWith(
            COURSE_ID,
            'user-123',
            5,
            10
        )
    })

    it('returns empty videos array when no videos exist', async () => {
        const mockAuth = { userId: 'user-123' } as unknown as SessionAuthObject
        vi.mocked(getAuth).mockReturnValue(mockAuth)
        vi.mocked(courseService.getCourseVideos).mockResolvedValue({ videos: [], total: 0 })

        const res = await request(app).get(`/courses/${COURSE_ID}/videos`)

        expect(res.status).toBe(200)
        expect(res.body.data).toEqual([])
        expect(res.body.pagination.total).toBe(0)
        expect(res.body.pagination.hasMore).toBe(false)
    })

    it('handles multiple videos correctly', async () => {
        const mockAuth = { userId: 'user-123' } as unknown as SessionAuthObject
        vi.mocked(getAuth).mockReturnValue(mockAuth)
        const videos = [
            { id: 'video-1', title: 'Video 1', url: '', thumbnail: '', watched: false, progressSecs: 0 },
            { id: 'video-2', title: 'Video 2', url: '', thumbnail: '', watched: true, progressSecs: 120 },
            { id: 'video-3', title: 'Video 3', url: '', thumbnail: '', watched: false, progressSecs: 30 },
        ]
        vi.mocked(courseService.getCourseVideos).mockResolvedValue({ videos, total: 3 })

        const res = await request(app).get(`/courses/${COURSE_ID}/videos`)

        expect(res.status).toBe(200)
        expect(res.body.data).toHaveLength(3)
    })
})

describe('PATCH /courses/:id', () => {
    it('patches a course and returns the updated course', async () => {
        const updatedCourse = { id: COURSE_ID, title: 'Updated Course', description: 'New desc', thumbnail: null, sortOrder: 0, isPublished: false }
        vi.mocked(courseService.patchCourse).mockResolvedValue(updatedCourse as any)

        const res = await request(app).patch(`/courses/${COURSE_ID}`).send({
            title: 'Updated Course',
            description: 'New desc',
        })

        expect(res.status).toBe(200)
        expect(res.body.success).toBe(true)
        expect(res.body.data.id).toBe(COURSE_ID)
        expect(res.body.data.title).toBe('Updated Course')
        expect(res.body.data.description).toBe('New desc')
    })

    it('returns 400 for invalid UUID format', async () => {
        const res = await request(app).patch('/courses/not-a-uuid').send({ title: 'Updated' })

        expect(res.status).toBe(400)
        expect(res.body).toEqual({ success: false, error: 'Invalid course ID format' })
    })

    it('returns 400 when body validation fails - empty title', async () => {
        const res = await request(app).patch(`/courses/${COURSE_ID}`).send({ title: '' })

        expect(res.status).toBe(400)
        expect(res.body.success).toBe(false)
    })

    it('returns 400 when body validation fails - title too long', async () => {
        const res = await request(app).patch(`/courses/${COURSE_ID}`).send({ title: 'a'.repeat(201) })

        expect(res.status).toBe(400)
        expect(res.body.success).toBe(false)
    })

    it('returns 400 when body validation fails - invalid thumbnail URL', async () => {
        const res = await request(app).patch(`/courses/${COURSE_ID}`).send({ thumbnail: 'not-a-url' })

        expect(res.status).toBe(400)
        expect(res.body.success).toBe(false)
    })

    it('returns 400 when body validation fails - negative sortOrder', async () => {
        const res = await request(app).patch(`/courses/${COURSE_ID}`).send({ sortOrder: -1 })

        expect(res.status).toBe(400)
        expect(res.body.success).toBe(false)
    })

    it('returns 400 when body validation fails - non-integer sortOrder', async () => {
        const res = await request(app).patch(`/courses/${COURSE_ID}`).send({ sortOrder: 1.5 })

        expect(res.status).toBe(400)
        expect(res.body.success).toBe(false)
    })

    it('accepts partial updates - description only', async () => {
        const updatedCourse = { id: COURSE_ID, title: 'Original', description: 'Updated desc', thumbnail: null, sortOrder: 0, isPublished: false, createdAt: new Date(), updatedAt: new Date() }
        vi.mocked(courseService.patchCourse).mockResolvedValue(updatedCourse as any)

        const res = await request(app).patch(`/courses/${COURSE_ID}`).send({
            description: 'Updated desc',
        })

        expect(res.status).toBe(200)
        expect(res.body.success).toBe(true)
    })

    it('accepts partial updates - title only', async () => {
        const updatedCourse = { id: COURSE_ID, title: 'New Title', description: null, thumbnail: null, sortOrder: 0, isPublished: false, createdAt: new Date(), updatedAt: new Date() }
        vi.mocked(courseService.patchCourse).mockResolvedValue(updatedCourse as any)

        const res = await request(app).patch(`/courses/${COURSE_ID}`).send({
            title: 'New Title',
        })

        expect(res.status).toBe(200)
        expect(res.body.success).toBe(true)
    })

    it('accepts isPublished update to true', async () => {
        const updatedCourse = { id: COURSE_ID, title: 'Course', description: null, thumbnail: null, sortOrder: 0, isPublished: true, createdAt: new Date(), updatedAt: new Date() }
        vi.mocked(courseService.patchCourse).mockResolvedValue(updatedCourse as any)

        const res = await request(app).patch(`/courses/${COURSE_ID}`).send({
            isPublished: true,
        })

        expect(res.status).toBe(200)
        expect(res.body.success).toBe(true)
    })

    it('accepts isPublished update to false', async () => {
        const updatedCourse = { id: COURSE_ID, title: 'Course', description: null, thumbnail: null, sortOrder: 0, isPublished: false, createdAt: new Date(), updatedAt: new Date() }
        vi.mocked(courseService.patchCourse).mockResolvedValue(updatedCourse as any)

        const res = await request(app).patch(`/courses/${COURSE_ID}`).send({
            isPublished: false,
        })

        expect(res.status).toBe(200)
        expect(res.body.success).toBe(true)
    })

    it('accepts sortOrder update', async () => {
        const updatedCourse = { id: COURSE_ID, title: 'Course', description: null, thumbnail: null, sortOrder: 5, isPublished: false, createdAt: new Date(), updatedAt: new Date() }
        vi.mocked(courseService.patchCourse).mockResolvedValue(updatedCourse as any)

        const res = await request(app).patch(`/courses/${COURSE_ID}`).send({
            sortOrder: 5,
        })

        expect(res.status).toBe(200)
        expect(res.body.data.sortOrder).toBe(5)
    })

    it('accepts sortOrder of 0', async () => {
        const updatedCourse = { id: COURSE_ID, title: 'Course', description: null, thumbnail: null, sortOrder: 0, isPublished: false, createdAt: new Date(), updatedAt: new Date() }
        vi.mocked(courseService.patchCourse).mockResolvedValue(updatedCourse as any)

        const res = await request(app).patch(`/courses/${COURSE_ID}`).send({
            sortOrder: 0,
        })

        expect(res.status).toBe(200)
    })

    it('accepts thumbnail update', async () => {
        const updatedCourse = { id: COURSE_ID, title: 'Course', description: null, thumbnail: 'https://example.com/new-thumb.jpg', sortOrder: 0, isPublished: false, createdAt: new Date(), updatedAt: new Date() }
        vi.mocked(courseService.patchCourse).mockResolvedValue(updatedCourse as any)

        const res = await request(app).patch(`/courses/${COURSE_ID}`).send({
            thumbnail: 'https://example.com/new-thumb.jpg',
        })

        expect(res.status).toBe(200)
        expect(res.body.data.thumbnail).toBe('https://example.com/new-thumb.jpg')
    })

    it('returns 400 for empty body', async () => {
        const res = await request(app).patch(`/courses/${COURSE_ID}`).send({})

        expect(res.status).toBe(400)
        expect(res.body).toEqual({ success: false, error: 'At least one field is required' })
    })

    it('handles invalid course ID with special characters', async () => {
        const res = await request(app).patch('/courses/%40%23%24').send({ title: 'Test' })

        expect(res.status).toBe(400)
    })
})
describe('admin gating for content management routes', () => {
    it('POST /courses returns 401 when not authenticated', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: null, isAuthenticated: false } as unknown as SessionAuthObject)

        const res = await request(app).post('/courses').send({ title: 'Sneaky Course' })

        expect(res.status).toBe(401)
        expect(courseService.createCourse).not.toHaveBeenCalled()
    })

    it('POST /courses returns 403 when the caller is not a super admin', async () => {
        vi.mocked(isSuperAdmin).mockResolvedValue(false)

        const res = await request(app).post('/courses').send({ title: 'Sneaky Course' })

        expect(res.status).toBe(403)
        expect(res.body).toEqual({ success: false, error: 'Forbidden' })
        expect(courseService.createCourse).not.toHaveBeenCalled()
    })

    it('PATCH /courses/:id returns 401 when not authenticated', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: null, isAuthenticated: false } as unknown as SessionAuthObject)

        const res = await request(app).patch(`/courses/${COURSE_ID}`).send({ title: 'Sneaky' })

        expect(res.status).toBe(401)
        expect(courseService.patchCourse).not.toHaveBeenCalled()
    })

    it('PATCH /courses/:id returns 403 when the caller is not a super admin', async () => {
        vi.mocked(isSuperAdmin).mockResolvedValue(false)

        const res = await request(app).patch(`/courses/${COURSE_ID}`).send({ title: 'Sneaky' })

        expect(res.status).toBe(403)
        expect(courseService.patchCourse).not.toHaveBeenCalled()
    })

    it('GET /courses is not admin-gated', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: null, isAuthenticated: false } as unknown as SessionAuthObject)
        vi.mocked(courseService.getAllCourses).mockResolvedValue({ courses: [], total: 0 })

        const res = await request(app).get('/courses')

        expect(res.status).toBe(200)
    })
})

describe('PATCH /courses/:id isFree and teaserVideoId', () => {
    it('accepts isFree update', async () => {
        const updatedCourse = { id: COURSE_ID, title: 'Course', isFree: true }
        vi.mocked(courseService.patchCourse).mockResolvedValue(updatedCourse as any)

        const res = await request(app).patch(`/courses/${COURSE_ID}`).send({ isFree: true })

        expect(res.status).toBe(200)
        expect(courseService.patchCourse).toHaveBeenCalledWith(COURSE_ID, expect.objectContaining({ isFree: true }))
    })

    it('sets a teaser video that belongs to the course', async () => {
        vi.mocked(courseService.isVideoInCourse).mockResolvedValue(true)
        vi.mocked(courseService.patchCourse).mockResolvedValue({ id: COURSE_ID, teaserVideoId: VIDEO_ID } as any)

        const res = await request(app).patch(`/courses/${COURSE_ID}`).send({ teaserVideoId: VIDEO_ID })

        expect(res.status).toBe(200)
        expect(courseService.isVideoInCourse).toHaveBeenCalledWith(COURSE_ID, VIDEO_ID)
        expect(courseService.patchCourse).toHaveBeenCalledWith(COURSE_ID, expect.objectContaining({ teaserVideoId: VIDEO_ID }))
    })

    it('returns 400 when the teaser video does not belong to the course', async () => {
        vi.mocked(courseService.isVideoInCourse).mockResolvedValue(false)

        const res = await request(app).patch(`/courses/${COURSE_ID}`).send({ teaserVideoId: VIDEO_ID })

        expect(res.status).toBe(400)
        expect(res.body).toEqual({ success: false, error: 'Teaser video must belong to this course' })
        expect(courseService.patchCourse).not.toHaveBeenCalled()
    })

    it('clears the teaser with null without a membership check', async () => {
        vi.mocked(courseService.patchCourse).mockResolvedValue({ id: COURSE_ID, teaserVideoId: null } as any)

        const res = await request(app).patch(`/courses/${COURSE_ID}`).send({ teaserVideoId: null })

        expect(res.status).toBe(200)
        expect(courseService.isVideoInCourse).not.toHaveBeenCalled()
        expect(courseService.patchCourse).toHaveBeenCalledWith(COURSE_ID, expect.objectContaining({ teaserVideoId: null }))
    })

    it('returns 400 for a non-UUID teaserVideoId', async () => {
        const res = await request(app).patch(`/courses/${COURSE_ID}`).send({ teaserVideoId: 'not-a-uuid' })

        expect(res.status).toBe(400)
        expect(courseService.patchCourse).not.toHaveBeenCalled()
    })
})

describe('unlisted courses (direct-link only)', () => {
    it('POST /courses accepts isUnlisted when published', async () => {
        vi.mocked(courseService.createCourse).mockResolvedValue({ id: 'course-uuid', title: 'New Course', isPublished: true, isUnlisted: true } as any)

        const res = await request(app).post('/courses').send({
            title: 'New Course',
            isPublished: true,
            isUnlisted: true,
        })

        expect(res.status).toBe(201)
        expect(courseService.createCourse).toHaveBeenCalledWith(expect.objectContaining({ isUnlisted: true }))
    })

    it('POST /courses rejects isUnlisted without isPublished', async () => {
        const res = await request(app).post('/courses').send({ title: 'New Course', isUnlisted: true })

        expect(res.status).toBe(400)
        expect(res.body).toEqual({ success: false, error: 'An unlisted course must be published' })
        expect(courseService.createCourse).not.toHaveBeenCalled()
    })

    it('PATCH /courses/:id sets isUnlisted on a published course', async () => {
        vi.mocked(courseService.patchCourse).mockResolvedValue({ id: COURSE_ID, isUnlisted: true } as any)

        const res = await request(app).patch(`/courses/${COURSE_ID}`).send({ isUnlisted: true })

        expect(res.status).toBe(200)
        expect(courseService.getAdminCourseById).toHaveBeenCalledWith(COURSE_ID)
        expect(courseService.patchCourse).toHaveBeenCalledWith(COURSE_ID, expect.objectContaining({ isUnlisted: true }))
    })

    it('PATCH /courses/:id rejects unlisting a draft course', async () => {
        vi.mocked(courseService.getAdminCourseById).mockResolvedValue({ isPublished: false, isUnlisted: false } as any)

        const res = await request(app).patch(`/courses/${COURSE_ID}`).send({ isUnlisted: true })

        expect(res.status).toBe(400)
        expect(res.body).toEqual({ success: false, error: 'An unlisted course must be published' })
        expect(courseService.patchCourse).not.toHaveBeenCalled()
    })

    it('PATCH /courses/:id rejects unpublishing a course that is unlisted', async () => {
        vi.mocked(courseService.getAdminCourseById).mockResolvedValue({ isPublished: true, isUnlisted: true } as any)

        const res = await request(app).patch(`/courses/${COURSE_ID}`).send({ isPublished: false })

        expect(res.status).toBe(400)
        expect(res.body).toEqual({ success: false, error: 'An unlisted course must be published' })
        expect(courseService.patchCourse).not.toHaveBeenCalled()
    })

    it('PATCH /courses/:id allows publishing an unlisted course in one call', async () => {
        // Currently unlisted+unpublished is impossible, but unlist→relist while
        // flipping publish in the same patch must not false-positive: the merged
        // state (published + unlisted) is valid.
        vi.mocked(courseService.getAdminCourseById).mockResolvedValue({ isPublished: true, isUnlisted: false } as any)
        vi.mocked(courseService.patchCourse).mockResolvedValue({ id: COURSE_ID, isUnlisted: false } as any)

        const res = await request(app).patch(`/courses/${COURSE_ID}`).send({ isPublished: true, isUnlisted: false })

        expect(res.status).toBe(200)
        expect(courseService.patchCourse).toHaveBeenCalledWith(COURSE_ID, expect.objectContaining({ isUnlisted: false }))
    })

    it('PATCH /courses/:id returns 404 when the course does not exist and a flag is touched', async () => {
        vi.mocked(courseService.getAdminCourseById).mockResolvedValue(null as any)

        const res = await request(app).patch(`/courses/${COURSE_ID}`).send({ isUnlisted: true })

        expect(res.status).toBe(404)
        expect(res.body).toEqual({ success: false, error: 'Course not found' })
        expect(courseService.patchCourse).not.toHaveBeenCalled()
    })

    it('PATCH /courses/:id skips the flag merge check when no flag is touched', async () => {
        vi.mocked(courseService.patchCourse).mockResolvedValue({ id: COURSE_ID, title: 'Renamed' } as any)

        const res = await request(app).patch(`/courses/${COURSE_ID}`).send({ title: 'Renamed' })

        expect(res.status).toBe(200)
        expect(courseService.getAdminCourseById).not.toHaveBeenCalled()
    })
})

describe('GET /courses/:id/videos/:videoId (public)', () => {
    it('returns 200 with the video when it is free to watch', async () => {
        const video = { id: VIDEO_ID, title: 'Free Video', url: 'https://example.com/v1', thumbnail: 'https://example.com/v1.jpg' }
        vi.mocked(courseService.getPublicCourseVideo).mockResolvedValue({ status: 'ok', video })

        const res = await request(app).get(`/courses/${COURSE_ID}/videos/${VIDEO_ID}`)

        expect(res.status).toBe(200)
        expect(res.body).toEqual({ success: true, data: video })
    })

    it('returns 404 when the course or video does not exist', async () => {
        vi.mocked(courseService.getPublicCourseVideo).mockResolvedValue({ status: 'not_found' })

        const res = await request(app).get(`/courses/${COURSE_ID}/videos/${VIDEO_ID}`)

        expect(res.status).toBe(404)
        expect(res.body).toEqual({ success: false, error: 'Video not found' })
    })

    it('returns 403 when the video requires a subscription', async () => {
        vi.mocked(courseService.getPublicCourseVideo).mockResolvedValue({ status: 'forbidden' })

        const res = await request(app).get(`/courses/${COURSE_ID}/videos/${VIDEO_ID}`)

        expect(res.status).toBe(403)
        expect(res.body.success).toBe(false)
        expect(res.body.error).toBe('Video is not available without a subscription')
    })

    it('returns 400 for an invalid course UUID', async () => {
        const res = await request(app).get(`/courses/not-a-uuid/videos/${VIDEO_ID}`)

        expect(res.status).toBe(400)
        expect(res.body).toEqual({ success: false, error: 'Invalid course ID format' })
    })

    it('returns 400 for an invalid video UUID', async () => {
        const res = await request(app).get(`/courses/${COURSE_ID}/videos/not-a-uuid`)

        expect(res.status).toBe(400)
        expect(res.body).toEqual({ success: false, error: 'Invalid video ID format' })
    })
})

describe('GET /courses/:id/videos when the course is missing', () => {
    it('returns 404 when the service finds no published course', async () => {
        const mockAuth = { userId: null } as unknown as SessionAuthObject
        vi.mocked(getAuth).mockReturnValue(mockAuth)
        vi.mocked(courseService.getCourseVideos).mockResolvedValue(null as any)

        const res = await request(app).get(`/courses/${COURSE_ID}/videos`)

        expect(res.status).toBe(404)
        expect(res.body).toEqual({ success: false, error: 'Course not found' })
    })
})

describe('GET /courses/:id/plans/current', () => {
    it('returns the currently-sellable plan', async () => {
        const plan = { id: 'plan-1', name: 'Early Cohort', pricePence: 2500 }
        vi.mocked(courseService.getCurrentPlanForCourse).mockResolvedValue(plan as any)

        const res = await request(app).get(`/courses/${COURSE_ID}/plans/current`)

        expect(res.status).toBe(200)
        expect(res.body).toEqual({ success: true, data: plan })
        expect(courseService.getCurrentPlanForCourse).toHaveBeenCalledWith(COURSE_ID)
    })

    it('returns null data when the course has no active plans', async () => {
        vi.mocked(courseService.getCurrentPlanForCourse).mockResolvedValue(null)

        const res = await request(app).get(`/courses/${COURSE_ID}/plans/current`)

        expect(res.status).toBe(200)
        expect(res.body).toEqual({ success: true, data: null })
    })

    it('returns 404 when the course does not exist', async () => {
        vi.mocked(courseService.getCurrentPlanForCourse).mockResolvedValue(undefined)

        const res = await request(app).get(`/courses/${COURSE_ID}/plans/current`)

        expect(res.status).toBe(404)
        expect(res.body).toEqual({ success: false, error: 'Course not found' })
    })

    it('returns 400 for an invalid course id', async () => {
        const res = await request(app).get('/courses/not-a-uuid/plans/current')

        expect(res.status).toBe(400)
        expect(res.body).toEqual({ success: false, error: 'Invalid course ID format' })
        expect(courseService.getCurrentPlanForCourse).not.toHaveBeenCalled()
    })
})
