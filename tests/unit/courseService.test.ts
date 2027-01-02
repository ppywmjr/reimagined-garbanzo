import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'

vi.mock('../../src/lib/prisma.js', () => ({
    getPrismaClient: vi.fn(),
}))

vi.mock('../../src/services/userCoursesService.js', () => ({
    userHasAccessToCourse: vi.fn(),
}))

import { getPrismaClient } from '../../src/lib/prisma.js'
import { userHasAccessToCourse } from '../../src/services/userCoursesService.js'
import {
    getAllCourses,
    getCourseById,
    getCourseVideos,
    getCourseVideoById,
    getPublicCourseVideo,
    isVideoInCourse,
    buildUserProgressInclude,
    mapVideoResult,
    mapCourseWithPlans,
    createCourse,
    patchCourse,
    getCurrentPlanForCourse,
    getAdminCourses,
    getAdminCourseById,
} from '../../src/services/courseService.js'

const mockCourseFindMany = vi.fn()
const mockCourseCount = vi.fn()
const mockCourseFindFirst = vi.fn()
const mockCourseCreate = vi.fn()
const mockCourseUpdate = vi.fn()
const mockCourseVideoFindMany = vi.fn()
const mockCourseVideoCount = vi.fn()
const mockCourseVideoFindFirst = vi.fn()
const mockSubscriptionFindFirst = vi.fn()
const mockPlanCourseFindMany = vi.fn()

function applyMock() {
    vi.mocked(getPrismaClient).mockReturnValue({
        course: {
            findMany: mockCourseFindMany,
            count: mockCourseCount,
            findFirst: mockCourseFindFirst,
            create: mockCourseCreate,
            update: mockCourseUpdate,
        },
        courseVideo: {
            findMany: mockCourseVideoFindMany,
            count: mockCourseVideoCount,
            findFirst: mockCourseVideoFindFirst,
        },
        subscription: {
            findFirst: mockSubscriptionFindFirst,
        },
        planCourse: {
            findMany: mockPlanCourseFindMany,
        },
    } as any)
}

beforeEach(() => {
    vi.clearAllMocks()
    applyMock()
    vi.mocked(userHasAccessToCourse).mockResolvedValue(false)
})

// ─── Pure helper functions ────────────────────────────────────────────────────

describe('buildUserProgressInclude', () => {
    it('returns { take: 0 } when clerkUserId is null', () => {
        expect(buildUserProgressInclude(null)).toEqual({ take: 0 })
    })

    it('returns a user-scoped where filter with take: 1 when clerkUserId is provided', () => {
        expect(buildUserProgressInclude('clerk_123')).toEqual({
            where: { user: { clerkUserId: 'clerk_123' } },
            take: 1,
        })
    })
})

const baseVideo = {
    id: 'v1',
    title: 'Video One',
    url: 'https://example.com/v1',
    thumbnail: 'https://example.com/v1.jpg',
}

describe('mapVideoResult', () => {
    it('maps watched and progressSecs from the first userProgress entry when present', () => {
        const result = mapVideoResult({
            ...baseVideo,
            userProgress: [{ watched: true, progressSecs: 120 }],
        })
        expect(result).toEqual({
            ...baseVideo,
            watched: true,
            progressSecs: 120,
        })
    })

    it('defaults watched to false and progressSecs to 0 when userProgress is empty', () => {
        const result = mapVideoResult({ ...baseVideo, userProgress: [] })
        expect(result.watched).toBe(false)
        expect(result.progressSecs).toBe(0)
    })
})

// ─── Service functions ────────────────────────────────────────────────────────

describe('mapCourseWithPlans', () => {
    it('flattens the planCourses join into a plans array', () => {
        const plan = { id: 'p1', name: 'Plan One', pricePence: 999, billingInterval: 'monthly', isFree: false, isActive: true }
        const result = mapCourseWithPlans({
            id: 'c1',
            title: 'Course One',
            description: null,
            thumbnail: null,
            sortOrder: 0,
            isFree: false,
            teaserVideo: null,
            planCourses: [{ plan }, { plan: { ...plan, id: 'p2', name: 'Plan Two' } }],
        })

        expect(result).toEqual({
            id: 'c1',
            title: 'Course One',
            description: null,
            thumbnail: null,
            sortOrder: 0,
            isFree: false,
            teaserVideo: null,
            plans: [plan, { ...plan, id: 'p2', name: 'Plan Two' }],
        })
    })

    it('passes isFree and the teaser video through to the payload', () => {
        const teaser = { id: 'v1', title: 'Teaser', url: 'https://example.com/t', thumbnail: 'https://example.com/t.jpg' }
        const result = mapCourseWithPlans({
            id: 'c1',
            title: 'Course One',
            description: null,
            thumbnail: null,
            sortOrder: 0,
            isFree: true,
            teaserVideo: teaser,
            planCourses: [],
        })

        expect(result.isFree).toBe(true)
        expect(result.teaserVideo).toEqual(teaser)
    })

    it('returns an empty plans array when the course has no linked plans', () => {
        const result = mapCourseWithPlans({
            id: 'c1',
            title: 'Course One',
            description: null,
            thumbnail: null,
            sortOrder: 0,
            isFree: false,
            teaserVideo: null,
            planCourses: [],
        })

        expect(result.plans).toEqual([])
    })
})

