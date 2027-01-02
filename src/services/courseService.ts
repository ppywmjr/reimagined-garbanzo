import { getPrismaClient } from '../lib/prisma.js'
import { userHasAccessToCourse } from './userCoursesService.js'
import { getCourseCohortStart, releaseDateForPosition } from './userVideoService.js'
import { addLondonDays, releasedCountFor } from '../lib/videoRelease.js'

const courseSelect = {
  id: true,
  title: true,
  description: true,
  thumbnail: true,
  sortOrder: true,
  isFree: true,
  isUnlisted: true,
} as const

/** Fields exposed for a course's free teaser video on public responses. */
const teaserVideoSelect = {
  id: true,
  title: true,
  url: true,
  thumbnail: true,
} as const

/**
 * Commercial summary of a plan, attached to course responses so the front end
 * can render catalogue cards and course-detail subscribe actions without
 * walking the plan↔course join itself. Prices belong to plans (a course can
 * belong to several plans), hence the array.
 */
const planSummarySelect = {
  id: true,
  name: true,
  pricePence: true,
  billingInterval: true,
  isFree: true,
  isActive: true,
} as const

const courseWithPlansSelect = {
  ...courseSelect,
  teaserVideo: { select: teaserVideoSelect },
  planCourses: {
    where: { plan: { isActive: true } },
    select: { plan: { select: planSummarySelect } },
  },
} as const

/** Flattens the planCourses join into a `plans` array on the course payload. */
export function mapCourseWithPlans(course: {
  id: string
  title: string
  description: string | null
  thumbnail: string | null
  sortOrder: number
  isFree: boolean
  isUnlisted: boolean
  teaserVideo: {
    id: string
    title: string
    url: string
    thumbnail: string
  } | null
  planCourses: Array<{ plan: Record<string, unknown> }>
}) {
  const { planCourses, ...courseFields } = course
  return {
    ...courseFields,
    plans: planCourses.map(({ plan }) => plan),
  }
}

export async function createCourse(data: {
  title: string
  description?: string
  thumbnail?: string
  sortOrder?: number
  isPublished?: boolean
  isFree?: boolean
  isUnlisted?: boolean
}) {
  return getPrismaClient().course.create({
    data: {
      title: data.title,
      description: data.description ?? undefined,
      thumbnail: data.thumbnail ?? undefined,
      sortOrder: data.sortOrder ?? 0,
      isPublished: data.isPublished ?? false,
      isFree: data.isFree ?? false,
      isUnlisted: data.isUnlisted ?? false,
    },
  })
}

export async function patchCourse(id: string, data: {
  title?: string
  description?: string
  thumbnail?: string
  sortOrder?: number
  isPublished?: boolean
  isFree?: boolean
  isUnlisted?: boolean
  teaserVideoId?: string | null
}) {
  return getPrismaClient().course.update({
    where: { id },
    data,
  })
}

/** Whether the video is linked to the course via the course_videos join. */
export async function isVideoInCourse(courseId: string, videoId: string): Promise<boolean> {
  const courseVideo = await getPrismaClient().courseVideo.findFirst({
    where: { courseId, videoId },
    select: { videoId: true },
  })
  return courseVideo !== null
}

export function buildUserProgressInclude(clerkUserId: string | null) {
  return clerkUserId
    ? { where: { user: { clerkUserId } }, take: 1 as const }
    : { take: 0 as const }
}

export function mapVideoResult(video: {
  id: string
  title: string
  url: string
  thumbnail: string
  userProgress: Array<{ watched: boolean; progressSecs: number }>
}) {
  const { userProgress, ...videoFields } = video
  return {
    id: videoFields.id,
    title: videoFields.title,
    url: videoFields.url,
    thumbnail: videoFields.thumbnail,
    watched: userProgress[0]?.watched ?? false,
    progressSecs: userProgress[0]?.progressSecs ?? 0,
  }
}

/**
 * Public catalogue listing. Excludes drafts *and* unlisted courses: an
 * unlisted course is only reachable via its direct link (`getCourseById`),
 * never through any list (see project-planning/unlisted-courses/PLAN.md, D2).
 */
export async function getAllCourses(limit: number, offset: number) {
  const where = { isPublished: true, isUnlisted: false }
  const [courses, total] = await Promise.all([
    getPrismaClient().course.findMany({
      where,
      select: courseWithPlansSelect,
      take: limit,
      skip: offset,
      // sortOrder is the publish order; createdAt breaks ties deterministically
      // (courses default to sortOrder 0, and Postgres leaves ties unordered).
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    }),
    getPrismaClient().course.count({ where }),
  ])
  return { courses: courses.map(mapCourseWithPlans), total }
}

