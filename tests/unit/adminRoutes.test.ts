import { vi, describe, it, expect, beforeEach } from 'vitest'
import type { SessionAuthObject } from '@clerk/express'
import app from '../../src/app.js'
import * as courseService from '../../src/services/courseService.js'
import * as videoService from '../../src/services/videoService.js'
import * as userService from '../../src/services/userService.js'
import { request } from '../helpers/api.js'

vi.mock('../../src/services/courseService.js', () => ({
    getAdminCourses: vi.fn(),
    getAdminCourseById: vi.fn(),
    patchCourse: vi.fn(),
    createCourse: vi.fn(),
    isVideoInCourse: vi.fn(),
}))

vi.mock('../../src/services/videoService.js', () => ({
    createVideo: vi.fn(),
    updateVideo: vi.fn(),
    searchVideos: vi.fn(),
    getCourseVideosAdmin: vi.fn(),
    addVideoToCourse: vi.fn(),
    createAndAttachVideo: vi.fn(),
    removeVideoFromCourse: vi.fn(),
    reorderCourseVideos: vi.fn(),
    setCourseTeaser: vi.fn(),
}))

vi.mock('../../src/services/userService.js', () => ({
    isSuperAdmin: vi.fn(),
    getProfileByClerkUserId: vi.fn(),
}))

vi.mock('@clerk/express', () => ({
    getAuth: vi.fn(),
    clerkMiddleware: vi.fn(() => async (_req: any, res: any, next: any) => next()),
}))

const { getAuth } = await import('@clerk/express')
const { isSuperAdmin } = await import('../../src/services/userService.js')

const COURSE_ID = '123e4567-e89b-12d3-a456-426614174000'
const VIDEO_ID = '223e4567-e89b-12d3-a456-426614174000'
const OTHER_VIDEO_ID = '323e4567-e89b-12d3-a456-426614174000'

beforeEach(() => {
    vi.clearAllMocks()
    // Default: an authenticated super admin, so the /admin gate proceeds.
    vi.mocked(getAuth).mockReturnValue({ userId: 'admin-clerk', isAuthenticated: true } as unknown as SessionAuthObject)
    vi.mocked(isSuperAdmin).mockResolvedValue(true)
})

/** Asserts the standard failure envelope, including the exact message —
 *  mutation testing kills StringLiteral/ObjectLiteral mutants only when the
 *  body is asserted, not just the status. */
function expectError(res: { status: number; body: any }, status: number, error: string) {
    expect(res.status).toBe(status)
    expect(res.body).toEqual({ success: false, error })
}

describe('admin gating (requireAdmin at mount)', () => {
    it('returns 401 when there is no session', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: null, isAuthenticated: false } as unknown as SessionAuthObject)

        const res = await request(app).get('/admin/courses')
        expect(res.status).toBe(401)
        expect(res.body).toEqual({ success: false, error: 'Unauthorized' })
    })

    it('returns 403 when the user is not a super admin', async () => {
        vi.mocked(isSuperAdmin).mockResolvedValue(false)

        const res = await request(app).get('/admin/courses')
        expectError(res, 403, 'Forbidden')
    })
})

describe('POST /admin/courses (create alias)', () => {
    it('creates a course and returns 201', async () => {
        vi.mocked(courseService.createCourse).mockResolvedValue({ id: COURSE_ID, title: 'New Course' } as any)

        const res = await request(app).post('/admin/courses').send({ title: 'New Course' })

        expect(res.status).toBe(201)
        expect(courseService.createCourse).toHaveBeenCalledWith(expect.objectContaining({ title: 'New Course' }))
        expect(res.body).toEqual({ success: true, data: { id: COURSE_ID, title: 'New Course' } })
    })

    it('returns 400 when the title is missing', async () => {
        const res = await request(app).post('/admin/courses').send({ description: 'no title' })

        expect(res.status).toBe(400)
        expect(courseService.createCourse).not.toHaveBeenCalled()
    })

    it('returns 400 for isUnlisted without isPublished', async () => {
        const res = await request(app).post('/admin/courses').send({ title: 'X', isUnlisted: true })

        expect(res.status).toBe(400)
        expect(courseService.createCourse).not.toHaveBeenCalled()
    })

    it('returns 401 when there is no session', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: null, isAuthenticated: false } as unknown as SessionAuthObject)

        const res = await request(app).post('/admin/courses').send({ title: 'Sneaky' })

        expect(res.status).toBe(401)
        expect(courseService.createCourse).not.toHaveBeenCalled()
    })
})

