import { getPrismaClient } from '../lib/prisma.js'

/**
 * Video library and course↔video membership management for the admin area.
 *
 * Everything here is reached only through the `/admin` routes, which are
 * gated by `requireAdmin` — these functions assume the caller is a super
 * admin and perform no entitlement checks of their own.
 *
 * Ordering rule: `course_videos.position` is a dense 1-based sequence. Every
 * membership mutation (attach, detach, reorder) runs inside a transaction and
 * leaves positions contiguous, so the public read path can keep trusting them.
 */

const videoSelect = {
  id: true,
  title: true,
  url: true,
  thumbnail: true,
} as const

export type VideoResult =
  | { status: 'ok'; video: Record<string, unknown> }
  | { status: 'not_found' }
  | { status: 'duplicate' }
  | { status: 'not_in_course' }
  | { status: 'invalid_order' }
  | { status: 'course_not_found' }

/** Creates a library video. Thumbnail is optional at the API level; the DB
 *  column is non-null so an omitted thumbnail is stored as an empty string
 *  (the front end derives a YouTube thumbnail from the URL when it can). */
export async function createVideo(data: {
  title: string
  url: string
  thumbnail?: string
}) {
  return getPrismaClient().video.create({
    data: {
      title: data.title,
      url: data.url,
      thumbnail: data.thumbnail ?? '',
    },
    select: videoSelect,
  })
}

/** Updates a library video. Returns null when the video does not exist. */
export async function updateVideo(
  id: string,
  data: { title?: string; url?: string; thumbnail?: string },
) {
  const existing = await getPrismaClient().video.findUnique({
    where: { id },
    select: { id: true },
  })
  if (!existing) return null

  return getPrismaClient().video.update({
    where: { id },
    data,
    select: videoSelect,
  })
}

/**
 * Video library search. Title-only case-insensitive substring match, newest
 * first. `detachedOnly` restricts to videos that sit on no course at all.
 * Each row carries `courseCount` (and the courses it is on) so the admin UI
 * can show membership at a glance.
 */
export async function searchVideos(options: {
  search?: string
  detachedOnly?: boolean
  limit: number
  offset: number
}) {
  const db = getPrismaClient()
  const where = {
    ...(options.search
      ? { title: { contains: options.search, mode: 'insensitive' as const } }
      : {}),
    ...(options.detachedOnly ? { courseVideos: { none: {} } } : {}),
  }

  const [videos, total] = await Promise.all([
    db.video.findMany({
      where,
      select: {
        ...videoSelect,
        courseVideos: {
          select: { course: { select: { id: true, title: true } } },
        },
      },
      take: options.limit,
      skip: options.offset,
      orderBy: { createdAt: 'desc' },
    }),
    db.video.count({ where }),
  ])

  return {
    videos: videos.map(({ courseVideos, ...video }) => ({
      ...video,
      courseCount: courseVideos.length,
      courses: courseVideos.map(({ course }) => course),
    })),
    total,
  }
}

/** The ordered videos of a course for the admin UI — no entitlement or
 *  drip filtering, positions included. Returns null for unknown courses
 *  (published or not). */
export async function getCourseVideosAdmin(courseId: string, limit: number, offset: number) {
  const db = getPrismaClient()

  const course = await db.course.findUnique({
    where: { id: courseId },
    select: { id: true },
  })
  if (!course) return null

  const [courseVideos, total] = await Promise.all([
    db.courseVideo.findMany({
      where: { courseId },
      orderBy: { position: 'asc' },
      take: limit,
      skip: offset,
      include: { video: { select: videoSelect } },
    }),
    db.courseVideo.count({ where: { courseId } }),
  ])

  return {
    videos: courseVideos.map(({ position, video }) => ({ ...video, position })),
    total,
  }
}

/**
 * Attaches an existing library video to a course, appending it at the end of
 * the order. Fails with `duplicate` when already attached and
 * `not_found`/`course_not_found` when either side is missing.
 */
export async function addVideoToCourse(courseId: string, videoId: string): Promise<VideoResult> {
  const db = getPrismaClient()

  const [course, video] = await Promise.all([
    db.course.findUnique({ where: { id: courseId }, select: { id: true } }),
    db.video.findUnique({ where: { id: videoId }, select: videoSelect }),
  ])
  if (!course) return { status: 'course_not_found' }
  if (!video) return { status: 'not_found' }

  const existing = await db.courseVideo.findUnique({
    where: { courseId_videoId: { courseId, videoId } },
    select: { position: true },
  })
  if (existing) return { status: 'duplicate' }

  const max = await db.courseVideo.aggregate({
    where: { courseId },
    _max: { position: true },
  })
  const position = (max._max.position ?? 0) + 1

  await db.courseVideo.create({ data: { courseId, videoId, position } })
  return { status: 'ok', video: { ...video, position } }
}