export async function getCourseById(id: string) {
  const course = await getPrismaClient().course.findFirst({
    where: { id, isPublished: true },
    select: courseWithPlansSelect,
  })
  return course ? mapCourseWithPlans(course) : null
}

/** Admin-facing course select: everything the public select carries, plus
 *  the publication flag (the admin area manages drafts) and the video count
 *  for the catalogue table. */
const adminCourseSelect = {
  ...courseWithPlansSelect,
  isPublished: true,
  _count: { select: { courseVideos: true } },
} as const

/**
 * All courses for the admin area — published *and* unpublished. Never used
 * by public routes; `getAllCourses` keeps its `isPublished` filter.
 */
export async function getAdminCourses(limit: number, offset: number) {
  const [courses, total] = await Promise.all([
    getPrismaClient().course.findMany({
      select: adminCourseSelect,
      take: limit,
      skip: offset,
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    }),
    getPrismaClient().course.count(),
  ])
  return {
    courses: courses.map(({ _count, ...course }) => ({
      ...mapCourseWithPlans(course),
      isPublished: course.isPublished,
      videoCount: _count.courseVideos,
    })),
    total,
  }
}

/** Single course for the admin area, published or not. Null when unknown. */
export async function getAdminCourseById(id: string) {
  const course = await getPrismaClient().course.findFirst({
    where: { id },
    select: adminCourseSelect,
  })
  if (!course) return null
  const { _count, ...courseFields } = course
  return {
    ...mapCourseWithPlans(courseFields),
    isPublished: courseFields.isPublished,
    videoCount: _count.courseVideos,
  }
}

/**
 * The plan the front end should offer for checkout right now.
 *
 * Drip courses sell two same-priced plans — an early plan (fixed cohort date)
 * and a late plan (cohort starts at purchase). Which one is "current" depends
 * on the date window:
 *
 * - While a fixed-cohort plan's cohort is still releasing videos (now < cohort
 *   start + dayCount London-days), that plan is current (newest open cohort
 *   wins if several are linked).
 * - Once the cohort has finished, a `purchase_date` plan is current (late
 *   sign-ups get their own private cohort).
 * - Otherwise (non-drip courses, or no window-matching plan) falls back to
 *   the same rule the front end uses: cheapest priced plan, else free, else
 *   the first non-free plan.
 *
 * Returns `undefined` when the course does not exist, `null` when it has no
 * active plans, otherwise the selected plan summary.
 */
export async function getCurrentPlanForCourse(
  courseId: string,
): Promise<Record<string, unknown> | null | undefined> {
  const db = getPrismaClient()

  const course = await db.course.findFirst({
    where: { id: courseId, isPublished: true },
    select: { id: true, releaseMode: true, videoReleaseDayCount: true },
  })
  if (!course) return undefined

  const links = await db.planCourse.findMany({
    where: { courseId, plan: { isActive: true } },
    select: {
      plan: {
        select: { ...planSummarySelect, cohortMode: true, cohortStartDate: true },
      },
    },
  })
  const plans = links.map((link) => link.plan)
  // NB: an empty plan list falls through to the fallback chain below, which
  // also yields null — no separate empty check needed.

  if (course.releaseMode === 'daily_drip') {
    const now = new Date()
    const dayCount = course.videoReleaseDayCount ?? 0
    const openCohortPlans = plans
      .filter((p) => p.cohortMode === 'fixed_date' && p.cohortStartDate !== null)
      .filter((p) => addLondonDays(p.cohortStartDate as Date, dayCount) > now)
      .sort(
        (a, b) => (b.cohortStartDate as Date).getTime() - (a.cohortStartDate as Date).getTime(),
      )
    if (openCohortPlans.length > 0) return openCohortPlans[0]

    const latePlan = plans.find((p) => p.cohortMode === 'purchase_date')
    if (latePlan) return latePlan
  }

  // Generic fallback (mirrors the front-end pickCoursePlan rule).
  const priced = plans
    .filter((p) => !p.isFree && typeof p.pricePence === 'number')
    .sort((a, b) => (a.pricePence as number) - (b.pricePence as number))
  if (priced.length > 0) return priced[0]
  const free = plans.find((p) => p.isFree)
  if (free) return free
  return plans.find((p) => !p.isFree) ?? null
}