describe('GET /admin/courses', () => {
    it('returns the admin course list with pagination and hasMore', async () => {
        vi.mocked(courseService.getAdminCourses).mockResolvedValue({
            courses: [
                { id: COURSE_ID, title: 'Admin Course', isPublished: false, videoCount: 2 },
                { id: OTHER_VIDEO_ID, title: 'Second', isPublished: true, videoCount: 0 },
            ],
            total: 3,
        } as any)

        const res = await request(app).get('/admin/courses?limit=5&offset=0')

        expect(res.status).toBe(200)
        expect(courseService.getAdminCourses).toHaveBeenCalledWith(5, 0)
        expect(res.body.success).toBe(true)
        expect(res.body.data).toHaveLength(2)
        expect(res.body.pagination).toEqual({ total: 3, limit: 5, offset: 0, hasMore: true })
    })

    it('reports hasMore false when the page exhausts the list', async () => {
        vi.mocked(courseService.getAdminCourses).mockResolvedValue({
            courses: [{ id: COURSE_ID, title: 'Only', isPublished: true, videoCount: 0 }],
            total: 1,
        } as any)

        const res = await request(app).get('/admin/courses')

        expect(res.body.pagination).toEqual({ total: 1, limit: 20, offset: 0, hasMore: false })
    })
})

describe('GET /admin/courses/:id', () => {
    it('returns 400 for an invalid course id', async () => {
        const res = await request(app).get('/admin/courses/not-a-uuid')
        expectError(res, 400, 'Invalid course ID format')
    })

    it('returns 404 for an unknown course', async () => {
        vi.mocked(courseService.getAdminCourseById).mockResolvedValue(null)

        const res = await request(app).get(`/admin/courses/${COURSE_ID}`)
        expectError(res, 404, 'Course not found')
    })

    it('returns the course for an admin', async () => {
        vi.mocked(courseService.getAdminCourseById).mockResolvedValue({
            id: COURSE_ID, title: 'Draft Course', isPublished: false, videoCount: 0,
        } as any)

        const res = await request(app).get(`/admin/courses/${COURSE_ID}`)
        expect(res.status).toBe(200)
        expect(res.body).toEqual({
            success: true,
            data: { id: COURSE_ID, title: 'Draft Course', isPublished: false, videoCount: 0 },
        })
        expect(courseService.getAdminCourseById).toHaveBeenCalledWith(COURSE_ID)
    })
})

