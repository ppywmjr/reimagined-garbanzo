#!/usr/bin/env npx tsx
/**
 * Per-test drip-release fixture setup for the front end's Playwright e2e
 * suite in "real backend" mode (see turbo-octo-pancake/e2e-tests/tests/
 * drip-course-release.spec.ts).
 *
 * Creates (or clears) a self-contained drip-release dataset with FIXED ids:
 *   - one published `daily_drip` course (3 lesson videos + 1 teaser video),
 *   - an Early plan (fixed cohort date) and a Late plan (purchase-date
 *     cohort), same price, both linked to the course,
 *   - an active subscription for the e2e Clerk user stamped with the cohort
 *     for the requested scenario — mirroring what checkout fulfilment stamps
 *     for an early buyer (activation codes deliberately don't stamp cohorts).
 *
 * Cohort dates are London midnights relative to "today" at run time, computed
 * with the same videoRelease helpers the backend uses, so the release state is
 * deterministic whenever the suite runs:
 *   - starting-soon: cohort starts tomorrow  → nothing released yet
 *   - in-progress:    cohort started yesterday → lessons 1-2 released
 *   - finished:       cohort long over         → everything released
 *   - clear:          delete the fixtures only
 *
 * Reads `.e2e-runtime.json` (written by scripts/e2e/start-server.ts) for the
 * database URL and the e2e user, and writes `.e2e-drip-runtime.json`
 * (ids + cohort/unlock instants) so specs can build exact "Unlocks {date}"
 * assertions without duplicating timezone logic.
 *
 * Idempotent: every run deletes any previous fixture rows first (FK-safe
 * order). scripts/e2e/reset-state.mjs also cleans these fixed ids between
 * tests, so a crashed drip test can never leak its course into later
 * journeys' catalogues.
 *
 * Usage: npx tsx scripts/e2e/drip-setup.ts --scenario=in-progress
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PrismaClient } from '../../prisma/generated/client.js'
import { PrismaPg } from '@prisma/adapter-pg'
import {
  addLondonDays,
  londonDateParts,
  londonMidnightUtc,
  videoReleaseDate,
} from '../../src/lib/videoRelease.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const RUNTIME_FILE = join(ROOT, '.e2e-runtime.json')
const DRIP_RUNTIME_FILE = join(ROOT, '.e2e-drip-runtime.json')

/**
 * Fixed ids, disjoint from start-server.ts's 00000001/00000002 ranges, so
 * this script and reset-state.mjs can clean up deterministically.
 */
export const DRIP_COURSE_ID = '00000003-0000-4000-8000-000000000001'
export const DRIP_EARLY_PLAN_ID = '00000003-0000-4000-8000-000000000002'
export const DRIP_LATE_PLAN_ID = '00000003-0000-4000-8000-000000000003'
export const DRIP_VIDEO_IDS = {
  lesson1: '00000003-0000-4000-8000-000000000011',
  lesson2: '00000003-0000-4000-8000-000000000012',
  lesson3: '00000003-0000-4000-8000-000000000013',
  teaser: '00000003-0000-4000-8000-000000000014',
} as const

const COURSE_TITLE = 'Flutters Live Cohort'
const PRICE_PENCE = 2999
const DAY_COUNT = 3

/**
 * YouTube ids proven by the shared e2e seed — reusing them keeps the player
 * behaviour identical to the other journeys.
 */
const YOUTUBE_IDS = ['bjgqwBQ8-7g', 'DN22xptfnes', 'BMkwmQmUa_g'] as const

/** Cohort start offset in London days from today, per scenario. */
const SCENARIO_OFFSETS: Record<string, number | undefined> = {
  'starting-soon': 1,
  'in-progress': -1,
  finished: -10,
}

function londonToday(): Date {
  const p = londonDateParts(new Date())
  return londonMidnightUtc(p.year, p.month, p.day)
}

