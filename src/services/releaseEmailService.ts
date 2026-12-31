import { getPrismaClient } from '../lib/prisma.js'
import { SubscriptionStatus } from '../../prisma/generated/enums.js'
import { releasedCountFor, videoReleaseDate } from '../lib/videoRelease.js'
import { sendEmail } from './emailService.js'

export interface ReleaseEmailRunResult {
  sent: number
  failed: number
  skipped: number
  dryRun: boolean
  courses: number
  subscriptions: number
}

/**
 * Emails a subscriber about a video that has just been released for their
 * cohort. Subject/body live here (simple announcement); a Resend dashboard
 * template can be swapped in later without touching the scheduling logic.
 */
function buildReleaseEmail(input: {
  to: string
  courseTitle: string
  videoTitle: string
  dayIndex: number
  totalVideos: number
}): { to: string; subject: string; html: string; text: string } {
  const { to, courseTitle, videoTitle, dayIndex, totalVideos } = input
  const subject = `New video available: ${videoTitle}`
  const dayLabel = `Day ${dayIndex + 1} of ${totalVideos}`
  const text = [
    `A new video from "${courseTitle}" is available to watch:`,
    '',
    `${videoTitle} (${dayLabel})`,
    '',
    'Log in to start watching. New videos are released one per day — ' +
      'the next one arrives tomorrow.',
  ].join('\n')
  const html = `
    <p>A new video from <strong>${courseTitle}</strong> is available to watch:</p>
    <p><strong>${videoTitle}</strong> <em>(${dayLabel})</em></p>
    <p>Log in to start watching. New videos are released one per day — the next one arrives tomorrow.</p>
  `.trim()
  return { to, subject, html, text }
}

/**
 * Runs one drip-release email pass. Called twice daily by the GitHub Actions
 * workflow (`drip-release.yml`) via POST /internal/drip/emails.
 *
 * For every published `daily_drip` course, for every active subscription with
 * a cohort stamp, emails each video that:
 *
 *  1. has been released for the subscriber's cohort by now
 *     (`releasedCountFor`), and
 *  2. was released *after* the subscription was created — a mid-course buyer
 *     already sees everything released up to their purchase day in the UI and
 *     should not be spammed with catch-up emails, and
 *  3. has no existing `ReleaseEmail` row (unique on subscription+video), so
 *     repeated/overlapping runs and missed-day catch-ups are idempotent.
 *
 * A send failure leaves no row behind, so the next run retries it; one
 * recipient's failure never aborts the run.
 *
 * Set `DRIP_EMAIL_DRY_RUN=true` to log instead of sending (sandbox testing);
 * dry runs do not record rows, so a real run afterwards still sends.
 */
export async function runReleaseEmails(now: Date = new Date()): Promise<ReleaseEmailRunResult> {
  const db = getPrismaClient()
  const dryRun = process.env.DRIP_EMAIL_DRY_RUN === 'true'

  const courses = await db.course.findMany({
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

  const result: ReleaseEmailRunResult = {
    sent: 0,
    failed: 0,
    skipped: 0,
    dryRun,
    courses: courses.length,
    subscriptions: 0,
  }

  for (const course of courses) {
    if (course.courseVideos.length === 0) continue
    const totalSlots = course.videoReleaseDayCount ?? course.courseVideos.length

    const subscriptions = await db.subscription.findMany({
      where: {
        status: { in: [SubscriptionStatus.active, SubscriptionStatus.trialing] },
        cohortStartDate: { not: null },
        OR: [{ currentPeriodStart: null }, { currentPeriodStart: { lte: now } }],
        AND: [{ OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { gte: now } }] }],
        plan: {
          releaseMode: 'daily_drip',
          planCourses: { some: { courseId: course.id } },
        },
      },
      select: {
        id: true,
        createdAt: true,
        cohortStartDate: true,
        user: { select: { email: true } },
      },
    })
    result.subscriptions += subscriptions.length
    if (subscriptions.length === 0) continue

    // One query per course: which (subscription, video) pairs are already done.
    const existing = await db.releaseEmail.findMany({
      where: { courseId: course.id },
      select: { subscriptionId: true, videoId: true },
    })
    const done = new Set(existing.map((e) => `${e.subscriptionId}:${e.videoId}`))

    for (const sub of subscriptions) {
      // The query above filters cohortStartDate not-null, so this is always set.
      const cohortStart = sub.cohortStartDate!
      const releasedCount = releasedCountFor(cohortStart, totalSlots, now)
      const eligible = Math.min(releasedCount, course.courseVideos.length)

      for (let i = 0; i < eligible; i++) {
        const courseVideo = course.courseVideos[i]
        const key = `${sub.id}:${courseVideo.video.id}`
        if (done.has(key)) {
          result.skipped += 1
          continue
        }

        // videoReleaseDate only returns null without a cohort, and cohortStart
        // is non-null here (the query filters it not-null).
        const releaseDate = videoReleaseDate(cohortStart, i + 1)!
        // Released after the purchase — earlier videos were already visible
        // to the buyer at checkout time (no catch-up emails).
        if (releaseDate <= sub.createdAt) {
          result.skipped += 1
          continue
        }
        // No "releaseDate > now" guard needed: releasedCountFor's clamp
        // guarantees every video in this loop is already released by now.

        if (dryRun) {
          console.log(
            `[Drip emails][dry-run] would email ${sub.user.email}: ` +
              `"${courseVideo.video.title}" (day ${i + 1}) for course "${course.title}"`,
          )
          result.sent += 1
          continue
        }

        try {
          const email = buildReleaseEmail({
            to: sub.user.email,
            courseTitle: course.title,
            videoTitle: courseVideo.video.title,
            dayIndex: i,
            totalVideos: course.courseVideos.length,
          })
          await sendEmail(email)
          await db.releaseEmail.create({
            data: {
              subscriptionId: sub.id,
              videoId: courseVideo.video.id,
              courseId: course.id,
              dayIndex: i,
            },
          })
          done.add(key)
          result.sent += 1
        } catch (err) {
          // No row recorded → the next run retries this pair.
          console.error(
            `[Drip emails] failed to email ${sub.user.email} about ` +
              `"${courseVideo.video.title}":`,
            err,
          )
          result.failed += 1
        }
      }
    }
  }

  return result
}