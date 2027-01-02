import { Router, type Response } from 'express'
import { z } from 'zod'
import * as courseService from '../services/courseService.js'
import * as videoService from '../services/videoService.js'
import { paginationSchema } from '../lib/validate.js'
import { patchCourseHandler, createCourseHandler } from './courseRoutes.js'

/**
 * Admin content-management API — courses and their videos, plus the video
 * library. Mounted under `/admin` with `requireAdmin` applied once at the
 * router level (see app.ts), so every route here runs behind the super-admin
 * gate: an authenticated Clerk user whose local `users.superAdmin` is true.
 *
 * New admin entities (plans, emails, …) should join this namespace behind the
 * same gate rather than growing new middleware.
 *
 * The gate itself is applied where the router is mounted (app.ts:
 * `app.use('/admin', requireAdmin, adminRoutes)`) so it can never be forgotten
 * by a route added here.
 */

const CreateVideoBody = z.object({
  title: z.string().min(1).max(200),
  url: z.string().min(1).max(2000),
  thumbnail: z.string().max(2000).optional(),
})

const PatchVideoBody = z.object({
  title: z.string().min(1).max(200).optional(),
  url: z.string().min(1).max(2000).optional(),
  thumbnail: z.string().max(2000).optional(),
}).refine(
  (d) => d.title !== undefined || d.url !== undefined || d.thumbnail !== undefined,
  { message: 'At least one field is required' },
)

const AddCourseVideoBody = z
  .object({
    videoId: z.uuid().optional(),
    video: CreateVideoBody.optional(),
  })
  .refine((d) => d.videoId !== undefined || d.video !== undefined, {
    message: 'Either videoId or video is required',
  })
  .refine((d) => !(d.videoId && d.video), {
    message: 'Provide either videoId or video, not both',
  })

const VideoOrderBody = z.object({
  videoIds: z.array(z.uuid()).min(1).max(500),
})

const TeaserBody = z.object({
  videoId: z.uuid().nullable(),
})

const SearchQuery = paginationSchema.extend({
  search: z.string().max(200).optional(),
  detached: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
})

const router = Router()

// Security note: requireAdmin is applied at mount time in app.ts — the single
// boundary for the whole namespace. Handlers never re-check; the front end's
// own gating is UX only.

/** Maps a videoService VideoResult to an HTTP response. */
function sendVideoResult(res: Response, result: videoService.VideoResult) {
  switch (result.status) {
    case 'ok':
      return res.status(200).json({ success: true, data: result.video })
    case 'not_found':
      return res.status(404).json({ success: false, error: 'Video not found' })
    case 'not_in_course':
      return res.status(404).json({ success: false, error: 'Video is not on this course' })
    case 'course_not_found':
      return res.status(404).json({ success: false, error: 'Course not found' })
    case 'duplicate':
      return res.status(409).json({ success: false, error: 'Video is already on this course' })
    case 'invalid_order':
      return res.status(400).json({ success: false, error: 'videoIds must be an exact reordering of the course videos' })
  }
}

// ---------------------------------------------------------------------------
// Courses
// ---------------------------------------------------------------------------

/**
 * Create a course — the /admin alias of POST /courses (same handler, same
 * schema); backs the admin creation UI via its BFF. Namespace gate applies.
 */
router.post('/courses', createCourseHandler)

/** All courses — published and unpublished — with video counts. */
router.get('/courses', async (req, res) => {
  const { limit, offset } = paginationSchema.parse(req.query)
  const { courses, total } = await courseService.getAdminCourses(limit, offset)
  res.json({
    success: true,
    data: courses,
    pagination: { total, limit, offset, hasMore: offset + courses.length < total },
  })
})

router.get('/courses/:id', async (req, res) => {
  const parse = z.uuid().safeParse(req.params.id)
  if (!parse.success) {
    return res.status(400).json({ success: false, error: 'Invalid course ID format' })
  }
  const course = await courseService.getAdminCourseById(parse.data)
  if (!course) return res.status(404).json({ success: false, error: 'Course not found' })
  res.json({ success: true, data: course })
})

/**
 * Update a course's editable fields (details editing). This is the /admin
 * alias of the handler exported from courseRoutes.ts (mounted there too at
 * PATCH /courses/:id) — one implementation, one Zod schema. The namespace
 * gate in app.ts provides the requireAdmin check for this mount.
 */
router.patch('/courses/:id', patchCourseHandler)

// ---------------------------------------------------------------------------
// Course videos
// ---------------------------------------------------------------------------

/** Ordered video list for the course manager — no entitlement filtering. */
router.get('/courses/:id/videos', async (req, res) => {
  const parse = z.uuid().safeParse(req.params.id)
  if (!parse.success) {
    return res.status(400).json({ success: false, error: 'Invalid course ID format' })
  }
  const { limit, offset } = paginationSchema.parse(req.query)
  const result = await videoService.getCourseVideosAdmin(parse.data, limit, offset)
  if (!result) return res.status(404).json({ success: false, error: 'Course not found' })
  const { videos, total } = result
  res.json({
    success: true,
    data: videos,
    pagination: { total, limit, offset, hasMore: offset + videos.length < total },
  })
})

