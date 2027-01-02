import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import * as courseService from '../services/courseService.js'
import { paginationSchema } from '../lib/validate.js'
import { getAuthWithBypass } from '../lib/auth-helper.js'
import { requireAdmin } from '../middleware/requireAdmin.js'

const CreateCourseBody = z
  .object({
    title: z.string().min(1).max(200),
    description: z.string().optional(),
    thumbnail: z.string().url().optional(),
    sortOrder: z.number().int().min(0).default(0),
    isPublished: z.boolean().default(false),
    isFree: z.boolean().default(false),
    isUnlisted: z.boolean().default(false),
  })
  .refine((d) => !d.isUnlisted || d.isPublished, {
    message: 'An unlisted course must be published',
  })

const PatchCourseBody = z
  .object({
    title: z.string().min(1).max(200).optional(),
    description: z.string().optional(),
    thumbnail: z.string().url().optional(),
    sortOrder: z.number().int().min(0).optional(),
    isPublished: z.boolean().optional(),
    isFree: z.boolean().optional(),
    isUnlisted: z.boolean().optional(),
    teaserVideoId: z.uuid().nullable().optional(),
  })
  .refine(
    (d) => Object.values(d).some((v) => v !== undefined),
    { message: 'At least one field is required' },
  )

const router = Router()

/**
 * Create a course. Exported and mounted in two places: here (the public
 * path, route-gated) and in adminRoutes.ts at `/admin/courses` (behind the
 * namespace-level requireAdmin) — the alias the admin creation UI's BFF uses.
 * One handler, one Zod schema.
 */
export const createCourseHandler = async (req: Request, res: Response) => {
  const parse = CreateCourseBody.safeParse(req.body)
  if (!parse.success) {
    return res.status(400).json({ success: false, error: parse.error.issues[0].message })
  }
  const result = await courseService.createCourse(parse.data)
  res.status(201).json({ success: true, data: result })
}

router.post('/courses', requireAdmin, createCourseHandler)

router.get('/courses', async (req, res) => {
  const { limit, offset } = paginationSchema.parse(req.query)
  const { courses, total } = await courseService.getAllCourses(limit, offset)
  res.json({
    success: true,
    data: courses,
    pagination: { total, limit, offset, hasMore: offset + courses.length < total },
  })
})

router.get('/courses/:id/videos', async (req, res) => {
  const parse = z.uuid().safeParse(req.params.id)
  if (!parse.success) {
    return res.status(400).json({ success: false, error: 'Invalid course ID format' })
  }
  const { userId } = getAuthWithBypass(req)
  const { limit, offset } = paginationSchema.parse(req.query)
  const result = await courseService.getCourseVideos(parse.data, userId ?? null, limit, offset)
  if (!result) {
    return res.status(404).json({ success: false, error: 'Course not found' })
  }
  const { videos, total } = result
  res.json({
    success: true,
    data: videos,
    pagination: { total, limit, offset, hasMore: offset + videos.length < total },
  })
})

/**
 * Public single-video read for the watch page (logged-out visitors). Only
 * serves videos that are free to watch: videos on free courses, or a paid
 * course's teaser video. Everything else is 403; unknown course/video 404.
 */
router.get('/courses/:id/videos/:videoId', async (req, res) => {
  const parseCourseId = z.uuid().safeParse(req.params.id)
  if (!parseCourseId.success) {
    return res.status(400).json({ success: false, error: 'Invalid course ID format' })
  }
  const parseVideoId = z.uuid().safeParse(req.params.videoId)
  if (!parseVideoId.success) {
    return res.status(400).json({ success: false, error: 'Invalid video ID format' })
  }

  const result = await courseService.getPublicCourseVideo(parseCourseId.data, parseVideoId.data)
  if (result.status === 'not_found') {
    return res.status(404).json({ success: false, error: 'Video not found' })
  }
  if (result.status === 'forbidden') {
    return res.status(403).json({ success: false, error: 'Video is not available without a subscription' })
  }
  res.json({ success: true, data: result.video })
})

/**
 * The plan currently on sale for a course (date-window aware — see
 * courseService.getCurrentPlanForCourse). Drip courses use this so the front
 * end offers the early-cohort plan while the cohort is running and the
 * late-cohort plan afterwards, without hardcoding dates client-side.
 * `data: null` means the course exists but has no active plans.
 */
router.get('/courses/:id/plans/current', async (req, res) => {
  const parse = z.uuid().safeParse(req.params.id)
  if (!parse.success) {
    return res.status(400).json({ success: false, error: 'Invalid course ID format' })
  }
  const result = await courseService.getCurrentPlanForCourse(parse.data)
  if (result === undefined) {
    return res.status(404).json({ success: false, error: 'Course not found' })
  }
  res.json({ success: true, data: result })
})

router.get('/courses/:id', async (req, res) => {
  const parse = z.uuid().safeParse(req.params.id)
  if (!parse.success) {
    return res.status(400).json({ success: false, error: 'Invalid course ID format' })
  }
  const course = await courseService.getCourseById(parse.data)
  if (!course) return res.status(404).json({ success: false, error: 'Course not found' })
  res.json({ success: true, data: course })
})

/**
 * Update a course's editable fields. Exported and mounted in two places:
 * here (the public path, gated per-route) and in adminRoutes.ts at
 * `/admin/courses/:id` (gated by the namespace-level requireAdmin in app.ts).
 * One handler, one schema — the /admin mount is the alias the admin BFF uses.
 */
export const patchCourseHandler = async (req: Request, res: Response) => {
  const parseId = z.uuid().safeParse(req.params.id)
  if (!parseId.success) {
    return res.status(400).json({ success: false, error: 'Invalid course ID format' })
  }
  const parseBody = PatchCourseBody.safeParse(req.body)
  if (!parseBody.success) {
    return res.status(400).json({ success: false, error: parseBody.error.issues[0].message })
  }

  // An unlisted course must be published: a draft is invisible everywhere
  // (even via its direct link), so "unlisted + unpublished" is a meaningless
  // state we refuse to store (unlisted-courses PLAN, D6). The merged state
  // matters, so the current row is fetched when either flag is touched.
  if (parseBody.data.isUnlisted !== undefined || parseBody.data.isPublished === false) {
    const current = await courseService.getAdminCourseById(parseId.data)
    if (!current) {
      return res.status(404).json({ success: false, error: 'Course not found' })
    }
    const resultingPublished = parseBody.data.isPublished ?? current.isPublished
    const resultingUnlisted = parseBody.data.isUnlisted ?? current.isUnlisted
    if (resultingUnlisted && !resultingPublished) {
      return res.status(400).json({ success: false, error: 'An unlisted course must be published' })
    }
  }

  // The teaser must be one of the course's own videos, so it can be watched
  // from within the course context. Null clears the teaser.
  if (parseBody.data.teaserVideoId) {
    const inCourse = await courseService.isVideoInCourse(parseId.data, parseBody.data.teaserVideoId)
    if (!inCourse) {
      return res.status(400).json({ success: false, error: 'Teaser video must belong to this course' })
    }
  }

  const result = await courseService.patchCourse(parseId.data, parseBody.data)
  res.json({ success: true, data: result })
}

router.patch('/courses/:id', requireAdmin, patchCourseHandler)

export default router
