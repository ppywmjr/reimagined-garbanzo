import { vi, describe, it, expect, beforeEach } from 'vitest'

vi.mock('../../src/lib/prisma.js', () => ({
    getPrismaClient: vi.fn(),
}))

import { getPrismaClient } from '../../src/lib/prisma.js'
import {
    createVideo,
    updateVideo,
    searchVideos,
    getCourseVideosAdmin,
    addVideoToCourse,
    createAndAttachVideo,
    removeVideoFromCourse,
    reorderCourseVideos,
    setCourseTeaser,
} from '../../src/services/videoService.js'

const COURSE_ID = '123e4567-e89b-12d3-a456-426614174000'
const VIDEO_ID = '223e4567-e89b-12d3-a456-426614174000'
const OTHER_ID = '323e4567-e89b-12d3-a456-426614174000'

/** Mirrors the module-level videoSelect in videoService.ts. */
const VIDEO_SELECT = { id: true, title: true, url: true, thumbnail: true }

const mockVideoFindUnique = vi.fn()
const mockVideoCreate = vi.fn()
const mockVideoUpdate = vi.fn()
const mockVideoFindMany = vi.fn()
const mockVideoCount = vi.fn()
const mockCourseFindUnique = vi.fn()
const mockCourseUpdate = vi.fn()
const mockCourseVideoFindUnique = vi.fn()
const mockCourseVideoFindMany = vi.fn()
const mockCourseVideoCount = vi.fn()
const mockCourseVideoCreate = vi.fn()
const mockCourseVideoDelete = vi.fn()
const mockCourseVideoUpdate = vi.fn()
const mockCourseVideoUpdateMany = vi.fn()
const mockAggregate = vi.fn()
const mockTransaction = vi.fn()

let client: any

function applyMock() {
    client = {
        video: {
            findUnique: mockVideoFindUnique,
            create: mockVideoCreate,
            update: mockVideoUpdate,
            findMany: mockVideoFindMany,
            count: mockVideoCount,
        },
        course: {
            findUnique: mockCourseFindUnique,
            update: mockCourseUpdate,
        },
        courseVideo: {
            findUnique: mockCourseVideoFindUnique,
            findMany: mockCourseVideoFindMany,
            count: mockCourseVideoCount,
            create: mockCourseVideoCreate,
            delete: mockCourseVideoDelete,
            update: mockCourseVideoUpdate,
            updateMany: mockCourseVideoUpdateMany,
            aggregate: mockAggregate,
        },
        $transaction: mockTransaction,
    }
    vi.mocked(getPrismaClient).mockReturnValue(client)
    // Transactional callbacks receive the same client; array form runs in
    // parallel like Prisma does.
    mockTransaction.mockImplementation((arg: any) =>
        typeof arg === 'function' ? arg(client) : Promise.all(arg),
    )
}

beforeEach(() => {
    vi.clearAllMocks()
    applyMock()
})

describe('createVideo', () => {
    it('creates with an empty-string thumbnail when none is given', async () => {
        mockVideoCreate.mockResolvedValue({ id: VIDEO_ID })

        await createVideo({ title: 'New', url: 'https://n.example' })

        expect(mockVideoCreate).toHaveBeenCalledWith({
            data: { title: 'New', url: 'https://n.example', thumbnail: '' },
            select: VIDEO_SELECT,
        })
    })

    it('keeps a provided thumbnail', async () => {
        mockVideoCreate.mockResolvedValue({ id: VIDEO_ID })

        await createVideo({ title: 'New', url: 'https://n.example', thumbnail: 'https://t.example' })

        expect(mockVideoCreate).toHaveBeenCalledWith({
            data: { title: 'New', url: 'https://n.example', thumbnail: 'https://t.example' },
            select: VIDEO_SELECT,
        })
    })
})

describe('updateVideo', () => {
    it('returns null when the video does not exist', async () => {
        mockVideoFindUnique.mockResolvedValue(null)

        const result = await updateVideo(VIDEO_ID, { title: 'X' })

        expect(result).toBeNull()
        expect(mockVideoFindUnique).toHaveBeenCalledWith({
            where: { id: VIDEO_ID },
            select: { id: true },
        })
        expect(mockVideoUpdate).not.toHaveBeenCalled()
    })

    it('updates an existing video', async () => {
        mockVideoFindUnique.mockResolvedValue({ id: VIDEO_ID })
        mockVideoUpdate.mockResolvedValue({ id: VIDEO_ID, title: 'X' })

        const result = await updateVideo(VIDEO_ID, { title: 'X' })

        expect(mockVideoUpdate).toHaveBeenCalledWith({
            where: { id: VIDEO_ID },
            data: { title: 'X' },
            select: VIDEO_SELECT,
        })
        expect(result).toMatchObject({ title: 'X' })
    })
})

