import { getPrismaClient } from '../lib/prisma.js'

const courseSelect = {
  id: true,
  title: true,
  description: true,
  thumbnail: true,
  sortOrder: true,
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
}) {
  return getPrismaClient().course.create({
    data: {
      title: data.title,
      description: data.description ?? undefined,
      thumbnail: data.thumbnail ?? undefined,
      sortOrder: data.sortOrder ?? 0,
      isPublished: data.isPublished ?? false,
    },
  })
}

export async function patchCourse(id: string, data: {
  title?: string
  description?: string
  thumbnail?: string
  sortOrder?: number
  isPublished?: boolean
}) {
  return getPrismaClient().course.update({
    where: { id },
    data,
  })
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

export async function getCourseVideos(courseId: string, clerkUserId: string | null, limit: number, offset: number) {
  const [courseVideos, total] = await Promise.all([
    getPrismaClient().courseVideo.findMany({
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
    getPrismaClient().courseVideo.count({ where: { courseId } }),
  ])

  return {
    videos: courseVideos.map(({ video }) => mapVideoResult(video)),
    total,
  }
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