describe('PATCH /admin/courses/:id (alias of the course patch handler)', () => {
    it('returns 401 when there is no session', async () => {
        vi.mocked(getAuth).mockReturnValue({ userId: null, isAuthenticated: false } as unknown as SessionAuthObject)

        const res = await request(app).patch(`/admin/courses/${COURSE_ID}`).send({ title: 'X' })
        expect(res.status).toBe(401)
        expect(res.body).toEqual({ success: false, error: 'Unauthorized' })
    })

    it('returns 403 when the user is not a super admin', async () => {
        vi.mocked(isSuperAdmin).mockResolvedValue(false)

        const res = await request(app).patch(`/admin/courses/${COURSE_ID}`).send({ title: 'X' })
        expectError(res, 403, 'Forbidden')
    })

    it('patches the course and returns the updated course', async () => {
        vi.mocked(courseService.patchCourse).mockResolvedValue({ id: COURSE_ID, title: 'Renamed' } as any)

        const res = await request(app).patch(`/admin/courses/${COURSE_ID}`).send({ title: 'Renamed' })

        expect(res.status).toBe(200)
        expect(courseService.patchCourse).toHaveBeenCalledWith(COURSE_ID, { title: 'Renamed' })
        expect(res.body).toEqual({ success: true, data: { id: COURSE_ID, title: 'Renamed' } })
    })

    it('returns 400 for an invalid course id', async () => {
        const res = await request(app).patch('/admin/courses/not-a-uuid').send({ title: 'X' })
        expectError(res, 400, 'Invalid course ID format')
    })

    it('returns 400 for an empty patch body', async () => {
        const res = await request(app).patch(`/admin/courses/${COURSE_ID}`).send({})
        expectError(res, 400, 'At least one field is required')
    })

    it('returns 400 when the teaser video is not on the course', async () => {
        vi.mocked(courseService.isVideoInCourse).mockResolvedValue(false)

        const res = await request(app)
            .patch(`/admin/courses/${COURSE_ID}`)
            .send({ teaserVideoId: VIDEO_ID })

        expect(res.status).toBe(400)
        expect(res.body).toEqual({ success: false, error: 'Teaser video must belong to this course' })
    })

    it('accepts a teaser that is on the course', async () => {
        vi.mocked(courseService.isVideoInCourse).mockResolvedValue(true)
        vi.mocked(courseService.patchCourse).mockResolvedValue({ id: COURSE_ID, teaserVideoId: VIDEO_ID } as any)

        const res = await request(app)
            .patch(`/admin/courses/${COURSE_ID}`)
            .send({ teaserVideoId: VIDEO_ID })

        expect(res.status).toBe(200)
        expect(courseService.isVideoInCourse).toHaveBeenCalledWith(COURSE_ID, VIDEO_ID)
        expect(courseService.patchCourse).toHaveBeenCalledWith(COURSE_ID, { teaserVideoId: VIDEO_ID })
    })
})

describe('GET /admin/courses/:id/videos', () => {
    it('returns 400 for an invalid course id', async () => {
        const res = await request(app).get(`/admin/courses/not-a-uuid/videos`)
        expectError(res, 400, 'Invalid course ID format')
    })

    it('returns 404 for an unknown course', async () => {
        vi.mocked(videoService.getCourseVideosAdmin).mockResolvedValue(null)

        const res = await request(app).get(`/admin/courses/${COURSE_ID}/videos`)
        expectError(res, 404, 'Course not found')
    })

    it('returns the ordered videos with pagination', async () => {
        vi.mocked(videoService.getCourseVideosAdmin).mockResolvedValue({
            videos: [{ id: VIDEO_ID, title: 'One', position: 1 }],
            total: 1,
        } as any)

        const res = await request(app).get(`/admin/courses/${COURSE_ID}/videos?limit=10&offset=0`)
        expect(res.status).toBe(200)
        expect(videoService.getCourseVideosAdmin).toHaveBeenCalledWith(COURSE_ID, 10, 0)
        expect(res.body).toEqual({
            success: true,
            data: [{ id: VIDEO_ID, title: 'One', position: 1 }],
            pagination: { total: 1, limit: 10, offset: 0, hasMore: false },
        })
    })

    it('reports hasMore true when more videos remain', async () => {
        vi.mocked(videoService.getCourseVideosAdmin).mockResolvedValue({
            videos: [{ id: VIDEO_ID, title: 'One', position: 1 }],
            total: 2,
        } as any)

        const res = await request(app).get(`/admin/courses/${COURSE_ID}/videos`)
        expect(res.body.pagination.hasMore).toBe(true)
    })
})