describe('createCourse', () => {
    it('creates a course with defaults for optional fields', async () => {
        mockCourseCreate.mockResolvedValue({ id: 'c1', title: 'New Course' })

        const result = await createCourse({ title: 'New Course' })

        expect(mockCourseCreate).toHaveBeenCalledWith({
            data: {
                title: 'New Course',
                description: undefined,
                thumbnail: undefined,
                sortOrder: 0,
                isPublished: false,
                isFree: false,
                isUnlisted: false,
            },
        })
        expect(result).toEqual({ id: 'c1', title: 'New Course' })
    })

    it('passes every provided field through to the create call', async () => {
        mockCourseCreate.mockResolvedValue({ id: 'c2' })

        await createCourse({
            title: 'Full Course',
            description: 'A description',
            thumbnail: 'https://example.com/t.jpg',
            sortOrder: 7,
            isPublished: true,
            isFree: true,
            isUnlisted: true,
        })

        expect(mockCourseCreate).toHaveBeenCalledWith({
            data: {
                title: 'Full Course',
                description: 'A description',
                thumbnail: 'https://example.com/t.jpg',
                sortOrder: 7,
                isPublished: true,
                isFree: true,
                isUnlisted: true,
            },
        })
    })
})

describe('patchCourse', () => {
    it('updates the course by id and returns the updated record', async () => {
        mockCourseUpdate.mockResolvedValue({ id: 'c1', title: 'Patched' })

        const result = await patchCourse('c1', { title: 'Patched', isPublished: true })

        expect(mockCourseUpdate).toHaveBeenCalledWith({
            where: { id: 'c1' },
            data: { title: 'Patched', isPublished: true },
        })
        expect(result).toEqual({ id: 'c1', title: 'Patched' })
    })

    it('passes isUnlisted through to the update call', async () => {
        mockCourseUpdate.mockResolvedValue({ id: 'c1', isUnlisted: true })

        await patchCourse('c1', { isUnlisted: true })

        expect(mockCourseUpdate).toHaveBeenCalledWith({
            where: { id: 'c1' },
            data: { isUnlisted: true },
        })
    })
})

describe('getAllCourses', () => {
    it('returns published, listed courses (with attached plans) and total count', async () => {
        const plan = { id: 'p1', name: 'Plan One', pricePence: 999, billingInterval: 'monthly', isFree: false, isActive: true }
        mockCourseFindMany.mockResolvedValue([
            { id: 'c1', title: 'Course One', description: null, thumbnail: null, sortOrder: 1, planCourses: [{ plan }] },
        ])
        mockCourseCount.mockResolvedValue(1)

        const result = await getAllCourses(10, 0)

        // Unlisted courses are excluded from the catalogue (unlisted-courses PLAN, D2).
        expect(mockCourseFindMany).toHaveBeenCalledWith({
            where: { isPublished: true, isUnlisted: false },
            select: expect.objectContaining({
                planCourses: expect.objectContaining({
                    where: { plan: { isActive: true } },
                }),
            }),
            take: 10,
            skip: 0,
            orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        })
        expect(mockCourseCount).toHaveBeenCalledWith({ where: { isPublished: true, isUnlisted: false } })
        expect(result).toEqual({
            courses: [{ id: 'c1', title: 'Course One', description: null, thumbnail: null, sortOrder: 1, plans: [plan] }],
            total: 1,
        })
    })
})

describe('getCourseById', () => {
    it('returns the course with attached plans when found', async () => {
        const plan = { id: 'p1', name: 'Plan One', pricePence: null, billingInterval: null, isFree: true, isActive: true }
        const teaser = { id: 'v1', title: 'Teaser', url: 'https://example.com/t', thumbnail: 'https://example.com/t.jpg' }
        mockCourseFindFirst.mockResolvedValue({
            id: 'c1', title: 'Course One', description: null, thumbnail: null, sortOrder: 1, isFree: false, teaserVideo: teaser, planCourses: [{ plan }],
        })

        const result = await getCourseById('c1')

        expect(mockCourseFindFirst).toHaveBeenCalledWith({
            where: { id: 'c1', isPublished: true },
            select: expect.objectContaining({
                planCourses: expect.objectContaining({
                    where: { plan: { isActive: true } },
                }),
            }),
        })
        expect(result).toEqual({
            id: 'c1', title: 'Course One', description: null, thumbnail: null, sortOrder: 1, isFree: false, teaserVideo: teaser, plans: [plan],
        })
    })

    it('returns the course with an empty plans array when no active plan links to it', async () => {
        mockCourseFindFirst.mockResolvedValue({
            id: 'c1', title: 'Course One', description: null, thumbnail: null, sortOrder: 1, planCourses: [],
        })

        const result = await getCourseById('c1')

        expect(result).toMatchObject({ id: 'c1', plans: [] })
    })

    it('returns null when the course is not found', async () => {
        mockCourseFindFirst.mockResolvedValue(null)
        expect(await getCourseById('missing')).toBeNull()
    })
})

