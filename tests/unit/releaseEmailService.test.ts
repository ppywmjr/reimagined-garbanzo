import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'

vi.mock('../../src/lib/prisma.js', () => ({
  getPrismaClient: vi.fn(),
}))

vi.mock('../../src/services/emailService.js', () => ({
  sendEmail: vi.fn(),
}))

import { getPrismaClient } from '../../src/lib/prisma.js'
import { sendEmail } from '../../src/services/emailService.js'
import { runReleaseEmails } from '../../src/services/releaseEmailService.js'

const COHORT_START = '2027-01-18T00:00:00.000Z' // London midnight, Jan 18 2027

const mockCourseFindMany = vi.fn()
const mockSubscriptionFindMany = vi.fn()
const mockReleaseEmailFindMany = vi.fn()
const mockReleaseEmailCreate = vi.fn()

function applyMocks() {
  vi.mocked(getPrismaClient).mockReturnValue({
    course: { findMany: mockCourseFindMany },
    subscription: { findMany: mockSubscriptionFindMany },
    releaseEmail: { findMany: mockReleaseEmailFindMany, create: mockReleaseEmailCreate },
  } as any)
}

function dripCourse(videoCount = 3) {
  return {
    id: 'course-1',
    title: 'Flutters',
    videoReleaseDayCount: videoCount,
    courseVideos: Array.from({ length: videoCount }, (_, i) => ({
      position: i + 1,
      video: { id: `video-${i + 1}`, title: `Video ${i + 1}` },
    })),
  }
}

function dripSub(id: string, email: string, createdAt: string, cohortStart = COHORT_START) {
  return {
    id,
    createdAt: new Date(createdAt),
    cohortStartDate: new Date(cohortStart),
    user: { email },
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  applyMocks()
  mockCourseFindMany.mockResolvedValue([dripCourse()])
  mockSubscriptionFindMany.mockResolvedValue([])
  mockReleaseEmailFindMany.mockResolvedValue([])
  mockReleaseEmailCreate.mockResolvedValue({})
  vi.mocked(sendEmail).mockResolvedValue('email-id')
  delete process.env.DRIP_EMAIL_DRY_RUN
})

afterEach(() => {
  vi.restoreAllMocks()
  delete process.env.DRIP_EMAIL_DRY_RUN
})