/**
 * Adds a video to the course: either attach an existing library video
 * (`{ videoId }`) or create one and attach it atomically
 * (`{ video: { title, url, thumbnail? } }`). Appends at the end of the order.
 */
router.post('/courses/:id/videos', async (req, res) => {
  const parseId = z.uuid().safeParse(req.params.id)
  if (!parseId.success) {
    return res.status(400).json({ success: false, error: 'Invalid course ID format' })
  }
  const parseBody = AddCourseVideoBody.safeParse(req.body)
  if (!parseBody.success) {
    return res.status(400).json({ success: false, error: parseBody.error.issues[0].message })
  }

  const result = parseBody.data.videoId
    ? await videoService.addVideoToCourse(parseId.data, parseBody.data.videoId)
    : await videoService.createAndAttachVideo(parseId.data, parseBody.data.video!)

  if (result.status === 'ok') {
    return res.status(201).json({ success: true, data: result.video })
  }
  // duplicate/not_found/course_not_found all map via the shared mapper.
  return sendVideoResult(res, result)
})

/** Detaches a video from the course. The Video row survives (it may serve
 *  other courses or remain in the library). */
router.delete('/courses/:id/videos/:videoId', async (req, res) => {
  const parseId = z.uuid().safeParse(req.params.id)
  const parseVideo = z.uuid().safeParse(req.params.videoId)
  if (!parseId.success || !parseVideo.success) {
    return res.status(400).json({ success: false, error: 'Invalid ID format' })
  }
  const result = await videoService.removeVideoFromCourse(parseId.data, parseVideo.data)
  if (result.status === 'ok') {
    return res.status(204).end()
  }
  // not_in_course/course_not_found/not_found map via the shared mapper.
  return sendVideoResult(res, result)
})

/** Full reorder: videoIds must be an exact permutation of the course's
 *  current videos, applied transactionally. */
router.put('/courses/:id/video-order', async (req, res) => {
  const parseId = z.uuid().safeParse(req.params.id)
  if (!parseId.success) {
    return res.status(400).json({ success: false, error: 'Invalid course ID format' })
  }
  const parseBody = VideoOrderBody.safeParse(req.body)
  if (!parseBody.success) {
    return res.status(400).json({ success: false, error: 'videoIds must be a non-empty array of video IDs' })
  }
  const result = await videoService.reorderCourseVideos(parseId.data, parseBody.data.videoIds)
  return sendVideoResult(res, result)
})

/** Sets (videoId) or clears (null) the course's teaser video. The video must
 *  belong to the course; 409 when it already teasers another course. */
router.put('/courses/:id/teaser', async (req, res) => {
  const parseId = z.uuid().safeParse(req.params.id)
  if (!parseId.success) {
    return res.status(400).json({ success: false, error: 'Invalid course ID format' })
  }
  const parseBody = TeaserBody.safeParse(req.body)
  if (!parseBody.success) {
    return res.status(400).json({ success: false, error: 'videoId must be a UUID or null' })
  }
  const result = await videoService.setCourseTeaser(parseId.data, parseBody.data.videoId)
  // 'ok' falls through to the shared mapper (identical 200 body); the two
  // teaser-specific failures keep their own messages below.
  if (result.status === 'not_in_course') {
    return res.status(400).json({ success: false, error: 'Teaser video must belong to this course' })
  }
  if (result.status === 'duplicate') {
    return res.status(409).json({ success: false, error: 'Video is already the teaser of another course' })
  }
  return sendVideoResult(res, result)
})

// ---------------------------------------------------------------------------
// Video library
// ---------------------------------------------------------------------------

/**
 * Library search — title-only case-insensitive substring match.
 * `detached=true` restricts to videos on no course. Each row carries
 * `courseCount` and its `courses`.
 */
router.get('/videos', async (req, res) => {
  const { limit, offset, search, detached } = SearchQuery.parse(req.query)
  const { videos, total } = await videoService.searchVideos({
    search,
    detachedOnly: detached,
    limit,
    offset,
  })
  res.json({
    success: true,
    data: videos,
    pagination: { total, limit, offset, hasMore: offset + videos.length < total },
  })
})

router.post('/videos', async (req, res) => {
  const parse = CreateVideoBody.safeParse(req.body)
  if (!parse.success) {
    return res.status(400).json({ success: false, error: parse.error.issues[0].message })
  }
  const video = await videoService.createVideo(parse.data)
  res.status(201).json({ success: true, data: video })
})

router.patch('/videos/:id', async (req, res) => {
  const parseId = z.uuid().safeParse(req.params.id)
  if (!parseId.success) {
    return res.status(400).json({ success: false, error: 'Invalid video ID format' })
  }
  const parseBody = PatchVideoBody.safeParse(req.body)
  if (!parseBody.success) {
    return res.status(400).json({ success: false, error: parseBody.error.issues[0].message })
  }
  const video = await videoService.updateVideo(parseId.data, parseBody.data)
  if (!video) return res.status(404).json({ success: false, error: 'Video not found' })
  res.json({ success: true, data: video })
})

export default router