const mockCourseVideo = (userProgress: Array<{ watched: boolean; progressSecs: number }>) => ({
    video: { ...baseVideo, userProgress },
})

describe('getCourseVideos', () => {
    it('returns null when the course does not exist or is unpublished', async () => {
        mockCourseFindFirst.mockResolvedValue(null)

        expect(await getCourseVideos('missing', null, 10, 0)).toBeNull()
        expect(mockCourseVideoFindMany).not.toHaveBeenCalled()
    })

    it('passes null userId → { take: 0 } include to findMany', async () => {
        mockCourseFindFirst.mockResolvedValue({ id: 'course_1', isFree: false, teaserVideoId: null })
        mockCourseVideoFindMany.mockResolvedValue([mockCourseVideo([])])
        mockCourseVideoCount.mockResolvedValue(1)

        await getCourseVideos('course_1', null, 10, 0)

        expect(mockCourseFindFirst).toHaveBeenCalledWith({
            where: { id: 'course_1', isPublished: true },
            select: { id: true, isFree: true, teaserVideoId: true, releaseMode: true, videoReleaseDayCount: true },
        })
        expect(mockCourseVideoFindMany).toHaveBeenCalledWith({
            where: { courseId: 'course_1' },
            orderBy: { position: 'asc' },
            take: 10,
            skip: 0,
            include: { video: { include: { userProgress: { take: 0 } } } },
        })
        expect(mockCourseVideoCount).toHaveBeenCalledWith({ where: { courseId: 'course_1' } })
    })

    it('passes non-null userId → user-scoped include to findMany', async () => {
        mockCourseFindFirst.mockResolvedValue({ id: 'course_1', isFree: false, teaserVideoId: null })
        mockCourseVideoFindMany.mockResolvedValue([mockCourseVideo([])])
        mockCourseVideoCount.mockResolvedValue(1)

        await getCourseVideos('course_1', 'clerk_123', 10, 0)

        expect(mockCourseVideoFindMany).toHaveBeenCalledWith({
            where: { courseId: 'course_1' },
            orderBy: { position: 'asc' },
            take: 10,
            skip: 0,
            include: {
                video: {
                    include: {
                        userProgress: {
                            where: { user: { clerkUserId: 'clerk_123' } },
                            take: 1,
                        },
                    },
                },
            },
        })
        expect(mockCourseVideoCount).toHaveBeenCalledWith({ where: { courseId: 'course_1' } })
    })

    it('maps userProgress data into each video result', async () => {
        mockCourseFindFirst.mockResolvedValue({ id: 'course_1', isFree: false, teaserVideoId: null })
        mockCourseVideoFindMany.mockResolvedValue([
            mockCourseVideo([{ watched: true, progressSecs: 60 }]),
        ])
        mockCourseVideoCount.mockResolvedValue(1)

        const { videos } = await getCourseVideos('course_1', 'clerk_123', 10, 0)

        expect(videos[0].watched).toBe(true)
        expect(videos[0].progressSecs).toBe(60)
    })

    describe('isLocked', () => {
        const twoVideos = [
            mockCourseVideo([]),
            { video: { ...baseVideo, id: 'v2', userProgress: [] } },
        ]

        it('unlocks only the teaser video for anonymous users on a paid course', async () => {
            mockCourseFindFirst.mockResolvedValue({ id: 'course_1', isFree: false, teaserVideoId: 'v2' })
            mockCourseVideoFindMany.mockResolvedValue(twoVideos)
            mockCourseVideoCount.mockResolvedValue(2)

            const { videos } = await getCourseVideos('course_1', null, 10, 0)

            expect(videos.map((v) => v.isLocked)).toEqual([true, false])
            // locked videos never expose their URL; the teaser keeps its own
            expect(videos[0].url).toBeNull()
            expect(videos[1].url).toBe('https://example.com/v1')
            expect(userHasAccessToCourse).not.toHaveBeenCalled()
        })

        it('unlocks every video on a free course, even without auth', async () => {
            mockCourseFindFirst.mockResolvedValue({ id: 'course_1', isFree: true, teaserVideoId: null })
            mockCourseVideoFindMany.mockResolvedValue(twoVideos)
            mockCourseVideoCount.mockResolvedValue(2)

            const { videos } = await getCourseVideos('course_1', null, 10, 0)

            expect(videos.every((v) => v.isLocked === false)).toBe(true)
            expect(videos.every((v) => v.url === 'https://example.com/v1')).toBe(true)
        })

        it('unlocks every video for a signed-in user with course access', async () => {
            mockCourseFindFirst.mockResolvedValue({ id: 'course_1', isFree: false, teaserVideoId: null })
            mockCourseVideoFindMany.mockResolvedValue(twoVideos)
            mockCourseVideoCount.mockResolvedValue(2)
            vi.mocked(userHasAccessToCourse).mockResolvedValue(true)

            const { videos } = await getCourseVideos('course_1', 'clerk_123', 10, 0)

            expect(videos.every((v) => v.isLocked === false)).toBe(true)
            expect(videos.every((v) => v.url === 'https://example.com/v1')).toBe(true)
            expect(userHasAccessToCourse).toHaveBeenCalledWith('clerk_123', 'course_1')
        })

        it('locks every video for a signed-in user without course access on a paid course', async () => {
            mockCourseFindFirst.mockResolvedValue({ id: 'course_1', isFree: false, teaserVideoId: null })
            mockCourseVideoFindMany.mockResolvedValue(twoVideos)
            mockCourseVideoCount.mockResolvedValue(2)
            vi.mocked(userHasAccessToCourse).mockResolvedValue(false)

            const { videos } = await getCourseVideos('course_1', 'clerk_123', 10, 0)

            expect(videos.every((v) => v.isLocked === true)).toBe(true)
            // no URLs leak for content the caller cannot watch
            expect(videos.every((v) => v.url === null)).toBe(true)
        })
    })
})