describe('POST /admin/courses/:id/videos', () => {
    it('returns 400 for an invalid course id', async () => {
        const res = await request(app).post('/admin/courses/not-a-uuid/videos').send({ videoId: VIDEO_ID })
        expectError(res, 400, 'Invalid course ID format')
    })

    it('returns 400 when neither videoId nor video is given', async () => {
        const res = await request(app).post(`/admin/courses/${COURSE_ID}/videos`).send({})
        expectError(res, 400, 'Either videoId or video is required')
    })

    it('returns 400 when both videoId and video are given', async () => {
        const res = await request(app)
            .post(`/admin/courses/${COURSE_ID}/videos`)
            .send({ videoId: VIDEO_ID, video: { title: 'X', url: 'https://x.example' } })
        expectError(res, 400, 'Provide either videoId or video, not both')
    })

    it('returns 400 for an invalid video body', async () => {
        const res = await request(app)
            .post(`/admin/courses/${COURSE_ID}/videos`)
            .send({ video: { title: '', url: '' } })
        expect(res.status).toBe(400)
        expect(res.body.success).toBe(false)
    })

    it('attaches an existing video and returns 201 with the video', async () => {
        vi.mocked(videoService.addVideoToCourse).mockResolvedValue({ status: 'ok', video: { id: VIDEO_ID, position: 3 } })

        const res = await request(app).post(`/admin/courses/${COURSE_ID}/videos`).send({ videoId: VIDEO_ID })
        expect(res.status).toBe(201)
        expect(res.body).toEqual({ success: true, data: { id: VIDEO_ID, position: 3 } })
        expect(videoService.addVideoToCourse).toHaveBeenCalledWith(COURSE_ID, VIDEO_ID)
        expect(videoService.createAndAttachVideo).not.toHaveBeenCalled()
    })

    it('creates and attaches a new video and returns 201', async () => {
        vi.mocked(videoService.createAndAttachVideo).mockResolvedValue({ status: 'ok', video: { id: VIDEO_ID, position: 1 } })

        const res = await request(app)
            .post(`/admin/courses/${COURSE_ID}/videos`)
            .send({ video: { title: 'New', url: 'https://n.example' } })
        expect(res.status).toBe(201)
        expect(res.body).toEqual({ success: true, data: { id: VIDEO_ID, position: 1 } })
        expect(videoService.createAndAttachVideo).toHaveBeenCalledWith(COURSE_ID, { title: 'New', url: 'https://n.example' })
    })

    it('maps service results with distinct messages: 409, 404 video, 404 course', async () => {
        vi.mocked(videoService.addVideoToCourse).mockResolvedValue({ status: 'duplicate' })
        const dup = await request(app).post(`/admin/courses/${COURSE_ID}/videos`).send({ videoId: VIDEO_ID })
        expectError(dup, 409, 'Video is already on this course')

        vi.mocked(videoService.addVideoToCourse).mockResolvedValue({ status: 'not_found' })
        const nf = await request(app).post(`/admin/courses/${COURSE_ID}/videos`).send({ videoId: VIDEO_ID })
        expectError(nf, 404, 'Video not found')

        vi.mocked(videoService.addVideoToCourse).mockResolvedValue({ status: 'course_not_found' })
        const cnf = await request(app).post(`/admin/courses/${COURSE_ID}/videos`).send({ videoId: VIDEO_ID })
        expectError(cnf, 404, 'Course not found')
    })
})

describe('DELETE /admin/courses/:id/videos/:videoId', () => {
    it('returns 400 for invalid ids', async () => {
        const res = await request(app).delete(`/admin/courses/${COURSE_ID}/videos/not-a-uuid`)
        expectError(res, 400, 'Invalid ID format')
    })

    it('returns 204 on success', async () => {
        vi.mocked(videoService.removeVideoFromCourse).mockResolvedValue({ status: 'ok', video: { id: VIDEO_ID } })

        const res = await request(app).delete(`/admin/courses/${COURSE_ID}/videos/${VIDEO_ID}`)
        expect(res.status).toBe(204)
        expect(videoService.removeVideoFromCourse).toHaveBeenCalledWith(COURSE_ID, VIDEO_ID)
    })

    it('maps not-in-course and course-not-found with distinct messages', async () => {
        vi.mocked(videoService.removeVideoFromCourse).mockResolvedValue({ status: 'not_in_course' })
        const nic = await request(app).delete(`/admin/courses/${COURSE_ID}/videos/${VIDEO_ID}`)
        expectError(nic, 404, 'Video is not on this course')

        vi.mocked(videoService.removeVideoFromCourse).mockResolvedValue({ status: 'course_not_found' })
        const cnf = await request(app).delete(`/admin/courses/${COURSE_ID}/videos/${VIDEO_ID}`)
        expectError(cnf, 404, 'Course not found')

        vi.mocked(videoService.removeVideoFromCourse).mockResolvedValue({ status: 'not_found' })
        const nf = await request(app).delete(`/admin/courses/${COURSE_ID}/videos/${VIDEO_ID}`)
        expectError(nf, 404, 'Video not found')
    })
})