describe('searchVideos', () => {
    const librarySelect = {
        ...VIDEO_SELECT,
        courseVideos: { select: { course: { select: { id: true, title: true } } } },
    }

    it('builds an empty where clause and maps course membership', async () => {
        mockVideoFindMany.mockResolvedValue([
            { id: VIDEO_ID, title: 'A', url: 'u', thumbnail: 't', courseVideos: [{ course: { id: COURSE_ID, title: 'C' } }] },
        ])
        mockVideoCount.mockResolvedValue(1)

        const result = await searchVideos({ limit: 20, offset: 0 })

        expect(mockVideoFindMany).toHaveBeenCalledWith({
            where: {},
            select: librarySelect,
            take: 20,
            skip: 0,
            orderBy: { createdAt: 'desc' },
        })
        expect(mockVideoCount).toHaveBeenCalledWith({ where: {} })
        expect(result).toEqual({
            videos: [{ id: VIDEO_ID, title: 'A', url: 'u', thumbnail: 't', courseCount: 1, courses: [{ id: COURSE_ID, title: 'C' }] }],
            total: 1,
        })
    })

    it('maps a video with no courses to courseCount 0', async () => {
        mockVideoFindMany.mockResolvedValue([
            { id: VIDEO_ID, title: 'A', url: 'u', thumbnail: 't', courseVideos: [] },
        ])
        mockVideoCount.mockResolvedValue(1)

        const result = await searchVideos({ limit: 20, offset: 0 })

        expect(result.videos[0]).toMatchObject({ courseCount: 0, courses: [] })
    })

    it('applies the title filter and the detached-only filter', async () => {
        mockVideoFindMany.mockResolvedValue([])
        mockVideoCount.mockResolvedValue(0)

        await searchVideos({ search: 'alpha', detachedOnly: true, limit: 5, offset: 5 })

        const where = {
            title: { contains: 'alpha', mode: 'insensitive' },
            courseVideos: { none: {} },
        }
        expect(mockVideoFindMany).toHaveBeenCalledWith({
            where,
            select: librarySelect,
            take: 5,
            skip: 5,
            orderBy: { createdAt: 'desc' },
        })
        expect(mockVideoCount).toHaveBeenCalledWith({ where })
    })
})

describe('getCourseVideosAdmin', () => {
    it('returns null for an unknown course', async () => {
        mockCourseFindUnique.mockResolvedValue(null)

        expect(await getCourseVideosAdmin(COURSE_ID, 20, 0)).toBeNull()
        expect(mockCourseFindUnique).toHaveBeenCalledWith({
            where: { id: COURSE_ID },
            select: { id: true },
        })
    })

    it('maps videos with their positions', async () => {
        mockCourseFindUnique.mockResolvedValue({ id: COURSE_ID })
        mockCourseVideoFindMany.mockResolvedValue([
            { position: 1, video: { id: VIDEO_ID, title: 'A', url: 'u', thumbnail: 't' } },
        ])
        mockCourseVideoCount.mockResolvedValue(1)

        const result = await getCourseVideosAdmin(COURSE_ID, 10, 5)

        expect(mockCourseVideoFindMany).toHaveBeenCalledWith({
            where: { courseId: COURSE_ID },
            orderBy: { position: 'asc' },
            take: 10,
            skip: 5,
            include: { video: { select: VIDEO_SELECT } },
        })
        expect(mockCourseVideoCount).toHaveBeenCalledWith({ where: { courseId: COURSE_ID } })
        expect(result).toEqual({
            videos: [{ id: VIDEO_ID, title: 'A', url: 'u', thumbnail: 't', position: 1 }],
            total: 1,
        })
    })
})

