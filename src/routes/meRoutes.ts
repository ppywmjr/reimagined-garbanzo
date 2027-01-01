import { Router } from 'express'
import { z } from 'zod'
import { getAuthWithBypass } from '../lib/auth-helper.js'
import * as courseService from '../services/courseService.js'
import * as userCoursesService from '../services/userCoursesService.js'
import * as userVideoService from '../services/userVideoService.js'
import * as userSubscriptionService from '../services/userSubscriptionService.js'
import * as fulfillmentService from '../services/fulfillmentService.js'
import * as userService from '../services/userService.js'
import { paginationSchema } from '../lib/validate.js'

const CreateSubscriptionBody = z.object({
  activationCode: z.string().min(1),
})

const SyncSubscriptionsBody = z.object({
  session_id: z.string().min(1).optional(),
})

const progressBodySchema = z
  .object({
    watched: z.boolean().optional(),
    progressSecs: z.number().int().min(0).optional(),
  })
  .refine((d) => d.watched !== undefined || d.progressSecs !== undefined, {
    message: 'At least one of watched or progressSecs must be provided',
  })

const router = Router()

router.use('/me', (req, res, next) => {
  const { userId, isAuthenticated } = getAuthWithBypass(req)
  if (!isAuthenticated || !userId) {
    return res.status(401).json({ success: false, error: 'Unauthorized' })
  }
  next()
})

/**
 * The caller's own profile. Carries the `superAdmin` flag the front end's
 * admin area uses to decide whether to render admin UI (UX gating only — the
 * backend /admin routes enforce the flag independently via requireAdmin).
 * 404 when the Clerk user has no local row yet.
 */
router.get('/me', async (req, res) => {
  const { userId } = getAuthWithBypass(req)
  const profile = await userService.getProfileByClerkUserId(userId!)
  if (!profile) {
    return res.status(404).json({ success: false, error: 'User not found' })
  }
  res.json({ success: true, data: profile })
})

router.get('/me/courses', async (req, res) => {
  const { userId } = getAuthWithBypass(req)
  const { limit, offset } = paginationSchema.parse(req.query)
  const { courses, total } = await userCoursesService.getUserCourses(userId!, limit, offset)
  res.json({
    success: true,
    data: courses,
    pagination: { total, limit, offset, hasMore: offset + courses.length < total },
  })
})

router.get('/me/courses/:id/videos', async (req, res) => {
  const parse = z.uuid().safeParse(req.params.id)
  if (!parse.success) {
    return res.status(400).json({ success: false, error: 'Invalid course ID format' })
  }
  const { userId } = getAuthWithBypass(req)
  const hasAccess = await userCoursesService.userHasAccessToCourse(userId!, parse.data)
  if (!hasAccess) {
    // The front end redirects to its unauthorized-error page on 401, so a
    // missing subscription is reported as 401 (matching the upstream mock).
    return res.status(401).json({ success: false, error: 'Unauthorized' })
  }
  const { limit, offset } = paginationSchema.parse(req.query)
  const result = await courseService.getCourseVideos(parse.data, userId!, limit, offset)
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

router.get('/me/courses/:id/videos/:videoId', async (req, res) => {
  const parseCourseId = z.uuid().safeParse(req.params.id)
  if (!parseCourseId.success) {
    return res.status(400).json({ success: false, error: 'Invalid course ID format' })
  }
  const parseVideoId = z.uuid().safeParse(req.params.videoId)
  if (!parseVideoId.success) {
    return res.status(400).json({ success: false, error: 'Invalid video ID format' })
  }
  const { userId } = getAuthWithBypass(req)
  const hasAccess = await userCoursesService.userHasAccessToCourse(userId!, parseCourseId.data)
  if (!hasAccess) {
    return res.status(401).json({ success: false, error: 'Unauthorized' })
  }
  const video = await courseService.getCourseVideoById(parseCourseId.data, parseVideoId.data, userId!)
  if (!video) {
    return res.status(404).json({ success: false, error: 'Video not found' })
  }
  // Drip courses: enrolled access alone is not enough — the video must also
  // have been released for the user's cohort so far. Without this check the
  // watch page could fetch unreleased video URLs directly. Runs after the
  // existence check so unknown videos keep returning 404, not 403.
  const released = await userVideoService.isVideoReleasedForUser(
    userId!,
    parseCourseId.data,
    parseVideoId.data,
  )
  if (!released) {
    return res.status(403).json({ success: false, error: 'Video not released yet' })
  }
  res.json({ success: true, data: video })
})

router.post('/me/subscriptions', async (req, res) => {
  const { userId } = getAuthWithBypass(req)
  const parseBody = CreateSubscriptionBody.safeParse(req.body)
  if (!parseBody.success) {
    return res.status(400).json({ success: false, error: parseBody.error.issues[0].message })
  }
  const result = await userSubscriptionService.createUserSubscription(userId!, parseBody.data.activationCode)
  if (!result.success) {
    return res.status(result.status).json({ success: false, error: result.error })
  }
  res.status(201).json({ success: true })
})

/**
 * Reconciliation fallback: the frontend success page calls this right after
 * checkout returns (with the Stripe session id from the success URL). It
 * asks Stripe directly what the user paid for and grants any missing
 * subscription, so access is active even if the webhook never arrived or
 * failed. Without `session_id`, it reconciles all of the user's paid
 * checkout sessions. Idempotent.
 */
router.post('/me/subscriptions/sync', async (req, res) => {
  const { userId } = getAuthWithBypass(req)
  const parseBody = SyncSubscriptionsBody.safeParse(req.body ?? {})
  if (!parseBody.success) {
    return res.status(400).json({ success: false, error: 'Invalid request body' })
  }
  try {
    const { synced } = await fulfillmentService.syncUserSubscriptions(
      userId!,
      parseBody.data.session_id,
    )
    res.status(200).json({ success: true, data: { synced } })
  } catch (err) {
    console.error('[Sync] failed to reconcile subscriptions:', err)
    res.status(502).json({ success: false, error: 'Could not verify your payment with Stripe' })
  }
})

router.post('/me/courses/:id/videos/:videoId/progress', async (req, res) => {
  const parseCourseId = z.uuid().safeParse(req.params.id)
  if (!parseCourseId.success) {
    return res.status(400).json({ success: false, error: 'Invalid course ID format' })
  }
  const parseVideoId = z.uuid().safeParse(req.params.videoId)
  if (!parseVideoId.success) {
    return res.status(400).json({ success: false, error: 'Invalid video ID format' })
  }
  const parseBody = progressBodySchema.safeParse(req.body)
  if (!parseBody.success) {
    // v8 ignore: Zod always populates issues when validation fails, so
    // issues[0] is guaranteed on this path — no fallback needed.
    /* v8 ignore next */
    return res.status(400).json({ success: false, error: parseBody.error.issues[0].message })
  }
  const { userId } = getAuthWithBypass(req)
  const hasAccess = await userCoursesService.userHasAccessToCourse(userId!, parseCourseId.data)
  if (!hasAccess) {
    return res.status(401).json({ success: false, error: 'Unauthorized' })
  }
  const progress = await userVideoService.upsertVideoProgress(userId!, parseCourseId.data, parseVideoId.data, parseBody.data)
  if (!progress) {
    return res.status(404).json({ success: false, error: 'Video not found' })
  }
  // Contract: the front end fires this every 5 seconds while a video plays and
  // only checks for a 2xx — respond 204 No Content (matching the upstream mock).
  res.status(204).end()
})

export default router