describe('PUT /admin/courses/:id/video-order', () => {
    it('returns 400 for an invalid course id', async () => {
        const res = await request(app).put('/admin/courses/not-a-uuid/video-order').send({ videoIds: [VIDEO_ID] })
        expectError(res, 400, 'Invalid course ID format')
    })

    it('returns 400 for an empty videoIds array', async () => {
        const res = await request(app).put(`/admin/courses/${COURSE_ID}/video-order`).send({ videoIds: [] })
        expectError(res, 400, 'videoIds must be a non-empty array of video IDs')
    })

    it('applies the reorder and returns 200', async () => {
        vi.mocked(videoService.reorderCourseVideos).mockResolvedValue({ status: 'ok', video: { videoIds: [VIDEO_ID, OTHER_VIDEO_ID] } })

        const res = await request(app)
            .put(`/admin/courses/${COURSE_ID}/video-order`)
            .send({ videoIds: [VIDEO_ID, OTHER_VIDEO_ID] })
        expect(res.status).toBe(200)
        expect(res.body).toEqual({ success: true, data: { videoIds: [VIDEO_ID, OTHER_VIDEO_ID] } })
        expect(videoService.reorderCourseVideos).toHaveBeenCalledWith(COURSE_ID, [VIDEO_ID, OTHER_VIDEO_ID])
    })

    it('maps invalid_order to 400 and course_not_found to 404', async () => {
        vi.mocked(videoService.reorderCourseVideos).mockResolvedValue({ status: 'invalid_order' })
        const bad = await request(app).put(`/admin/courses/${COURSE_ID}/video-order`).send({ videoIds: [VIDEO_ID] })
        expectError(bad, 400, 'videoIds must be an exact reordering of the course videos')

        vi.mocked(videoService.reorderCourseVideos).mockResolvedValue({ status: 'course_not_found' })
        const cnf = await request(app).put(`/admin/courses/${COURSE_ID}/video-order`).send({ videoIds: [VIDEO_ID] })
        expectError(cnf, 404, 'Course not found')
    })
})

describe('PUT /admin/courses/:id/teaser', () => {
    it('returns 400 for an invalid course id', async () => {
        const res = await request(app).put('/admin/courses/not-a-uuid/teaser').send({ videoId: VIDEO_ID })
        expectError(res, 400, 'Invalid course ID format')
    })

    it('returns 400 for an invalid body', async () => {
        const res = await request(app).put(`/admin/courses/${COURSE_ID}/teaser`).send({ videoId: 'nope' })
        expectError(res, 400, 'videoId must be a UUID or null')
    })

    it('sets and clears the teaser', async () => {
        vi.mocked(videoService.setCourseTeaser).mockResolvedValue({ status: 'ok', video: { teaserVideoId: VIDEO_ID } })
        const set = await request(app).put(`/admin/courses/${COURSE_ID}/teaser`).send({ videoId: VIDEO_ID })
        expect(set.status).toBe(200)
        expect(set.body).toEqual({ success: true, data: { teaserVideoId: VIDEO_ID } })
        expect(videoService.setCourseTeaser).toHaveBeenCalledWith(COURSE_ID, VIDEO_ID)

        vi.mocked(videoService.setCourseTeaser).mockResolvedValue({ status: 'ok', video: { teaserVideoId: null } })
        const clear = await request(app).put(`/admin/courses/${COURSE_ID}/teaser`).send({ videoId: null })
        expect(clear.status).toBe(200)
        expect(clear.body).toEqual({ success: true, data: { teaserVideoId: null } })
        expect(videoService.setCourseTeaser).toHaveBeenCalledWith(COURSE_ID, null)
    })

    it('maps not_in_course to 400 and duplicate to 409 with distinct messages', async () => {
        vi.mocked(videoService.setCourseTeaser).mockResolvedValue({ status: 'not_in_course' })
        const nic = await request(app).put(`/admin/courses/${COURSE_ID}/teaser`).send({ videoId: VIDEO_ID })
        expectError(nic, 400, 'Teaser video must belong to this course')

        vi.mocked(videoService.setCourseTeaser).mockResolvedValue({ status: 'duplicate' })
        const dup = await request(app).put(`/admin/courses/${COURSE_ID}/teaser`).send({ videoId: VIDEO_ID })
        expectError(dup, 409, 'Video is already the teaser of another course')

        vi.mocked(videoService.setCourseTeaser).mockResolvedValue({ status: 'course_not_found' })
        const cnf = await request(app).put(`/admin/courses/${COURSE_ID}/teaser`).send({ videoId: VIDEO_ID })
        expectError(cnf, 404, 'Course not found')
    })
})