describe('addVideoToCourse', () => {
    it('returns course_not_found when the course is missing', async () => {
        mockCourseFindUnique.mockResolvedValue(null)
        mockVideoFindUnique.mockResolvedValue({ id: VIDEO_ID })

        expect(await addVideoToCourse(COURSE_ID, VIDEO_ID)).toEqual({ status: 'course_not_found' })
        expect(mockCourseFindUnique).toHaveBeenCalledWith({
            where: { id: COURSE_ID },
            select: { id: true },
        })
    })

    it('returns not_found when the video is missing', async () => {
        mockCourseFindUnique.mockResolvedValue({ id: COURSE_ID })
        mockVideoFindUnique.mockResolvedValue(null)

        expect(await addVideoToCourse(COURSE_ID, VIDEO_ID)).toEqual({ status: 'not_found' })
        expect(mockVideoFindUnique).toHaveBeenCalledWith({
            where: { id: VIDEO_ID },
            select: VIDEO_SELECT,
        })
    })

    it('returns duplicate when already attached', async () => {
        mockCourseFindUnique.mockResolvedValue({ id: COURSE_ID })
        mockVideoFindUnique.mockResolvedValue({ id: VIDEO_ID })
        mockCourseVideoFindUnique.mockResolvedValue({ position: 2 })

        expect(await addVideoToCourse(COURSE_ID, VIDEO_ID)).toEqual({ status: 'duplicate' })
        expect(mockCourseVideoFindUnique).toHaveBeenCalledWith({
            where: { courseId_videoId: { courseId: COURSE_ID, videoId: VIDEO_ID } },
            select: { position: true },
        })
        expect(mockCourseVideoCreate).not.toHaveBeenCalled()
    })

    it('appends at position 1 for an empty course', async () => {
        mockCourseFindUnique.mockResolvedValue({ id: COURSE_ID })
        mockVideoFindUnique.mockResolvedValue({ id: VIDEO_ID, title: 'A' })
        mockCourseVideoFindUnique.mockResolvedValue(null)
        mockAggregate.mockResolvedValue({ _max: { position: null } })

        const result = await addVideoToCourse(COURSE_ID, VIDEO_ID)

        expect(mockAggregate).toHaveBeenCalledWith({
            where: { courseId: COURSE_ID },
            _max: { position: true },
        })
        expect(mockCourseVideoCreate).toHaveBeenCalledWith({
            data: { courseId: COURSE_ID, videoId: VIDEO_ID, position: 1 },
        })
        expect(result).toEqual({ status: 'ok', video: { id: VIDEO_ID, title: 'A', position: 1 } })
    })

    it('appends after the current maximum position', async () => {
        mockCourseFindUnique.mockResolvedValue({ id: COURSE_ID })
        mockVideoFindUnique.mockResolvedValue({ id: VIDEO_ID })
        mockCourseVideoFindUnique.mockResolvedValue(null)
        mockAggregate.mockResolvedValue({ _max: { position: 4 } })

        await addVideoToCourse(COURSE_ID, VIDEO_ID)

        expect(mockCourseVideoCreate).toHaveBeenCalledWith({
            data: { courseId: COURSE_ID, videoId: VIDEO_ID, position: 5 },
        })
    })
})

describe('createAndAttachVideo', () => {
    it('returns course_not_found when the course is missing', async () => {
        mockCourseFindUnique.mockResolvedValue(null)

        expect(await createAndAttachVideo(COURSE_ID, { title: 'A', url: 'u' })).toEqual({
            status: 'course_not_found',
        })
        expect(mockCourseFindUnique).toHaveBeenCalledWith({
            where: { id: COURSE_ID },
            select: { id: true },
        })
    })

    it('creates the video and attaches it at the end inside a transaction', async () => {
        mockCourseFindUnique.mockResolvedValue({ id: COURSE_ID })
        mockVideoCreate.mockResolvedValue({ id: VIDEO_ID, title: 'A', url: 'u', thumbnail: '' })
        mockAggregate.mockResolvedValue({ _max: { position: 2 } })

        const result = await createAndAttachVideo(COURSE_ID, { title: 'A', url: 'u' })

        expect(mockTransaction).toHaveBeenCalled()
        expect(mockVideoCreate).toHaveBeenCalledWith({
            data: { title: 'A', url: 'u', thumbnail: '' },
            select: VIDEO_SELECT,
        })
        expect(mockAggregate).toHaveBeenCalledWith({
            where: { courseId: COURSE_ID },
            _max: { position: true },
        })
        expect(mockCourseVideoCreate).toHaveBeenCalledWith({
            data: { courseId: COURSE_ID, videoId: VIDEO_ID, position: 3 },
        })
        expect(result).toEqual({ status: 'ok', video: { id: VIDEO_ID, title: 'A', url: 'u', thumbnail: '', position: 3 } })
    })

    it('defaults the thumbnail to an empty string', async () => {
        mockCourseFindUnique.mockResolvedValue({ id: COURSE_ID })
        mockVideoCreate.mockResolvedValue({ id: VIDEO_ID })
        mockAggregate.mockResolvedValue({ _max: { position: null } })

        await createAndAttachVideo(COURSE_ID, { title: 'A', url: 'u', thumbnail: undefined })

        expect(mockVideoCreate.mock.calls[0][0].data.thumbnail).toBe('')
    })
})