describe('runReleaseEmails', () => {
  it('returns zeroed counts when there are no drip courses', async () => {
    mockCourseFindMany.mockResolvedValue([])

    const result = await runReleaseEmails(new Date('2027-01-20T06:00:00Z'))

    expect(result).toEqual({ sent: 0, failed: 0, skipped: 0, dryRun: false, courses: 0, subscriptions: 0 })
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('only queries published daily_drip courses', async () => {
    mockCourseFindMany.mockResolvedValue([])

    await runReleaseEmails(new Date('2027-01-20T06:00:00Z'))

    expect(mockCourseFindMany).toHaveBeenCalledWith({
      where: { releaseMode: 'daily_drip', isPublished: true },
      select: expect.any(Object),
    })
  })

  it('emails an early buyer about every video released since their purchase', async () => {
    // Cohort starts Jan 18; by Jan 20 all 3 videos are released.
    mockSubscriptionFindMany.mockResolvedValue([
      dripSub('sub-1', 'early@example.com', '2027-01-17T10:00:00Z'),
    ])

    const result = await runReleaseEmails(new Date('2027-01-20T06:00:00Z'))

    expect(result.sent).toBe(3)
    expect(result.failed).toBe(0)
    expect(mockReleaseEmailCreate).toHaveBeenCalledTimes(3)
    expect(sendEmail).toHaveBeenCalledTimes(3)
    const firstCall = vi.mocked(sendEmail).mock.calls[0][0]
    expect(firstCall.to).toBe('early@example.com')
    expect(firstCall.subject).toContain('Video 1')
  })

  it('does not send catch-up emails for videos released before purchase (mid-course buyer)', async () => {
    // Bought midday Jan 19 (cohort day 2): videos 1-2 were already released,
    // only video 3 (released Jan 20 midnight) should be emailed.
    mockSubscriptionFindMany.mockResolvedValue([
      dripSub('sub-2', 'mid@example.com', '2027-01-19T12:00:00Z'),
    ])

    const result = await runReleaseEmails(new Date('2027-01-20T06:00:00Z'))

    expect(result.sent).toBe(1)
    expect(result.skipped).toBe(2)
    expect(sendEmail).toHaveBeenCalledTimes(1)
    expect(vi.mocked(sendEmail).mock.calls[0][0].subject).toContain('Video 3')
  })

  it('never emails the same (subscription, video) pair twice (idempotent re-runs)', async () => {
    mockSubscriptionFindMany.mockResolvedValue([
      dripSub('sub-1', 'early@example.com', '2027-01-17T10:00:00Z'),
    ])
    // Videos 1 and 2 were already emailed by an earlier run.
    mockReleaseEmailFindMany.mockResolvedValue([
      { subscriptionId: 'sub-1', videoId: 'video-1' },
      { subscriptionId: 'sub-1', videoId: 'video-2' },
    ])

    const result = await runReleaseEmails(new Date('2027-01-20T06:00:00Z'))

    expect(result.sent).toBe(1)
    expect(result.skipped).toBe(2)
    expect(sendEmail).toHaveBeenCalledTimes(1)
    expect(vi.mocked(sendEmail).mock.calls[0][0].subject).toContain('Video 3')
  })

  it('records a failure without aborting the run and leaves no row (retry next run)', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockSubscriptionFindMany.mockResolvedValue([
      dripSub('sub-1', 'fail@example.com', '2027-01-17T10:00:00Z'),
      dripSub('sub-2', 'ok@example.com', '2027-01-17T10:00:00Z'),
    ])
    vi.mocked(sendEmail).mockImplementation(async (input) => {
      if (input.to === 'fail@example.com') throw new Error('resend down')
      return 'email-id'
    })

    const result = await runReleaseEmails(new Date('2027-01-20T06:00:00Z'))

    // 3 videos × 2 subs = 6 attempts; 3 for fail@example.com all failed.
    expect(result.failed).toBe(3)
    expect(result.sent).toBe(3)
    // Only the successful sends recorded rows.
    expect(mockReleaseEmailCreate).toHaveBeenCalledTimes(3)
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('failed to email'), expect.any(Error))
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Video 1'), expect.any(Error))
    errorSpy.mockRestore()
  })

  it('dry run logs instead of sending and records nothing', async () => {
    process.env.DRIP_EMAIL_DRY_RUN = 'true'
    mockSubscriptionFindMany.mockResolvedValue([
      dripSub('sub-1', 'early@example.com', '2027-01-17T10:00:00Z'),
    ])
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    const result = await runReleaseEmails(new Date('2027-01-20T06:00:00Z'))

    expect(result.dryRun).toBe(true)
    expect(result.sent).toBe(3)
    expect(sendEmail).not.toHaveBeenCalled()
    expect(mockReleaseEmailCreate).not.toHaveBeenCalled()
    // Assert the FIRST log call's full content: a later call (day 2/3) would
    // still match "(day 1)" if the day arithmetic were mutated, so any-call
    // matching would not kill that mutant.
    const logged = logSpy.mock.calls.map((call) => call[0] as string)
    expect(logged).toHaveLength(3)
    expect(logged[0]).toContain('would email early@example.com')
    expect(logged[0]).toContain('(day 1)')
    expect(logged[0]).toContain('Flutters')
  })

  it('skips subscriptions without a cohort and courses without videos', async () => {
    mockCourseFindMany.mockResolvedValue([
      { ...dripCourse(0), id: 'empty-course' },
      dripCourse(),
    ])
    mockSubscriptionFindMany.mockResolvedValue([])

    const result = await runReleaseEmails(new Date('2027-01-20T06:00:00Z'))

    expect(result.courses).toBe(2)
    expect(result.sent).toBe(0)
    // The empty course is skipped before querying subscriptions.
    expect(mockSubscriptionFindMany).toHaveBeenCalledTimes(1)
  })
})