describe('GET /admin/videos', () => {
    it('passes search, detached flag and pagination to the service', async () => {
        vi.mocked(videoService.searchVideos).mockResolvedValue({
            videos: [{ id: VIDEO_ID, title: 'One', courseCount: 0, courses: [] }],
            total: 1,
        } as any)

        const res = await request(app).get('/admin/videos?search=alpha&detached=true&limit=7&offset=14')
        expect(res.status).toBe(200)
        expect(videoService.searchVideos).toHaveBeenCalledWith({
            search: 'alpha',
            detachedOnly: true,
            limit: 7,
            offset: 14,
        })
        expect(res.body.success).toBe(true)
        expect(res.body.pagination).toEqual({ total: 1, limit: 7, offset: 14, hasMore: false })
    })

    it('defaults detached to false and search to undefined', async () => {
        vi.mocked(videoService.searchVideos).mockResolvedValue({ videos: [], total: 0 } as any)

        const res = await request(app).get('/admin/videos')
        expect(res.status).toBe(200)
        expect(videoService.searchVideos).toHaveBeenCalledWith({
            search: undefined,
            detachedOnly: false,
            limit: 20,
            offset: 0,
        })
        expect(res.body.data).toEqual([])
        expect(res.body.pagination.hasMore).toBe(false)
    })

    it('accepts detached=false explicitly', async () => {
        vi.mocked(videoService.searchVideos).mockResolvedValue({ videos: [], total: 0 } as any)

        const res = await request(app).get('/admin/videos?detached=false')
        expect(res.status).toBe(200)
        expect(videoService.searchVideos).toHaveBeenCalledWith(
            expect.objectContaining({ detachedOnly: false }),
        )
    })

    it('computes hasMore from the page window, not just the total', async () => {
        // offset 5 + 2 videos = 7 >= total 6 → no more; a mutated `offset -
        // videos.length` or `<=` would flip this.
        vi.mocked(videoService.searchVideos).mockResolvedValue({
            videos: [
                { id: VIDEO_ID, title: 'One', courseCount: 0, courses: [] },
                { id: OTHER_VIDEO_ID, title: 'Two', courseCount: 0, courses: [] },
            ],
            total: 6,
        } as any)

        const res = await request(app).get('/admin/videos?limit=2&offset=5')
        expect(res.body.pagination).toEqual({ total: 6, limit: 2, offset: 5, hasMore: false })
    })

    it('reports hasMore true when more videos remain', async () => {
        vi.mocked(videoService.searchVideos).mockResolvedValue({
            videos: [
                { id: VIDEO_ID, title: 'One', courseCount: 0, courses: [] },
                { id: OTHER_VIDEO_ID, title: 'Two', courseCount: 0, courses: [] },
            ],
            total: 3,
        } as any)

        const res = await request(app).get('/admin/videos?limit=2&offset=0')
        expect(res.body.pagination.hasMore).toBe(true)
    })

    it('accepts a search term at the 200-character boundary', async () => {
        vi.mocked(videoService.searchVideos).mockResolvedValue({ videos: [], total: 0 } as any)

        const search = 'a'.repeat(200)
        const res = await request(app).get(`/admin/videos?search=${search}`)
        expect(res.status).toBe(200)
        expect(videoService.searchVideos).toHaveBeenCalledWith(
            expect.objectContaining({ search }),
        )
    })
})