/**
 * A video in this course is unlocked for the caller when:
 * - the course is free (everyone), or
 * - the caller has an active subscription covering the course, or
 * - the video is the course's teaser video (free sample for everyone).
 *
 * On `daily_drip` courses an enrolled caller additionally only sees videos
 * released so far for their cohort: one video per London-timezone day from
 * their cohort start (fixed date for early buyers, purchase day for late
 * buyers). Unreleased videos stay locked and carry `releasedAt` — the instant
 * they become watchable — so the front end can render "Unlocks {date}".
 *
 * Locked videos are returned with `url: null` — the listing carries only the
 * preview metadata (title/thumbnail). The raw video URL must never leave the
 * server for content the caller cannot watch, or the isLocked flag would be
 * advisory only.
 */
export async function getCourseVideos(courseId: string, clerkUserId: string | null, limit: number, offset: number) {
  const db = getPrismaClient()

  const course = await db.course.findFirst({
    where: { id: courseId, isPublished: true },
    select: { id: true, isFree: true, teaserVideoId: true, releaseMode: true, videoReleaseDayCount: true },
  })
  if (!course) return null

  const [courseVideos, total, hasCourseAccess] = await Promise.all([
    db.courseVideo.findMany({
      where: { courseId },
      orderBy: { position: 'asc' },
      take: limit,
      skip: offset,
      include: {
        video: {
          include: {
            userProgress: buildUserProgressInclude(clerkUserId),
          },
        },
      },
    }),
    db.courseVideo.count({ where: { courseId } }),
    clerkUserId ? userHasAccessToCourse(clerkUserId, courseId) : Promise.resolve(false),
  ])

  const isDrip = course.releaseMode === 'daily_drip'

  // Drip scheduling: for enrolled users, resolve their most generous cohort
  // and how many videos it has released so far.
  let cohortStart: Date | null = null
  let releasedCount = Number.POSITIVE_INFINITY
  if (isDrip && hasCourseAccess && clerkUserId) {
    const cohort = await getCourseCohortStart(clerkUserId, courseId)
    cohortStart = cohort ?? null
    const totalSlots = course.videoReleaseDayCount ?? total
    releasedCount = releasedCountFor(cohortStart, totalSlots, new Date())
  }

  return {
    videos: courseVideos.map(({ position, video }) => {
      // Positions are 1-based and contiguous (seeding convention): the
      // position IS the release slot, so cohort day N releases position N+1.
      // Free-course videos and the course teaser stay unlocked regardless of
      // drip scheduling — the drip only narrows the paid lesson catalogue.
      const freeOrTeaser = course.isFree || video.id === course.teaserVideoId
      // Drip only narrows enrolled users' unreleased lessons: free/teaser
      // videos are never locked (ternary below), and non-enrolled users are
      // locked regardless (!hasCourseAccess), so neither needs to be in the
      // drip condition itself.
      const dripLocked = isDrip && position > releasedCount
      const locked = freeOrTeaser ? false : !hasCourseAccess || dripLocked
      const releasedAt = isDrip ? releaseDateForPosition(cohortStart, position) : null
      return {
        ...mapVideoResult(video),
        url: locked ? null : video.url,
        isLocked: locked,
        releasedAt,
      }
    }),
    total,
  }
}

export type PublicVideoResult =
  | { status: 'ok'; video: { id: string; title: string; url: string; thumbnail: string } }
  | { status: 'not_found' }
  | { status: 'forbidden' }

/**
 * Public (unauthenticated) access to a single course video, used by the watch
 * page for logged-out visitors. Allowed only when the course is published and
 * the video is either on a free course or the course's teaser video. No
 * progress fields are returned — progress tracking requires authentication.
 */
export async function getPublicCourseVideo(courseId: string, videoId: string): Promise<PublicVideoResult> {
  const db = getPrismaClient()

  const course = await db.course.findFirst({
    where: { id: courseId, isPublished: true },
    select: { isFree: true, teaserVideoId: true },
  })
  if (!course) return { status: 'not_found' }

  const courseVideo = await db.courseVideo.findFirst({
    where: { courseId, videoId },
    include: { video: { select: teaserVideoSelect } },
  })
  if (!courseVideo) return { status: 'not_found' }

  if (!course.isFree && course.teaserVideoId !== videoId) {
    return { status: 'forbidden' }
  }

  return { status: 'ok', video: courseVideo.video }
}

export async function getCourseVideoById(courseId: string, videoId: string, clerkUserId: string | null) {
  const courseVideo = await getPrismaClient().courseVideo.findFirst({
    where: { courseId, videoId },
    include: {
      video: {
        include: {
          userProgress: buildUserProgressInclude(clerkUserId),
        },
      },
    },
  })

  if (!courseVideo) return null

  return mapVideoResult(courseVideo.video)
}