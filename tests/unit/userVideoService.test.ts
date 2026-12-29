import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'

vi.mock('../../src/lib/prisma.js', () => ({
    getPrismaClient: vi.fn(),
}))

import { getPrismaClient } from '../../src/lib/prisma.js'
import {
    userHasAccessToVideo,
    upsertVideoProgress,
    buildVideoAccessWhere,
    isVideoReleasedForUser,
    getCourseCohortStart,
} from '../../src/services/userVideoService.js'

const mockCourseVideoFindFirst = vi.fn()
const mockCourseVideoCount = vi.fn()
const mockSubscriptionFindFirst = vi.fn()
const mockUserFindUniqueOrThrow = vi.fn()
const mockUserVideoProgressUpsert = vi.fn()

beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getPrismaClient).mockReturnValue({
        courseVideo: { findFirst: mockCourseVideoFindFirst, count: mockCourseVideoCount },
        subscription: { findFirst: mockSubscriptionFindFirst },
        user: { findUniqueOrThrow: mockUserFindUniqueOrThrow },
        userVideoProgress: { upsert: mockUserVideoProgressUpsert },
    } as any)
})

describe('isVideoReleasedForUser', () => {
    const cohortStart = new Date('2027-01-18T00:00:00.000Z')

    afterEach(() => {
        vi.useRealTimers()
    })

    function dripCourseVideo(position: number) {
        mockCourseVideoFindFirst.mockResolvedValue({
            position,
            course: { releaseMode: 'daily_drip', videoReleaseDayCount: 3 },
        })
    }

    it('returns false when the video is not part of the course', async () => {
        mockCourseVideoFindFirst.mockResolvedValue(null)

        expect(await isVideoReleasedForUser('clerk_123', 'course_1', 'v1')).toBe(false)
    })

    it('returns true for any video on a non-drip course', async () => {
        mockCourseVideoFindFirst.mockResolvedValue({
            position: 3,
            course: { releaseMode: 'instant', videoReleaseDayCount: null },
        })

        expect(await isVideoReleasedForUser('clerk_123', 'course_1', 'v1')).toBe(true)
    })

    it('returns false when the user has no subscription on a drip course', async () => {
        dripCourseVideo(1)
        mockSubscriptionFindFirst.mockResolvedValue(null)

        expect(await isVideoReleasedForUser('clerk_123', 'course_1', 'v1')).toBe(false)
    })

    it('returns false before the cohort starts (early buyer)', async () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date('2027-01-17T12:00:00Z'))
        dripCourseVideo(1)
        mockSubscriptionFindFirst.mockResolvedValue({ cohortStartDate: cohortStart })
        mockCourseVideoCount.mockResolvedValue(0)

        expect(await isVideoReleasedForUser('clerk_123', 'course_1', 'v1')).toBe(false)
    })

    it('returns true for a released video mid-course and false for an unreleased one', async () => {
        vi.useFakeTimers()
        // Cohort day 2 → videos at rank 1-2 released, rank 3 not.
        vi.setSystemTime(new Date('2027-01-19T09:00:00Z'))
        mockSubscriptionFindFirst.mockResolvedValue({ cohortStartDate: cohortStart })

        dripCourseVideo(2)
        mockCourseVideoCount.mockResolvedValue(1) // rank 2
        expect(await isVideoReleasedForUser('clerk_123', 'course_1', 'v2')).toBe(true)

        dripCourseVideo(3)
        mockCourseVideoCount.mockResolvedValue(2) // rank 3
        expect(await isVideoReleasedForUser('clerk_123', 'course_1', 'v3')).toBe(false)
    })

    it('returns true for the course teaser on a drip course (free sample, never drip-locked)', async () => {
        vi.useFakeTimers()
        // Before the cohort starts — the teaser is still the free sample.
        vi.setSystemTime(new Date('2027-01-17T12:00:00Z'))
        mockCourseVideoFindFirst.mockResolvedValue({
            position: 4,
            course: { releaseMode: 'daily_drip', videoReleaseDayCount: 3, teaserVideoId: 'teaser-1' },
        })
        mockSubscriptionFindFirst.mockResolvedValue({ cohortStartDate: cohortStart })

        expect(await isVideoReleasedForUser('clerk_123', 'course_1', 'teaser-1')).toBe(true)
    })

    it('returns true for every video when the subscription has no cohort', async () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date('2026-12-01T09:00:00Z'))
        dripCourseVideo(3)
        mockSubscriptionFindFirst.mockResolvedValue({ cohortStartDate: null })

        expect(await isVideoReleasedForUser('clerk_123', 'course_1', 'v3')).toBe(true)
    })

    it('looks up the course video with the fields the drip check needs', async () => {
        dripCourseVideo(1)
        mockSubscriptionFindFirst.mockResolvedValue({ cohortStartDate: null })

        await isVideoReleasedForUser('clerk_123', 'course_1', 'v1')

        expect(mockCourseVideoFindFirst).toHaveBeenCalledWith({
            where: { courseId: 'course_1', videoId: 'v1' },
            select: {
                position: true,
                course: { select: { releaseMode: true, videoReleaseDayCount: true, teaserVideoId: true } },
            },
        })
    })

    it('falls back to the course video count when videoReleaseDayCount is null', async () => {
        vi.useFakeTimers()
        // Cohort Jan 18, now Jan 19 → 2 videos released.
        vi.setSystemTime(new Date('2027-01-19T09:00:00Z'))
        mockCourseVideoFindFirst.mockResolvedValue({
            position: 2,
            course: { releaseMode: 'daily_drip', videoReleaseDayCount: null, teaserVideoId: null },
        })
        mockSubscriptionFindFirst.mockResolvedValue({ cohortStartDate: new Date('2027-01-18T00:00:00.000Z') })
        mockCourseVideoCount.mockResolvedValue(2)

        expect(await isVideoReleasedForUser('clerk_123', 'course_1', 'v2')).toBe(true)
        expect(mockCourseVideoCount).toHaveBeenCalledWith({ where: { courseId: 'course_1' } })
    })

    it('falls back to the count when videoReleaseDayCount is undefined', async () => {
        vi.useFakeTimers()
        // Cohort Jan 18, now Jan 19 → 2 videos released.
        vi.setSystemTime(new Date('2027-01-19T09:00:00Z'))
        mockCourseVideoFindFirst.mockResolvedValue({
            position: 2,
            course: { releaseMode: 'daily_drip', videoReleaseDayCount: undefined, teaserVideoId: null },
        })
        mockSubscriptionFindFirst.mockResolvedValue({ cohortStartDate: new Date('2027-01-18T00:00:00.000Z') })
        mockCourseVideoCount.mockResolvedValue(2)

        expect(await isVideoReleasedForUser('clerk_123', 'course_1', 'v2')).toBe(true)
    })
})