describe('getPublicCourseVideo', () => {
    it('returns not_found when the course does not exist or is unpublished', async () => {
        mockCourseFindFirst.mockResolvedValue(null)

        expect(await getPublicCourseVideo('missing', 'v1')).toEqual({ status: 'not_found' })
    })

    it('returns not_found when the video is not part of the course', async () => {
        mockCourseFindFirst.mockResolvedValue({ isFree: false, teaserVideoId: null })
        mockCourseVideoFindFirst.mockResolvedValue(null)

        expect(await getPublicCourseVideo('course_1', 'v1')).toEqual({ status: 'not_found' })
    })

    it('returns forbidden when the course is paid and the video is not the teaser', async () => {
        mockCourseFindFirst.mockResolvedValue({ isFree: false, teaserVideoId: 'v2' })
        mockCourseVideoFindFirst.mockResolvedValue({ video: baseVideo })

        expect(await getPublicCourseVideo('course_1', 'v1')).toEqual({ status: 'forbidden' })
    })

    it('returns the video when it is the course teaser', async () => {
        mockCourseFindFirst.mockResolvedValue({ isFree: false, teaserVideoId: 'v1' })
        mockCourseVideoFindFirst.mockResolvedValue({ video: baseVideo })

        expect(await getPublicCourseVideo('course_1', 'v1')).toEqual({ status: 'ok', video: baseVideo })

        expect(mockCourseFindFirst).toHaveBeenCalledWith({
            where: { id: 'course_1', isPublished: true },
            select: { isFree: true, teaserVideoId: true },
        })
        expect(mockCourseVideoFindFirst).toHaveBeenCalledWith({
            where: { courseId: 'course_1', videoId: 'v1' },
            include: { video: { select: { id: true, title: true, url: true, thumbnail: true } } },
        })
    })

    it('returns not_found when the course is missing even if the video exists', async () => {
        // The course lookup comes back empty; the video lookup would succeed.
        // The not_found short-circuit must run before touching course.isFree.
        mockCourseFindFirst.mockResolvedValueOnce(null)
        mockCourseVideoFindFirst.mockResolvedValue({ video: baseVideo })

        expect(await getPublicCourseVideo('course_1', 'v1')).toEqual({ status: 'not_found' })
    })

    it('returns the video when the course is free', async () => {
        mockCourseFindFirst.mockResolvedValue({ isFree: true, teaserVideoId: null })
        mockCourseVideoFindFirst.mockResolvedValue({ video: baseVideo })

        expect(await getPublicCourseVideo('course_1', 'v1')).toEqual({ status: 'ok', video: baseVideo })
    })
})

describe('isVideoInCourse', () => {
    it('returns true when the video is linked to the course', async () => {
        mockCourseVideoFindFirst.mockResolvedValue({ videoId: 'v1' })

        expect(await isVideoInCourse('course_1', 'v1')).toBe(true)
        expect(mockCourseVideoFindFirst).toHaveBeenCalledWith({
            where: { courseId: 'course_1', videoId: 'v1' },
            select: { videoId: true },
        })
    })

    it('returns false when the video is not linked to the course', async () => {
        mockCourseVideoFindFirst.mockResolvedValue(null)

        expect(await isVideoInCourse('course_1', 'v1')).toBe(false)
    })
})