async function main() {
  const scenario =
    process.argv.find((a) => a.startsWith('--scenario='))?.slice('--scenario='.length) ?? ''

  if (!existsSync(RUNTIME_FILE)) {
    console.error(
      `[drip-setup] ${RUNTIME_FILE} not found — start the backend with ` +
        'pnpm e2e:server first (Playwright does this automatically in real mode).',
    )
    process.exit(1)
  }
  const runtime = JSON.parse(readFileSync(RUNTIME_FILE, 'utf8')) as {
    databaseUrl: string
    clerkUserId: string
  }

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: runtime.databaseUrl }),
  })

  // Idempotent cleanup (FK-safe order: dependents first).
  await prisma.releaseEmail.deleteMany({ where: { courseId: DRIP_COURSE_ID } })
  await prisma.subscription.deleteMany({
    where: { planId: { in: [DRIP_EARLY_PLAN_ID, DRIP_LATE_PLAN_ID] } },
  })
  await prisma.courseVideo.deleteMany({ where: { courseId: DRIP_COURSE_ID } })
  await prisma.planCourse.deleteMany({
    where: {
      OR: [
        { courseId: DRIP_COURSE_ID },
        { planId: { in: [DRIP_EARLY_PLAN_ID, DRIP_LATE_PLAN_ID] } },
      ],
    },
  })
  await prisma.course.deleteMany({ where: { id: DRIP_COURSE_ID } })
  await prisma.video.deleteMany({ where: { id: { in: Object.values(DRIP_VIDEO_IDS) } } })
  await prisma.plan.deleteMany({
    where: { id: { in: [DRIP_EARLY_PLAN_ID, DRIP_LATE_PLAN_ID] } },
  })

  if (scenario === 'clear') {
    console.log('[drip-setup] cleared drip fixtures')
    await prisma.$disconnect()
    return
  }

  const offsetDays = SCENARIO_OFFSETS[scenario]
  if (offsetDays === undefined) {
    console.error(
      `[drip-setup] unknown scenario "${scenario}" — use one of: ` +
        `${Object.keys(SCENARIO_OFFSETS).join(', ')}, clear`,
    )
    process.exit(1)
  }

  const user = await prisma.user.findUnique({
    where: { clerkUserId: runtime.clerkUserId },
    select: { id: true },
  })
  if (!user) {
    console.error(`[drip-setup] no user with clerk_user_id ${runtime.clerkUserId}`)
    process.exit(1)
  }

  const cohortStart = addLondonDays(londonToday(), offsetDays)

  const videos = [
    { id: DRIP_VIDEO_IDS.lesson1, title: 'Live Cohort — Lesson One', yt: YOUTUBE_IDS[0] },
    { id: DRIP_VIDEO_IDS.lesson2, title: 'Live Cohort — Lesson Two', yt: YOUTUBE_IDS[1] },
    { id: DRIP_VIDEO_IDS.lesson3, title: 'Live Cohort — Lesson Three', yt: YOUTUBE_IDS[2] },
    { id: DRIP_VIDEO_IDS.teaser, title: 'Live Cohort — Teaser', yt: YOUTUBE_IDS[0] },
  ]
  await prisma.video.createMany({
    data: videos.map((v) => ({
      id: v.id,
      title: v.title,
      url: `https://www.youtube.com/watch?v=${v.yt}`,
      thumbnail: `https://i.ytimg.com/vi/${v.yt}/hqdefault.jpg`,
    })),
  })

  await prisma.course.create({
    data: {
      id: DRIP_COURSE_ID,
      title: COURSE_TITLE,
      description: 'A live cohort course — one lesson released every day.',
      thumbnail: `https://i.ytimg.com/vi/${YOUTUBE_IDS[0]}/hqdefault.jpg`,
      sortOrder: 50,
      isPublished: true,
      releaseMode: 'daily_drip',
      videoReleaseDayCount: DAY_COUNT,
      teaserVideoId: DRIP_VIDEO_IDS.teaser,
    },
  })

  await prisma.courseVideo.createMany({
    data: [
      { courseId: DRIP_COURSE_ID, videoId: DRIP_VIDEO_IDS.lesson1, position: 1 },
      { courseId: DRIP_COURSE_ID, videoId: DRIP_VIDEO_IDS.lesson2, position: 2 },
      { courseId: DRIP_COURSE_ID, videoId: DRIP_VIDEO_IDS.lesson3, position: 3 },
      { courseId: DRIP_COURSE_ID, videoId: DRIP_VIDEO_IDS.teaser, position: 4 },
    ],
  })

  await prisma.plan.create({
    data: {
      id: DRIP_EARLY_PLAN_ID,
      name: 'Flutters Live Cohort — Early Cohort',
      description: 'Early cohort access — lessons release daily from the cohort start date.',
      isActive: true,
      releaseMode: 'daily_drip',
      cohortMode: 'fixed_date',
      cohortStartDate: cohortStart,
      pricePence: PRICE_PENCE,
      billingInterval: 'monthly',
    },
  })
  await prisma.plan.create({
    data: {
      id: DRIP_LATE_PLAN_ID,
      name: 'Flutters Live Cohort — Late Cohort',
      description: 'Late sign-up — one lesson per day starting the day of purchase.',
      isActive: true,
      releaseMode: 'daily_drip',
      cohortMode: 'purchase_date',
      pricePence: PRICE_PENCE,
      billingInterval: 'monthly',
    },
  })

  await prisma.planCourse.createMany({
    data: [
      { planId: DRIP_EARLY_PLAN_ID, courseId: DRIP_COURSE_ID },
      { planId: DRIP_LATE_PLAN_ID, courseId: DRIP_COURSE_ID },
    ],
  })

  await prisma.subscription.create({
    data: {
      userId: user.id,
      planId: DRIP_EARLY_PLAN_ID,
      status: 'active',
      cohortStartDate: cohortStart,
    },
  })

  const unlockDates = Array.from({ length: DAY_COUNT }, (_, i) =>
    videoReleaseDate(cohortStart, i + 1)!.toISOString(),
  )
  writeFileSync(
    DRIP_RUNTIME_FILE,
    JSON.stringify(
      {
        scenario,
        courseId: DRIP_COURSE_ID,
        earlyPlanId: DRIP_EARLY_PLAN_ID,
        latePlanId: DRIP_LATE_PLAN_ID,
        videoIds: DRIP_VIDEO_IDS,
        cohortStartDate: cohortStart.toISOString(),
        unlockDates,
      },
      null,
      2,
    ),
  )
  console.log(
    `[drip-setup] scenario "${scenario}": cohort ${cohortStart.toISOString()}, ` +
      `unlock dates ${unlockDates.join(', ')}`,
  )
  await prisma.$disconnect()
}

main().catch((err) => {
  console.error('[drip-setup] failed:', err)
  process.exit(1)
})