describe('getCourseCohortStart', () => {
    it('returns undefined when the user has no active subscription on the course', async () => {
        mockSubscriptionFindFirst.mockResolvedValue(null)

        expect(await getCourseCohortStart('clerk_123', 'course_1')).toBeUndefined()
        expect(mockSubscriptionFindFirst).toHaveBeenCalledWith({
            where: {
                user: { clerkUserId: 'clerk_123' },
                status: { in: ['active', 'trialing'] },
                AND: [
                    { OR: [{ currentPeriodStart: null }, { currentPeriodStart: { lte: expect.any(Date) } }] },
                    { OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { gte: expect.any(Date) } }] },
                ],
                plan: { planCourses: { some: { courseId: 'course_1' } } },
            },
            orderBy: { cohortStartDate: { sort: 'asc', nulls: 'first' } },
            select: { cohortStartDate: true },
        })
    })

    it('returns null when the subscription carries no cohort', async () => {
        mockSubscriptionFindFirst.mockResolvedValue({ cohortStartDate: null })
        expect(await getCourseCohortStart('clerk_123', 'course_1')).toBeNull()
    })

    it('returns the stamped cohort start date', async () => {
        const cohort = new Date('2027-01-18T00:00:00.000Z')
        mockSubscriptionFindFirst.mockResolvedValue({ cohortStartDate: cohort })
        expect(await getCourseCohortStart('clerk_123', 'course_1')).toBe(cohort)
    })
})