describe('getCourseVideoById', () => {
    it('returns null when the course video does not exist', async () => {
        mockCourseVideoFindFirst.mockResolvedValue(null)
        expect(await getCourseVideoById('course_1', 'v_missing', 'clerk_123')).toBeNull()
    })

    it('passes null userId → { take: 0 } include to findFirst', async () => {
        mockCourseVideoFindFirst.mockResolvedValue(mockCourseVideo([]))

        await getCourseVideoById('course_1', 'v1', null)

        expect(mockCourseVideoFindFirst).toHaveBeenCalledWith({
            where: { courseId: 'course_1', videoId: 'v1' },
            include: { video: { include: { userProgress: { take: 0 } } } },
        })
    })

    it('passes non-null userId → user-scoped include to findFirst', async () => {
        mockCourseVideoFindFirst.mockResolvedValue(mockCourseVideo([]))

        await getCourseVideoById('course_1', 'v1', 'clerk_123')

        expect(mockCourseVideoFindFirst).toHaveBeenCalledWith({
            where: { courseId: 'course_1', videoId: 'v1' },
            include: {
                video: {
                    include: {
                        userProgress: {
                            where: { user: { clerkUserId: 'clerk_123' } },
                            take: 1,
                        },
                    },
                },
            },
        })
    })

    it('maps userProgress data from the found video', async () => {
        mockCourseVideoFindFirst.mockResolvedValue(
            mockCourseVideo([{ watched: true, progressSecs: 90 }]),
        )

        const result = await getCourseVideoById('course_1', 'v1', 'clerk_123')

        expect(result?.watched).toBe(true)
        expect(result?.progressSecs).toBe(90)
    })
})

describe('getCourseVideos (daily_drip)', () => {
    const cohortStart = new Date('2027-01-18T00:00:00.000Z')
    const dripCourse = {
        id: 'course_1',
        isFree: false,
        teaserVideoId: null,
        releaseMode: 'daily_drip',
        videoReleaseDayCount: 3,
    }
    // Rows satisfy both the paged findMany (uses .video) and the rank lookup
    // findMany (uses .videoId) the drip path performs.
    const dripRows = [
        { videoId: 'v1', position: 1, video: { ...baseVideo, id: 'v1', userProgress: [] } },
        { videoId: 'v2', position: 2, video: { ...baseVideo, id: 'v2', userProgress: [] } },
        { videoId: 'v3', position: 3, video: { ...baseVideo, id: 'v3', userProgress: [] } },
    ]

    beforeEach(() => {
        mockCourseFindFirst.mockResolvedValue(dripCourse)
        mockCourseVideoFindMany.mockResolvedValue(dripRows)
        mockCourseVideoCount.mockResolvedValue(3)
        vi.mocked(userHasAccessToCourse).mockResolvedValue(true)
        mockSubscriptionFindFirst.mockResolvedValue({ cohortStartDate: cohortStart })
    })

    afterEach(() => {
        vi.useRealTimers()
    })

    it('locks every video and exposes releasedAt dates before the cohort starts', async () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date('2027-01-17T12:00:00Z'))

        const { videos } = await getCourseVideos('course_1', 'clerk_123', 10, 0)

        expect(videos.every((v) => v.isLocked)).toBe(true)
        expect(videos.every((v) => v.url === null)).toBe(true)
        expect(videos.map((v) => v.releasedAt)).toEqual([
            '2027-01-18T00:00:00.000Z',
            '2027-01-19T00:00:00.000Z',
            '2027-01-20T00:00:00.000Z',
        ])
    })

    it('unlocks only the videos released so far mid-course', async () => {
        vi.useFakeTimers()
        // Cohort day 2 (Jan 19) → videos 1 and 2 released, video 3 not yet.
        vi.setSystemTime(new Date('2027-01-19T09:00:00Z'))

        const { videos } = await getCourseVideos('course_1', 'clerk_123', 10, 0)

        expect(videos.map((v) => v.isLocked)).toEqual([false, false, true])
        expect(videos[0].url).toBe('https://example.com/v1')
        expect(videos[2].url).toBeNull()
        expect(videos[2].releasedAt).toBe('2027-01-20T00:00:00.000Z')
    })

    it('unlocks everything after the cohort has finished', async () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date('2027-02-15T09:00:00Z'))

        const { videos } = await getCourseVideos('course_1', 'clerk_123', 10, 0)

        expect(videos.every((v) => v.isLocked === false)).toBe(true)
    })

    it('treats a subscription without a cohort as instant access on a drip course', async () => {
        mockSubscriptionFindFirst.mockResolvedValue({ cohortStartDate: null })
        vi.useFakeTimers()
        vi.setSystemTime(new Date('2026-12-01T09:00:00Z'))

        const { videos } = await getCourseVideos('course_1', 'clerk_123', 10, 0)

        expect(videos.every((v) => v.isLocked === false)).toBe(true)
        expect(videos.every((v) => v.releasedAt === null)).toBe(true)
    })

    it('keeps non-enrolled users fully locked with no releasedAt', async () => {
        vi.mocked(userHasAccessToCourse).mockResolvedValue(false)
        vi.useFakeTimers()
        vi.setSystemTime(new Date('2027-01-19T09:00:00Z'))

        const { videos } = await getCourseVideos('course_1', 'clerk_123', 10, 0)

        expect(videos.every((v) => v.isLocked === true)).toBe(true)
        expect(videos.every((v) => v.releasedAt === null)).toBe(true)
        expect(mockSubscriptionFindFirst).not.toHaveBeenCalled()
    })
})