describe('removeVideoFromCourse', () => {
    it('returns course_not_found / not_in_course appropriately', async () => {
        mockCourseFindUnique.mockResolvedValue(null)
        expect(await removeVideoFromCourse(COURSE_ID, VIDEO_ID)).toEqual({ status: 'course_not_found' })
        expect(mockCourseFindUnique).toHaveBeenCalledWith({
            where: { id: COURSE_ID },
            select: { id: true },
        })

        mockCourseFindUnique.mockResolvedValue({ id: COURSE_ID })
        mockCourseVideoFindUnique.mockResolvedValue(null)
        expect(await removeVideoFromCourse(COURSE_ID, VIDEO_ID)).toEqual({ status: 'not_in_course' })
        expect(mockCourseVideoFindUnique).toHaveBeenCalledWith({
            where: { courseId_videoId: { courseId: COURSE_ID, videoId: VIDEO_ID } },
            select: { position: true },
        })
    })

    it('deletes the link and compacts higher positions in a transaction', async () => {
        mockCourseFindUnique.mockResolvedValue({ id: COURSE_ID })
        mockCourseVideoFindUnique.mockResolvedValue({ position: 2 })

        const result = await removeVideoFromCourse(COURSE_ID, VIDEO_ID)

        expect(mockTransaction).toHaveBeenCalled()
        expect(mockCourseVideoDelete).toHaveBeenCalledWith({
            where: { courseId_videoId: { courseId: COURSE_ID, videoId: VIDEO_ID } },
        })
        expect(mockCourseVideoUpdateMany).toHaveBeenCalledWith({
            where: { courseId: COURSE_ID, position: { gt: 2 } },
            data: { position: { decrement: 1 } },
        })
        expect(result).toEqual({ status: 'ok', video: { id: VIDEO_ID } })
    })
})

describe('reorderCourseVideos', () => {
    it('returns course_not_found when the course is missing', async () => {
        mockCourseFindUnique.mockResolvedValue(null)

        expect(await reorderCourseVideos(COURSE_ID, [VIDEO_ID])).toEqual({ status: 'course_not_found' })
        expect(mockCourseFindUnique).toHaveBeenCalledWith({
            where: { id: COURSE_ID },
            select: { id: true },
        })
    })

    it('rejects a list that is not an exact permutation', async () => {
        mockCourseFindUnique.mockResolvedValue({ id: COURSE_ID })
        mockCourseVideoFindMany.mockResolvedValue([
            { videoId: VIDEO_ID },
            { videoId: OTHER_ID },
        ])
        expect(mockCourseVideoFindMany).not.toHaveBeenCalled()

        // Missing one id (shorter than current).
        expect(await reorderCourseVideos(COURSE_ID, [VIDEO_ID])).toEqual({ status: 'invalid_order' })
        // Foreign id.
        expect(
            await reorderCourseVideos(COURSE_ID, [VIDEO_ID, '423e4567-e89b-12d3-a456-426614174000']),
        ).toEqual({ status: 'invalid_order' })
        // Same length as current but a duplicate and a missing id: the set is
        // smaller, so `proposed.size === currentIds.length` is false while
        // `every` alone would pass — distinguishes the size check.
        expect(
            await reorderCourseVideos(COURSE_ID, [VIDEO_ID, VIDEO_ID]),
        ).toEqual({ status: 'invalid_order' })
        // Longer than current but a superset with a duplicate: length differs,
        // size matches current, `every` passes — distinguishes the length check.
        expect(
            await reorderCourseVideos(COURSE_ID, [VIDEO_ID, OTHER_ID, VIDEO_ID]),
        ).toEqual({ status: 'invalid_order' })

        expect(mockTransaction).not.toHaveBeenCalled()
    })

    it('queries the current membership with the right shape', async () => {
        mockCourseFindUnique.mockResolvedValue({ id: COURSE_ID })
        mockCourseVideoFindMany.mockResolvedValue([{ videoId: VIDEO_ID }])

        await reorderCourseVideos(COURSE_ID, [VIDEO_ID])

        expect(mockCourseVideoFindMany).toHaveBeenCalledWith({
            where: { courseId: COURSE_ID },
            select: { videoId: true },
        })
    })

    it('writes dense 1-based positions for a valid permutation', async () => {
        mockCourseFindUnique.mockResolvedValue({ id: COURSE_ID })
        mockCourseVideoFindMany.mockResolvedValue([{ videoId: VIDEO_ID }, { videoId: OTHER_ID }])

        const result = await reorderCourseVideos(COURSE_ID, [OTHER_ID, VIDEO_ID])

        expect(result).toEqual({ status: 'ok', video: { videoIds: [OTHER_ID, VIDEO_ID] } })
        const updates = mockTransaction.mock.calls[0][0]
        expect(Array.isArray(updates)).toBe(true)
        expect(updates).toHaveLength(2)
        expect(mockCourseVideoUpdate).toHaveBeenCalledWith({
            where: { courseId_videoId: { courseId: COURSE_ID, videoId: OTHER_ID } },
            data: { position: 1 },
        })
        expect(mockCourseVideoUpdate).toHaveBeenCalledWith({
            where: { courseId_videoId: { courseId: COURSE_ID, videoId: VIDEO_ID } },
            data: { position: 2 },
        })
    })
})