describe('userHasAccessToVideo', () => {
    it('returns true when the user has an active subscription granting access', async () => {
        mockCourseVideoFindFirst.mockResolvedValue({ id: 'cv1', videoId: 'v1' })

        const result = await userHasAccessToVideo('clerk_123', 'v1')

        expect(result).toBe(true)
        expect(mockCourseVideoFindFirst).toHaveBeenCalledWith(
            expect.objectContaining({ where: expect.objectContaining({ videoId: 'v1' }) }),
        )
    })

    it('returns false when no matching course video is found', async () => {
        mockCourseVideoFindFirst.mockResolvedValue(null)

        const result = await userHasAccessToVideo('clerk_123', 'v1')

        expect(result).toBe(false)
    })
})

describe('upsertVideoProgress', () => {
    const progressResult = { videoId: 'v1', watched: true, progressSecs: 120, updatedAt: new Date() }

    it('returns null when the courseVideo does not exist', async () => {
        mockCourseVideoFindFirst.mockResolvedValue(null)

        const result = await upsertVideoProgress('clerk_123', 'course_1', 'v1', { watched: true })

        expect(result).toBeNull()
        expect(mockCourseVideoFindFirst).toHaveBeenCalledWith({
            where: { courseId: 'course_1', videoId: 'v1' },
        })
        expect(mockUserFindUniqueOrThrow).not.toHaveBeenCalled()
        expect(mockUserVideoProgressUpsert).not.toHaveBeenCalled()
    })

    it('upserts progress with provided data when courseVideo exists', async () => {
        mockCourseVideoFindFirst.mockResolvedValue({ id: 'cv1' })
        mockUserFindUniqueOrThrow.mockResolvedValue({ id: 'user_uuid' })
        mockUserVideoProgressUpsert.mockResolvedValue(progressResult)

        const result = await upsertVideoProgress('clerk_123', 'course_1', 'v1', {
            watched: true,
            progressSecs: 120,
        })

        expect(mockUserFindUniqueOrThrow).toHaveBeenCalledWith({ where: { clerkUserId: 'clerk_123' } })
        expect(mockUserVideoProgressUpsert).toHaveBeenCalledWith({
            where: { userId_videoId: { userId: 'user_uuid', videoId: 'v1' } },
            update: { watched: true, progressSecs: 120 },
            create: { userId: 'user_uuid', videoId: 'v1', watched: true, progressSecs: 120 },
            select: { videoId: true, watched: true, progressSecs: true, updatedAt: true },
        })
        expect(result).toEqual(progressResult)
    })

    it('defaults watched to false and progressSecs to 0 in create when not provided', async () => {
        mockCourseVideoFindFirst.mockResolvedValue({ id: 'cv1' })
        mockUserFindUniqueOrThrow.mockResolvedValue({ id: 'user_uuid' })
        mockUserVideoProgressUpsert.mockResolvedValue(progressResult)

        await upsertVideoProgress('clerk_123', 'course_1', 'v1', {})

        expect(mockUserVideoProgressUpsert).toHaveBeenCalledWith(
            expect.objectContaining({
                create: expect.objectContaining({ watched: false, progressSecs: 0 }),
            }),
        )
    })
})

describe('buildVideoAccessWhere', () => {
    it('sets videoId at the top level', () => {
        const where = buildVideoAccessWhere('clerk_123', 'video_1')
        expect(where.videoId).toBe('video_1')
    })

    it('requires the course to be published', () => {
        const where = buildVideoAccessWhere('clerk_123', 'video_1')
        expect(where.course.isPublished).toBe(true)
    })

    it('nests the subscription filter inside course.planCourses.some.plan.subscriptions.some', () => {
        const where = buildVideoAccessWhere('clerk_123', 'video_1')
        const subscriptionFilter = where.course.planCourses.some.plan.subscriptions.some
        expect(subscriptionFilter.user).toEqual({ clerkUserId: 'clerk_123' })
        expect(subscriptionFilter.status.in).toHaveLength(2)
        expect(subscriptionFilter.AND).toHaveLength(2)
    })
})