describe('getCurrentPlanForCourse', () => {
    afterEach(() => {
        vi.useRealTimers()
    })

    const earlyPlan = {
        id: 'early', name: 'Early', pricePence: 2500, isFree: false, isActive: true,
        billingInterval: null, cohortMode: 'fixed_date',
        cohortStartDate: new Date('2027-01-18T00:00:00.000Z'),
    }
    const latePlan = {
        id: 'late', name: 'Late', pricePence: 2500, isFree: false, isActive: true,
        billingInterval: null, cohortMode: 'purchase_date', cohortStartDate: null,
    }

    it('returns undefined when the course does not exist', async () => {
        mockCourseFindFirst.mockResolvedValue(null)
        expect(await getCurrentPlanForCourse('missing')).toBeUndefined()
    })

    it('returns null when the course has no active plans', async () => {
        mockCourseFindFirst.mockResolvedValue({ id: 'c1', releaseMode: 'instant', videoReleaseDayCount: null })
        mockPlanCourseFindMany.mockResolvedValue([])
        expect(await getCurrentPlanForCourse('c1')).toBeNull()
    })

    it('offers the early plan while a drip cohort is still running', async () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date('2027-01-20T09:00:00Z'))
        mockCourseFindFirst.mockResolvedValue({ id: 'c1', releaseMode: 'daily_drip', videoReleaseDayCount: 14 })
        mockPlanCourseFindMany.mockResolvedValue([{ plan: earlyPlan }, { plan: latePlan }])

        expect(await getCurrentPlanForCourse('c1')).toMatchObject({ id: 'early' })
    })

    it('offers the late plan once the cohort has finished', async () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date('2027-06-01T09:00:00Z'))
        mockCourseFindFirst.mockResolvedValue({ id: 'c1', releaseMode: 'daily_drip', videoReleaseDayCount: 14 })
        mockPlanCourseFindMany.mockResolvedValue([{ plan: earlyPlan }, { plan: latePlan }])

        expect(await getCurrentPlanForCourse('c1')).toMatchObject({ id: 'late' })
    })

    it('falls back to the cheapest priced plan for non-drip courses', async () => {
        mockCourseFindFirst.mockResolvedValue({ id: 'c1', releaseMode: 'instant', videoReleaseDayCount: null })
        mockPlanCourseFindMany.mockResolvedValue([
            { plan: { id: 'p1', name: 'P1', pricePence: 3000, isFree: false, isActive: true, billingInterval: null } },
            { plan: { id: 'p2', name: 'P2', pricePence: 2000, isFree: false, isActive: true, billingInterval: null } },
        ])

        expect(await getCurrentPlanForCourse('c1')).toMatchObject({ id: 'p2' })
    })

    it('queries the course and its active linked plans', async () => {
        mockCourseFindFirst.mockResolvedValue({ id: 'c1', releaseMode: 'instant', videoReleaseDayCount: null })
        mockPlanCourseFindMany.mockResolvedValue([])

        await getCurrentPlanForCourse('c1')

        expect(mockCourseFindFirst).toHaveBeenCalledWith({
            where: { id: 'c1', isPublished: true },
            select: { id: true, releaseMode: true, videoReleaseDayCount: true },
        })
        expect(mockPlanCourseFindMany).toHaveBeenCalledWith({
            where: { courseId: 'c1', plan: { isActive: true } },
            select: {
                plan: {
                    select: {
                        id: true, name: true, pricePence: true, billingInterval: true,
                        isFree: true, isActive: true, cohortMode: true, cohortStartDate: true,
                    },
                },
            },
        })
    })

    it('prefers the newest open cohort when several fixed_date plans are linked', async () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date('2027-06-01T09:00:00Z'))
        mockCourseFindFirst.mockResolvedValue({ id: 'c1', releaseMode: 'daily_drip', videoReleaseDayCount: 14 })
        // Both cohorts open on Jun 1 (end Jun 3 and Jun 11); newest wins.
        const older = { ...earlyPlan, id: 'older', cohortStartDate: new Date('2027-05-20T00:00:00.000Z') }
        const newer = { ...earlyPlan, id: 'newer', cohortStartDate: new Date('2027-05-28T00:00:00.000Z') }
        mockPlanCourseFindMany.mockResolvedValue([{ plan: older }, { plan: newer }])

        expect(await getCurrentPlanForCourse('c1')).toMatchObject({ id: 'newer' })
    })

    it('ignores a fixed_date plan without a cohort start date', async () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date('2027-06-01T09:00:00Z'))
        mockCourseFindFirst.mockResolvedValue({ id: 'c1', releaseMode: 'daily_drip', videoReleaseDayCount: 14 })
        const broken = { ...earlyPlan, id: 'broken', cohortStartDate: null }
        mockPlanCourseFindMany.mockResolvedValue([{ plan: broken }, { plan: latePlan }])

        expect(await getCurrentPlanForCourse('c1')).toMatchObject({ id: 'late' })
    })

    it('switches to the late plan at the exact cohort end instant', async () => {
        vi.useFakeTimers()
        // dayCount 3, cohort starts 2027-01-18 (GMT) → end = 2027-01-21T00:00Z exactly.
        vi.setSystemTime(new Date('2027-01-21T00:00:00.000Z'))
        mockCourseFindFirst.mockResolvedValue({ id: 'c1', releaseMode: 'daily_drip', videoReleaseDayCount: 3 })
        mockPlanCourseFindMany.mockResolvedValue([{ plan: earlyPlan }, { plan: latePlan }])

        expect(await getCurrentPlanForCourse('c1')).toMatchObject({ id: 'late' })
    })

    it('falls back to the cheapest priced plan when the cohort ended and no late plan exists', async () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date('2027-06-01T09:00:00Z'))
        mockCourseFindFirst.mockResolvedValue({ id: 'c1', releaseMode: 'daily_drip', videoReleaseDayCount: 3 })
        const endedEarly = { ...earlyPlan, cohortStartDate: new Date('2027-05-01T00:00:00.000Z') } // ended May 4
        const dear = { id: 'dear', name: 'D', pricePence: 2000, isFree: false, isActive: true, billingInterval: null }
        const cheap = { id: 'cheap', name: 'C', pricePence: 1000, isFree: false, isActive: true, billingInterval: null }
        mockPlanCourseFindMany.mockResolvedValue([{ plan: endedEarly }, { plan: dear }, { plan: cheap }])

        expect(await getCurrentPlanForCourse('c1')).toMatchObject({ id: 'cheap' })
    })

    it('prefers a free plan when nothing is priced', async () => {
        mockCourseFindFirst.mockResolvedValue({ id: 'c1', releaseMode: 'instant', videoReleaseDayCount: null })
        const codeOnly = { id: 'code', name: 'Code', pricePence: null, isFree: false, isActive: true, billingInterval: null }
        const free = { id: 'free', name: 'Free', pricePence: 0, isFree: true, isActive: true, billingInterval: null }
        mockPlanCourseFindMany.mockResolvedValue([{ plan: codeOnly }, { plan: free }])

        expect(await getCurrentPlanForCourse('c1')).toMatchObject({ id: 'free' })
    })

    it('falls back to the first non-free plan when nothing else qualifies', async () => {
        mockCourseFindFirst.mockResolvedValue({ id: 'c1', releaseMode: 'instant', videoReleaseDayCount: null })
        const codeOnly = { id: 'code', name: 'Code', pricePence: null, isFree: false, isActive: true, billingInterval: null }
        mockPlanCourseFindMany.mockResolvedValue([{ plan: codeOnly }])

        expect(await getCurrentPlanForCourse('c1')).toMatchObject({ id: 'code' })
    })

    it('skips cohort windows on non-drip courses', async () => {
        // An instant course must ignore cohort windows entirely: the cheap
        // plan wins on price even though the early plan's cohort would be
        // "open" right now.
        mockCourseFindFirst.mockResolvedValue({ id: 'c1', releaseMode: 'instant', videoReleaseDayCount: 14 })
        const futureEarly = { ...earlyPlan, pricePence: 3000 }
        const cheap = { id: 'cheap', name: 'C', pricePence: 1000, isFree: false, isActive: true, billingInterval: null }
        mockPlanCourseFindMany.mockResolvedValue([{ plan: futureEarly }, { plan: cheap }])

        expect(await getCurrentPlanForCourse('c1')).toMatchObject({ id: 'cheap' })
    })
})