describe('query shapes and email content', () => {
  const now = new Date('2027-01-20T06:00:00Z')

  beforeEach(() => {
    mockSubscriptionFindMany.mockResolvedValue([
      dripSub('sub-1', 'early@example.com', '2027-01-17T10:00:00Z'),
    ])
  })

  it('queries published drip courses with their videos in position order', async () => {
    await runReleaseEmails(now)

    expect(mockCourseFindMany).toHaveBeenCalledWith({
      where: { releaseMode: 'daily_drip', isPublished: true },
      select: {
        id: true,
        title: true,
        videoReleaseDayCount: true,
        courseVideos: {
          orderBy: { position: 'asc' },
          select: { position: true, video: { select: { id: true, title: true } } },
        },
      },
    })
  })

  it('selects active cohort-stamped subscriptions on drip plans for the course', async () => {
    await runReleaseEmails(now)

    expect(mockSubscriptionFindMany).toHaveBeenCalledWith({
      where: {
        status: { in: ['active', 'trialing'] },
        cohortStartDate: { not: null },
        OR: [{ currentPeriodStart: null }, { currentPeriodStart: { lte: now } }],
        AND: [{ OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { gte: now } }] }],
        plan: { releaseMode: 'daily_drip', planCourses: { some: { courseId: 'course-1' } } },
      },
      select: {
        id: true,
        createdAt: true,
        cohortStartDate: true,
        user: { select: { email: true } },
      },
    })
    expect(mockReleaseEmailFindMany).toHaveBeenCalledWith({
      where: { courseId: 'course-1' },
      select: { subscriptionId: true, videoId: true },
    })
  })

  it('records the sent row with the release day index', async () => {
    await runReleaseEmails(now)

    expect(mockReleaseEmailCreate).toHaveBeenCalledWith({
      data: { subscriptionId: 'sub-1', videoId: 'video-1', courseId: 'course-1', dayIndex: 0 },
    })
  })

  it('sends the announcement with the exact day label and copy', async () => {
    await runReleaseEmails(now)

    const call = vi.mocked(sendEmail).mock.calls[0][0]
    expect(call.to).toBe('early@example.com')
    expect(call.subject).toBe('New video available: Video 1')
    expect(call.text).toBe(
      'A new video from "Flutters" is available to watch:\n\n' +
        'Video 1 (Day 1 of 3)\n\n' +
        'Log in to start watching. New videos are released one per day — the next one arrives tomorrow.',
    )
    expect(call.html.replace(/\s+/g, ' ')).toBe(
      '<p>A new video from <strong>Flutters</strong> is available to watch:</p> ' +
        '<p><strong>Video 1</strong> <em>(Day 1 of 3)</em></p> ' +
        '<p>Log in to start watching. New videos are released one per day — the next one arrives tomorrow.</p>',
    )
  })

  it('counts the subscriptions it processed', async () => {
    const result = await runReleaseEmails(now)
    expect(result.subscriptions).toBe(1)
  })

  it('skips the done-set query when a course has no subscriptions', async () => {
    mockSubscriptionFindMany.mockResolvedValue([])
    const result = await runReleaseEmails(now)
    expect(result.sent).toBe(0)
    expect(mockReleaseEmailFindMany).not.toHaveBeenCalled()
  })

  it('falls back to the video count when videoReleaseDayCount is null', async () => {
    mockCourseFindMany.mockResolvedValue([{ ...dripCourse(), videoReleaseDayCount: null }])
    const result = await runReleaseEmails(now)
    expect(result.sent).toBe(3)
  })

  it('caps eligible videos at the video count even when dayCount exceeds it', async () => {
    mockCourseFindMany.mockResolvedValue([{ ...dripCourse(), videoReleaseDayCount: 5 }])
    mockSubscriptionFindMany.mockResolvedValue([
      dripSub('sub-1', 'early@example.com', '2027-01-09T10:00:00Z', '2027-01-10T00:00:00.000Z'),
    ])
    const result = await runReleaseEmails(now)
    // releasedCount clamps to dayCount 5, but only 3 videos exist → 3 emails, no crash
    expect(result.sent).toBe(3)
  })

  it('skips a video released at the exact purchase instant', async () => {
    mockSubscriptionFindMany.mockResolvedValue([
      {
        id: 'sub-x',
        createdAt: new Date('2027-01-18T00:00:00.000Z'),
        cohortStartDate: new Date('2027-01-18T00:00:00.000Z'),
        user: { email: 'x@x.com' },
      },
    ])
    const result = await runReleaseEmails(now)
    // Video 1 released at the purchase instant → skipped; videos 2-3 emailed.
    expect(result.sent).toBe(2)
  })
})