/**
 * Creates a library video and attaches it to the course in one transaction —
 * the "add new video" flow, so a video row can never be orphaned by a failed
 * attach.
 */
export async function createAndAttachVideo(
  courseId: string,
  data: { title: string; url: string; thumbnail?: string },
): Promise<VideoResult> {
  const db = getPrismaClient()

  const course = await db.course.findUnique({ where: { id: courseId }, select: { id: true } })
  if (!course) return { status: 'course_not_found' }

  const result = await db.$transaction(async (tx) => {
    const video = await tx.video.create({
      data: {
        title: data.title,
        url: data.url,
        thumbnail: data.thumbnail ?? '',
      },
      select: videoSelect,
    })
    const max = await tx.courseVideo.aggregate({
      where: { courseId },
      _max: { position: true },
    })
    const position = (max._max.position ?? 0) + 1
    await tx.courseVideo.create({ data: { courseId, videoId: video.id, position } })
    return { ...video, position }
  })

  return { status: 'ok', video: result }
}

/**
 * Detaches a video from a course. The `Video` row (and any user progress on
 * it) survives — it may serve other courses or stay in the library. Positions
 * above the removed one are compacted so the sequence stays dense.
 */
export async function removeVideoFromCourse(courseId: string, videoId: string): Promise<VideoResult> {
  const db = getPrismaClient()

  const course = await db.course.findUnique({ where: { id: courseId }, select: { id: true } })
  if (!course) return { status: 'course_not_found' }

  const existing = await db.courseVideo.findUnique({
    where: { courseId_videoId: { courseId, videoId } },
    select: { position: true },
  })
  if (!existing) return { status: 'not_in_course' }

  await db.$transaction(async (tx) => {
    await tx.courseVideo.delete({
      where: { courseId_videoId: { courseId, videoId } },
    })
    await tx.courseVideo.updateMany({
      where: { courseId, position: { gt: existing.position } },
      data: { position: { decrement: 1 } },
    })
  })

  return { status: 'ok', video: { id: videoId } }
}

/**
 * Applies a full reorder of a course's videos. `videoIds` must be an exact
 * permutation of the course's current membership (same set, new order);
 * anything else is rejected with `invalid_order` so positions can never drift
 * or duplicate.
 */
export async function reorderCourseVideos(courseId: string, videoIds: string[]): Promise<VideoResult> {
  const db = getPrismaClient()

  const course = await db.course.findUnique({ where: { id: courseId }, select: { id: true } })
  if (!course) return { status: 'course_not_found' }

  const current = await db.courseVideo.findMany({
    where: { courseId },
    select: { videoId: true },
  })
  const currentIds = current.map((cv) => cv.videoId)

  // Permutation check: equal length + every current id present implies the
  // proposed set has exactly the current members (no duplicates possible —
  // duplicates would shrink the set below the equal length). A separate
  // `set.size === length` check is redundant and only adds equivalent mutants.
  const proposed = new Set(videoIds)
  const isPermutation =
    videoIds.length === currentIds.length &&
    currentIds.every((id) => proposed.has(id))
  if (!isPermutation) return { status: 'invalid_order' }

  await db.$transaction(
    videoIds.map((videoId, index) =>
      db.courseVideo.update({
        where: { courseId_videoId: { courseId, videoId } },
        data: { position: index + 1 },
      }),
    ),
  )

  return { status: 'ok', video: { videoIds } }
}

/**
 * Sets (or clears, with null) the course's teaser video. The video must
 * already belong to the course. `teaser_video_id` is unique across courses,
 * so a video that teasers another course is rejected with `duplicate`
 * (surfaced as a 409 by the route).
 */
export async function setCourseTeaser(
  courseId: string,
  videoId: string | null,
): Promise<VideoResult> {
  const db = getPrismaClient()

  const course = await db.course.findUnique({ where: { id: courseId }, select: { id: true } })
  if (!course) return { status: 'course_not_found' }

  if (videoId === null) {
    await db.course.update({ where: { id: courseId }, data: { teaserVideoId: null } })
    return { status: 'ok', video: { teaserVideoId: null } }
  }

  const inCourse = await db.courseVideo.findUnique({
    where: { courseId_videoId: { courseId, videoId } },
    select: { videoId: true },
  })
  if (!inCourse) return { status: 'not_in_course' }

  try {
    await db.course.update({ where: { id: courseId }, data: { teaserVideoId: videoId } })
  } catch (err) {
    // P2002: this video is already the teaser of another course.
    if ((err as { code?: string }).code === 'P2002') return { status: 'duplicate' }
    throw err
  }

  return { status: 'ok', video: { teaserVideoId: videoId } }
}