describe('getCourseVideos (drip exclusions & fallbacks)', () => {
    afterEach(() => {
        vi.useRealTimers()
    })

    it('ignores cohort scheduling on instant-release courses even when a cohort is stamped', async () => {
        mockCourseFindFirst.mockResolvedValue({ id: 'course_1', isFree: false, teaserVideoId: null, releaseMode: 'instant', videoReleaseDayCount: 3 })
        mockCourseVideoFindMany.mockResolvedValue([
            { videoId: 'v1', position: 1, video: { ...baseVideo, id: 'v1', userProgress: [] } },
            { videoId: 'v2', position: 2, video: { ...baseVideo, id: 'v2', userProgress: [] } },
        ])
        mockCourseVideoCount.mockResolvedValue(2)
        vi.mocked(userHasAccessToCourse).mockResolvedValue(true)
        // A future cohort that must NOT be consulted on an instant course.
        mockSubscriptionFindFirst.mockResolvedValue({ cohortStartDate: new Date('2027-01-18T00:00:00.000Z') })
        vi.useFakeTimers()
        vi.setSystemTime(new Date('2026-12-01T09:00:00Z'))

        const { videos } = await getCourseVideos('course_1', 'clerk_123', 10, 0)

        expect(videos.every((v) => v.isLocked === false)).toBe(true)
        expect(videos.every((v) => v.releasedAt === null)).toBe(true)
        expect(mockSubscriptionFindFirst).not.toHaveBeenCalled()
    })

    it('keeps the course teaser unlocked on a drip course while lessons drip', async () => {
        mockCourseFindFirst.mockResolvedValue({ id: 'course_1', isFree: false, teaserVideoId: 'v2', releaseMode: 'daily_drip', videoReleaseDayCount: 3 })
        mockCourseVideoFindMany.mockResolvedValue([
            { videoId: 'v1', position: 1, video: { ...baseVideo, id: 'v1', userProgress: [] } },
            { videoId: 'v2', position: 2, video: { ...baseVideo, id: 'v2', userProgress: [] } },
            { videoId: 'v3', position: 3, video: { ...baseVideo, id: 'v3', userProgress: [] } },
        ])
        mockCourseVideoCount.mockResolvedValue(3)
        vi.mocked(userHasAccessToCourse).mockResolvedValue(true)
        // Cohort starts tomorrow → zero lessons released today.
        mockSubscriptionFindFirst.mockResolvedValue({ cohortStartDate: new Date('2027-01-19T00:00:00.000Z') })
        vi.useFakeTimers()
        vi.setSystemTime(new Date('2027-01-18T09:00:00Z'))

        const { videos } = await getCourseVideos('course_1', 'clerk_123', 10, 0)

        expect(videos.map((v) => v.isLocked)).toEqual([true, false, true])
        expect(videos[1].url).toBe('https://example.com/v1') // teaser keeps its URL
        expect(videos[0].releasedAt).toBe('2027-01-19T00:00:00.000Z')
        expect(videos[2].releasedAt).toBe('2027-01-21T00:00:00.000Z')
    })

    it('falls back to the video count when videoReleaseDayCount is not configured', async () => {
        mockCourseFindFirst.mockResolvedValue({ id: 'course_1', isFree: false, teaserVideoId: null, releaseMode: 'daily_drip', videoReleaseDayCount: null })
        mockCourseVideoFindMany.mockResolvedValue([
            { videoId: 'v1', position: 1, video: { ...baseVideo, id: 'v1', userProgress: [] } },
            { videoId: 'v2', position: 2, video: { ...baseVideo, id: 'v2', userProgress: [] } },
            { videoId: 'v3', position: 3, video: { ...baseVideo, id: 'v3', userProgress: [] } },
        ])
        mockCourseVideoCount.mockResolvedValue(3)
        vi.mocked(userHasAccessToCourse).mockResolvedValue(true)
        mockSubscriptionFindFirst.mockResolvedValue({ cohortStartDate: new Date('2027-01-18T00:00:00.000Z') })
        vi.useFakeTimers()
        vi.setSystemTime(new Date('2027-01-19T09:00:00Z')) // cohort day 2 → 2 released

        const { videos } = await getCourseVideos('course_1', 'clerk_123', 10, 0)

        expect(videos.map((v) => v.isLocked)).toEqual([false, false, true])
    })
})

