import { getPrismaClient } from '../lib/prisma.js'
import { activeSubscriptionFilter } from '../lib/subscriptionFilter.js'
import { releasedCountFor, videoReleaseDate } from '../lib/videoRelease.js'

export function buildVideoAccessWhere(clerkUserId: string, videoId: string) {
  return {
    videoId,
    course: {
      isPublished: true,
      planCourses: {
        some: {
          plan: {
            subscriptions: {
              some: activeSubscriptionFilter(clerkUserId),
            },
          },
        },
      },
    },
  }
}

export async function userHasAccessToVideo(clerkUserId: string, videoId: string): Promise<boolean> {
  const courseVideo = await getPrismaClient().courseVideo.findFirst({
    where: buildVideoAccessWhere(clerkUserId, videoId),
  })
  return courseVideo !== null
}

/**
 * The most generous drip cohort for a user on a course.
 *
 * Returns:
 * - `undefined` — the user has no active subscription covering the course;
 * - `null` — a subscription exists but carries no cohort (instant release,
 *   or a non-drip plan linked to the course);
 * - a `Date` — the earliest cohort start date among their active subscriptions
 *   (earliest start = most videos released = most generous, so a user with
 *   subscriptions to both a fixed-cohort and a purchase-cohort plan always
 *   gets the better of the two).
 */
export async function getCourseCohortStart(
  clerkUserId: string,
  courseId: string,
): Promise<Date | null | undefined> {
  const sub = await getPrismaClient().subscription.findFirst({
    where: {
      ...activeSubscriptionFilter(clerkUserId),
      plan: { planCourses: { some: { courseId } } },
    },
    orderBy: { cohortStartDate: { sort: 'asc', nulls: 'first' } },
    select: { cohortStartDate: true },
  })
  if (!sub) return undefined
  return sub.cohortStartDate
}

/**
 * Total number of daily release slots for a course: the configured
 * `videoReleaseDayCount` when set, otherwise the actual video count.
 */
async function getReleaseSlotCount(courseId: string, configured: number | null): Promise<number> {
  if (configured !== null && configured !== undefined) {
    return configured
  }
  return getPrismaClient().courseVideo.count({ where: { courseId } })
}

/**
 * Whether a specific video has been released for a user on a drip course.
 *
 * Non-drip courses always return true (access is subscription-level, checked
 * separately). For drip courses the video's rank within the course must be
 * within the user's released count for their most generous cohort.
 */
export async function isVideoReleasedForUser(
  clerkUserId: string,
  courseId: string,
  videoId: string,
): Promise<boolean> {
  const db = getPrismaClient()

  const courseVideo = await db.courseVideo.findFirst({
    where: { courseId, videoId },
    select: {
      position: true,
      course: { select: { releaseMode: true, videoReleaseDayCount: true, teaserVideoId: true } },
    },
  })
  if (!courseVideo) return false
  if (courseVideo.course.releaseMode !== 'daily_drip') return true
  // The teaser is the free sample — never drip-locked, matching the listing.
  if (courseVideo.course.teaserVideoId === videoId) return true

  const cohortStart = await getCourseCohortStart(clerkUserId, courseId)
  if (cohortStart === undefined) return false // no subscription → nothing released

  const totalSlots = await getReleaseSlotCount(courseId, courseVideo.course.videoReleaseDayCount)
  const releasedCount = releasedCountFor(cohortStart, totalSlots, new Date())
  // Positions are 1-based and contiguous (seeding convention), so the
  // position IS the release slot: cohort day N releases position N+1.
  return courseVideo.position <= releasedCount
}

/**
 * The instant a video is released for a cohort, for API responses (`releasedAt`).
 * Returns null for instant-release courses or when there is no cohort date.
 */
export function releaseDateForPosition(
  cohortStart: Date | null,
  rank: number,
): string | null {
  const date = videoReleaseDate(cohortStart, rank)
  return date ? date.toISOString() : null
}

export async function upsertVideoProgress(
  clerkUserId: string,
  courseId: string,
  videoId: string,
  data: { watched?: boolean; progressSecs?: number }
) {
  const db = getPrismaClient()

  const courseVideo = await db.courseVideo.findFirst({ where: { courseId, videoId } })
  if (!courseVideo) return null

  const user = await db.user.findUniqueOrThrow({ where: { clerkUserId } })
  return db.userVideoProgress.upsert({
    where: { userId_videoId: { userId: user.id, videoId } },
    update: data,
    create: { userId: user.id, videoId, watched: data.watched ?? false, progressSecs: data.progressSecs ?? 0 },
    select: { videoId: true, watched: true, progressSecs: true, updatedAt: true },
  })
}