describe('POST /admin/videos', () => {
    it('creates a library video and returns 201', async () => {
        vi.mocked(videoService.createVideo).mockResolvedValue({ id: VIDEO_ID, title: 'New', url: 'https://n.example', thumbnail: '' } as any)

        const res = await request(app).post('/admin/videos').send({ title: 'New', url: 'https://n.example' })
        expect(res.status).toBe(201)
        expect(res.body).toEqual({ success: true, data: { id: VIDEO_ID, title: 'New', url: 'https://n.example', thumbnail: '' } })
        expect(videoService.createVideo).toHaveBeenCalledWith({ title: 'New', url: 'https://n.example' })
    })

    it('returns 400 for a missing title or url', async () => {
        const noTitle = await request(app).post('/admin/videos').send({ url: 'https://n.example' })
        expect(noTitle.status).toBe(400)
        expect(noTitle.body.success).toBe(false)

        const noUrl = await request(app).post('/admin/videos').send({ title: 'New' })
        expect(noUrl.status).toBe(400)
        expect(noUrl.body.success).toBe(false)
    })

    it('accepts a thumbnail and passes it through', async () => {
        vi.mocked(videoService.createVideo).mockResolvedValue({ id: VIDEO_ID, title: 'New', url: 'https://n.example', thumbnail: 'https://t.example' } as any)

        const res = await request(app)
            .post('/admin/videos')
            .send({ title: 'New', url: 'https://n.example', thumbnail: 'https://t.example' })
        expect(res.status).toBe(201)
        expect(videoService.createVideo).toHaveBeenCalledWith({
            title: 'New',
            url: 'https://n.example',
            thumbnail: 'https://t.example',
        })
    })
})

describe('PATCH /admin/videos/:id', () => {
    it('returns 400 for an invalid id', async () => {
        const res = await request(app).patch('/admin/videos/not-a-uuid').send({ title: 'X' })
        expectError(res, 400, 'Invalid video ID format')
    })

    it('returns 400 for an empty patch', async () => {
        const res = await request(app).patch(`/admin/videos/${VIDEO_ID}`).send({})
        expectError(res, 400, 'At least one field is required')
    })

    it('returns 404 for an unknown video', async () => {
        vi.mocked(videoService.updateVideo).mockResolvedValue(null)

        const res = await request(app).patch(`/admin/videos/${VIDEO_ID}`).send({ title: 'X' })
        expectError(res, 404, 'Video not found')
    })

    it('updates and returns the video', async () => {
        vi.mocked(videoService.updateVideo).mockResolvedValue({ id: VIDEO_ID, title: 'Renamed' } as any)

        const res = await request(app).patch(`/admin/videos/${VIDEO_ID}`).send({ title: 'Renamed' })
        expect(res.status).toBe(200)
        expect(res.body).toEqual({ success: true, data: { id: VIDEO_ID, title: 'Renamed' } })
        expect(videoService.updateVideo).toHaveBeenCalledWith(VIDEO_ID, { title: 'Renamed' })
    })

    // Each disjunct of the "at least one field" refine needs its own happy
    // path, or a mutated disjunct (e.g. title !== undefined → false) survives.
    it('accepts a url-only patch', async () => {
        vi.mocked(videoService.updateVideo).mockResolvedValue({ id: VIDEO_ID, url: 'https://u.example' } as any)

        const res = await request(app).patch(`/admin/videos/${VIDEO_ID}`).send({ url: 'https://u.example' })
        expect(res.status).toBe(200)
        expect(videoService.updateVideo).toHaveBeenCalledWith(VIDEO_ID, { url: 'https://u.example' })
    })

    it('accepts a thumbnail-only patch', async () => {
        vi.mocked(videoService.updateVideo).mockResolvedValue({ id: VIDEO_ID, thumbnail: 'https://t.example' } as any)

        const res = await request(app).patch(`/admin/videos/${VIDEO_ID}`).send({ thumbnail: 'https://t.example' })
        expect(res.status).toBe(200)
        expect(videoService.updateVideo).toHaveBeenCalledWith(VIDEO_ID, { thumbnail: 'https://t.example' })
    })
})