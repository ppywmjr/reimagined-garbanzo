import { getPrismaClient } from '../lib/prisma.js'
import { userHasAccessToCourse } from './userCoursesService.js'

const courseSelect = {
  id: true,
  title: true,
  description: true,
  thumbnail: true,
  sortOrder: true,
  isFree: true,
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
}) {
  return getPrismaClient().course.create({
    data: {
      title: data.title,
      description: data.description ?? undefined,
      thumbnail: data.thumbnail ?? undefined,
      sortOrder: data.sortOrder ?? 0,
      isPublished: data.isPublished ?? false,
      isFree: data.isFree ?? false,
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

export async function getAllCourses(limit: number, offset: number) {
  const [courses, total] = await Promise.all([
    getPrismaClient().course.findMany({
      where: { isPublished: true },
      select: courseWithPlansSelect,
      take: limit,
      skip: offset,
      orderBy: { sortOrder: 'asc' },
    }),
    getPrismaClient().course.count({ where: { isPublished: true } }),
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

/**
 * A video in this course is unlocked for the caller when:
 * - the course is free (everyone), or
 * - the caller has an active subscription covering the course, or
 * - the video is the course's teaser video (free sample for everyone).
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
    select: { id: true, isFree: true, teaserVideoId: true },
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

  const isUnlocked = (videoId: string) =>
    course.isFree || hasCourseAccess || videoId === course.teaserVideoId

  return {
    videos: courseVideos.map(({ video }) => {
      const locked = !isUnlocked(video.id)
      return {
        ...mapVideoResult(video),
        url: locked ? null : video.url,
        isLocked: locked,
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