describe('setCourseTeaser', () => {
    it('returns course_not_found when the course is missing', async () => {
        mockCourseFindUnique.mockResolvedValue(null)

        expect(await setCourseTeaser(COURSE_ID, null)).toEqual({ status: 'course_not_found' })
        expect(mockCourseFindUnique).toHaveBeenCalledWith({
            where: { id: COURSE_ID },
            select: { id: true },
        })
    })

    it('clears the teaser with null', async () => {
        mockCourseFindUnique.mockResolvedValue({ id: COURSE_ID })

        const result = await setCourseTeaser(COURSE_ID, null)

        expect(mockCourseUpdate).toHaveBeenCalledWith({
            where: { id: COURSE_ID },
            data: { teaserVideoId: null },
        })
        expect(result).toEqual({ status: 'ok', video: { teaserVideoId: null } })
    })

    it('returns not_in_course when the video is not on the course', async () => {
        mockCourseFindUnique.mockResolvedValue({ id: COURSE_ID })
        mockCourseVideoFindUnique.mockResolvedValue(null)

        expect(await setCourseTeaser(COURSE_ID, VIDEO_ID)).toEqual({ status: 'not_in_course' })
        expect(mockCourseVideoFindUnique).toHaveBeenCalledWith({
            where: { courseId_videoId: { courseId: COURSE_ID, videoId: VIDEO_ID } },
            select: { videoId: true },
        })
        expect(mockCourseUpdate).not.toHaveBeenCalled()
    })

    it('sets the teaser when the video belongs to the course', async () => {
        mockCourseFindUnique.mockResolvedValue({ id: COURSE_ID })
        mockCourseVideoFindUnique.mockResolvedValue({ videoId: VIDEO_ID })

        const result = await setCourseTeaser(COURSE_ID, VIDEO_ID)

        expect(mockCourseUpdate).toHaveBeenCalledWith({
            where: { id: COURSE_ID },
            data: { teaserVideoId: VIDEO_ID },
        })
        expect(result).toEqual({ status: 'ok', video: { teaserVideoId: VIDEO_ID } })
    })

    it('maps the unique-constraint violation to duplicate', async () => {
        mockCourseFindUnique.mockResolvedValue({ id: COURSE_ID })
        mockCourseVideoFindUnique.mockResolvedValue({ videoId: VIDEO_ID })
        mockCourseUpdate.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }))

        expect(await setCourseTeaser(COURSE_ID, VIDEO_ID)).toEqual({ status: 'duplicate' })
    })

    it('re-throws unexpected update errors', async () => {
        mockCourseFindUnique.mockResolvedValue({ id: COURSE_ID })
        mockCourseVideoFindUnique.mockResolvedValue({ videoId: VIDEO_ID })
        mockCourseUpdate.mockRejectedValue(new Error('boom'))

        await expect(setCourseTeaser(COURSE_ID, VIDEO_ID)).rejects.toThrow('boom')
    })
})