describe('admin course reads', () => {
    const adminCourseFixture = {
        id: 'course_1',
        title: 'Admin Course',
        description: null,
        thumbnail: null,
        sortOrder: 1,
        isFree: false,
        isPublished: false,
        teaserVideo: null,
        planCourses: [{ plan: { id: 'plan_1', name: 'P', pricePence: 100, billingInterval: null, isFree: false, isActive: true } }],
        _count: { courseVideos: 3 },
    }

    describe('getAdminCourses', () => {
        it('maps isPublished and videoCount and strips the _count join', async () => {
            mockCourseFindMany.mockResolvedValue([adminCourseFixture])
            mockCourseCount.mockResolvedValue(1)

            const result = await getAdminCourses(20, 0)

            expect(mockCourseFindMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    take: 20,
                    skip: 0,
                    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
                }),
            )
            expect(result.total).toBe(1)
            expect(result.courses[0]).toMatchObject({
                id: 'course_1',
                title: 'Admin Course',
                isPublished: false,
                videoCount: 3,
                plans: [{ id: 'plan_1' }],
            })
            expect(result.courses[0]).not.toHaveProperty('_count')
        })
    })

    describe('getAdminCourseById', () => {
        it('returns null for an unknown course', async () => {
            mockCourseFindFirst.mockResolvedValue(null)

            expect(await getAdminCourseById('nope')).toBeNull()
        })

        it('maps a draft course with its video count', async () => {
            mockCourseFindFirst.mockResolvedValue(adminCourseFixture)

            const result = await getAdminCourseById('course_1')

            expect(mockCourseFindFirst).toHaveBeenCalledWith(
                expect.objectContaining({ where: { id: 'course_1' } }),
            )
            expect(result).toMatchObject({
                id: 'course_1',
                isPublished: false,
                videoCount: 3,
            })
            expect(result).not.toHaveProperty('_count')
        })
    })
})
