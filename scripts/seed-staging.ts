/**
 * Local development seed — a dataset modelled on the **staging** environment
 * (inspected 2027-01-01): the four real courses with their actual video
 * URLs, the five sale/access plans (staging's Stripe *test-mode* price ids
 * are reused so local checkout can be exercised with `stripe listen`),
 * activation codes, a few subscribed demo users with watch progress, and
 * three "orphan" videos that sit on no course (handy for the admin area's
 * detached-video filter).
 *
 * Differences from staging, all deliberate:
 * - `ppywmjr@gmail.com` (the BYPASS_USER_ID from .env.dev) is flagged
 *   `superAdmin: true` so the /admin area can be tested locally. Staging has
 *   no super admins.
 * - "Do You Love Me?" video positions are renumbered 1-based (staging has a
 *   0-based quirk; the app's ordering code assumes dense 1-based positions).
 * - Staging's empty-named "" retreat plan is named "Heart Retreat 2026".
 * - Activation codes are left *active* (staging's are all deactivated).
 * - The drip course carries only its teaser video, exactly like staging —
 *   the 14 day-videos are added to staging later via the admin area /
 *   scripts/seed-flutters-drip.ts.
 *
 * DESTRUCTIVE: wipes every table first (FK-safe order), like prisma/seed.ts.
 * Refuses to run against a non-localhost DATABASE_URL unless you explicitly
 * pass --allow-remote.
 *
 * Usage (from reimagined-garbanzo/):
 *   pnpm db:seed-staging          # wipes + seeds the local docker DB
 *   pnpm db:fresh                 # container + migrations + this seed
 */
import dotenv from 'dotenv'
import { PrismaClient } from '../prisma/generated/client.js'
import { PrismaPg } from '@prisma/adapter-pg'
import { londonMidnightUtc } from '../src/lib/videoRelease.js'

dotenv.config({
  path: process.env.DOTENV_CONFIG_PATH ?? '.env.dev',
})

const DATABASE_URL = process.env.DATABASE_URL
if (!DATABASE_URL) {
  throw new Error('DATABASE_URL is not set (expected it in .env.dev)')
}
const isLocal = /@(localhost|127\.0\.0\.1)(:|\/)/.test(DATABASE_URL)
if (!isLocal && !process.argv.includes('--allow-remote')) {
  throw new Error(
    'Refusing to wipe a non-localhost database. If you really mean it, pass --allow-remote.',
  )
}

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DATABASE_URL }) })

/** Stable ids keep re-runs deterministic and make the data easy to tweak. */
const ID = {
  userAdmin: 'a1000000-0000-4000-8000-000000000001',
  userSafra: 'a1000000-0000-4000-8000-000000000002',
  userDylm: 'a1000000-0000-4000-8000-000000000003',
  userDrip: 'a1000000-0000-4000-8000-000000000004',
  userIdle: 'a1000000-0000-4000-8000-000000000005',

  courseSafra: 'c1000000-0000-4000-8000-000000000001',
  courseDylm: 'c1000000-0000-4000-8000-000000000002',
  courseFree: 'c1000000-0000-4000-8000-000000000003',
  courseDrip: 'c1000000-0000-4000-8000-000000000004',

  planSafraCode: 'd1000000-0000-4000-8000-000000000001',
  planRetreatCode: 'd1000000-0000-4000-8000-000000000002',
  planSafraPaid: 'd1000000-0000-4000-8000-000000000003',
  planDylmPaid: 'd1000000-0000-4000-8000-000000000004',
  planDripEarly: 'd1000000-0000-4000-8000-000000000005',
} as const

/** Real staging videos (title / YouTube URL), grouped by course. */
const SAFRA_LESSONS = [
  ['Safra Lesson 1', 'm-kaBCudyaQ'],
  ['Safra Lesson 2', '9RwTKNDPQWM'],
  ['Safra Lesson 3', 'VgpV39j3ogk'],
  ['Safra Lesson 4', 'K4jQ6GSUdu0'],
  ['Safra Lesson 5', 'h3VvSbvRXao'],
  ['Safra Lesson 6', 'FUeHodyNGDA'],
  ['Safra Lesson 7', 'Ir5jQb-5bCY'],
  ['Safra Lesson 8', 'lXMuKPk7aWM'],
  ['Safra Lesson 9', 'Ho8MtLFuIxI'],
] as const

const DYLM_LESSONS = [
  ['Lesson 1', '9msIs0eu3KM'],
  ['Lesson 2', 'irhT5ktBg-4'],
  ['Lesson 3', 'HMGBPbBCAwQ'],
  ['Lesson 4', 'algViQ2_3Rk'],
  ['Lesson 5', 'KL4ccdX8S_E'],
  ['Lesson 6', 'FuVcfK6vcZk'],
  ['Lesson 7', 'ee9VD7Ijiis'],
  ['Lesson 8', '-aHGCNxytvo'],
] as const

const FREE_VIDEO = ['Breathe, Relax and Flutter a free mini-tutorial', 'fnqwc0xq2GQ'] as const
const DRIP_TEASER = ['Fourteen days to finder your flutter - teaser', 'Y1BeTxGSFU0'] as const

/** Videos that exist but sit on no course (staging has three). */
const ORPHAN_VIDEOS = [
  ['Propulsion 2025 2-8 — Catherine Taylor', 'bjgqwBQ8-7g'],
  ['Propulsion 2025 1-1 — A Singular Magic (Catherine Taylor)', 'DN22xptfnes'],
  ['Amy Sigil as The Gwragged Annwn', 'BMkwmQmUa_g'],
] as const

function yt(title: string, youtubeId: string) {
  return {
    title,
    url: `https://www.youtube.com/watch?v=${youtubeId}`,
    thumbnail: `https://i.ytimg.com/vi/${youtubeId}/hqdefault.jpg`,
  }
}

/** Creates the video rows for a lesson list and returns their ids. */
async function createLessonVideos(
  lessons: ReadonlyArray<readonly [string, string]>,
): Promise<string[]> {
  const ids: string[] = []
  for (const [title, youtubeId] of lessons) {
    const video = await prisma.video.create({ data: yt(title, youtubeId) })
    ids.push(video.id)
  }
  return ids
}

/** Links videos to a course at dense 1-based positions. */
async function linkCourseVideos(courseId: string, videoIds: string[]) {
  await prisma.courseVideo.createMany({
    data: videoIds.map((videoId, index) => ({ courseId, videoId, position: index + 1 })),
  })
}

async function main() {
  console.log('Seeding staging-like local data (WIPES ALL TABLES) ...')

  // Delete in FK-safe order (dependents first) — same order as prisma/seed.ts.
  await prisma.userVideoProgress.deleteMany()
  await prisma.courseVideo.deleteMany()
  await prisma.planCourse.deleteMany()
  await prisma.subscription.deleteMany()
  await prisma.activationCode.deleteMany()
  await prisma.releaseEmail.deleteMany()
  await prisma.webhookEvent.deleteMany()
  await prisma.video.deleteMany()
  await prisma.course.deleteMany()
  await prisma.plan.deleteMany()
  await prisma.user.deleteMany()

  // ── Users ────────────────────────────────────────────────────────────────
  // The .env.dev BYPASS_USER_ID / the repo owner — super admin locally so
  // the /admin area is usable (staging has no super admins).
  await prisma.user.create({
    data: {
      id: ID.userAdmin,
      clerkUserId: 'user_3CIoLIb5xgmpOP4yUiJST7CBPd8',
      email: 'ppywmjr@gmail.com',
      displayName: 'Michael',
      superAdmin: true,
      stripeCustomerId: 'cus_local_admin',
    },
  })
  const safraUser = await prisma.user.create({
    data: {
      id: ID.userSafra,
      clerkUserId: 'clerk_user_demo_safra',
      email: 'safra-fan@example.com',
      displayName: 'Safra Fan',
      stripeCustomerId: 'cus_local_safra',
    },
  })
  const dylmUser = await prisma.user.create({
    data: {
      id: ID.userDylm,
      clerkUserId: 'clerk_user_demo_dylm',
      email: 'dylm-fan@example.com',
      displayName: 'DYLM Fan',
      stripeCustomerId: 'cus_local_dylm',
    },
  })
  const dripUser = await prisma.user.create({
    data: {
      id: ID.userDrip,
      clerkUserId: 'clerk_user_demo_drip',
      email: 'drip-fan@example.com',
      displayName: 'Drip Fan',
      stripeCustomerId: 'cus_local_drip',
    },
  })
  await prisma.user.create({
    data: {
      id: ID.userIdle,
      clerkUserId: 'clerk_user_demo_idle',
      email: 'idle@example.com',
      displayName: 'Idle User',
    },
  })

  // ── Videos ────────────────────────────────────────────────────────────────
  const [safraVideoIds, dylmVideoIds] = await Promise.all([
    createLessonVideos(SAFRA_LESSONS),
    createLessonVideos(DYLM_LESSONS),
  ])

  const freeVideo = await prisma.video.create({ data: yt(...FREE_VIDEO) })
  const dripTeaser = await prisma.video.create({ data: yt(...DRIP_TEASER) })
  for (const [title, youtubeId] of ORPHAN_VIDEOS) {
    await prisma.video.create({ data: yt(title, youtubeId) })
  }

  // ── Courses ───────────────────────────────────────────────────────────────
  await prisma.course.create({
    data: {
      id: ID.courseSafra,
      title: 'Choreography: Safra',
      description: 'OUT NOW! Dreamy turns, graceful arabesques & playful shimmie',
      thumbnail: 'https://i.ytimg.com/vi/qnJ6LTcDHqs/hqdefault.jpg',
      sortOrder: 1,
      isPublished: true,
      isFree: false,
      releaseMode: 'instant',
    },
  })
  await prisma.course.create({
    data: {
      id: ID.courseDylm,
      title: 'Choreography: Do You Love Me?',
      description: 'Eight lessons, learn at your own pace',
      thumbnail: 'https://i.ytimg.com/vi/Zb-nruUTCGo/hqdefault.jpg',
      sortOrder: 2,
      isPublished: true,
      isFree: false,
      releaseMode: 'instant',
    },
  })
  await prisma.course.create({
    data: {
      id: ID.courseFree,
      title: 'Breathe, Relax and Flutter - a free mini-tutorial',
      description: '',
      thumbnail: 'https://i.ytimg.com/vi/fnqwc0xq2GQ/hqdefault.jpg',
      sortOrder: 3,
      isPublished: true,
      isFree: true,
      releaseMode: 'instant',
      teaserVideoId: freeVideo.id,
    },
  })
  // Course↔video links (dense 1-based positions — staging's "Do You Love
  // Me?" course has a 0-based quirk we deliberately do not copy).
  await linkCourseVideos(ID.courseSafra, safraVideoIds)
  await linkCourseVideos(ID.courseDylm, dylmVideoIds)
  await prisma.courseVideo.create({
    data: { courseId: ID.courseFree, videoId: freeVideo.id, position: 1 },
  })
  await prisma.course.create({
    data: {
      id: ID.courseDrip,
      title: 'Fourteen Days to Find Your Flutter',
      description:
        'STARTS JANUARY 18th 2027! Each day get a 10-15 minute tutorial',
      thumbnail: 'https://i.ytimg.com/vi/Y1BeTxGSFU0/hqdefault.jpg',
      sortOrder: 4,
      isPublished: true,
      isFree: false,
      releaseMode: 'daily_drip',
      videoReleaseDayCount: 14,
      teaserVideoId: dripTeaser.id,
    },
  })
  // Like staging, the drip course carries only its teaser so far; the 14
  // day-videos land later (admin area or scripts/seed-flutters-drip.ts).
  await prisma.courseVideo.create({
    data: { courseId: ID.courseDrip, videoId: dripTeaser.id, position: 1 },
  })

  // ── Plans ─────────────────────────────────────────────────────────────────
  // Stripe price ids are staging's *test-mode* prices — with the test keys in
  // .env.dev + `stripe listen`, local checkout works end to end.
  await prisma.plan.create({
    data: {
      id: ID.planSafraCode,
      name: 'Safra',
      description: 'Heart performance retreat 2026',
      isFree: false,
      isActive: true,
      releaseMode: 'instant',
    },
  })
  await prisma.plan.create({
    data: {
      id: ID.planRetreatCode,
      // Staging calls this "" — a shared code-only retreat plan.
      name: 'Heart Retreat 2026',
      description: 'Heart performance retreat 2026 - code only',
      isFree: false,
      isActive: true,
      releaseMode: 'instant',
    },
  })
  await prisma.plan.create({
    data: {
      id: ID.planSafraPaid,
      name: 'Safra',
      description: 'Purchase access to the "Safra" course.',
      isFree: false,
      isActive: true,
      pricePence: 4200,
      stripePriceId: 'price_1Up5c6Qi2gizvX7XgYGMLH3M',
      releaseMode: 'instant',
    },
  })
  await prisma.plan.create({
    data: {
      id: ID.planDylmPaid,
      name: 'Do You Love Me?',
      description: 'Purchase access to the "Do You Love Me?" course.',
      isFree: false,
      isActive: true,
      pricePence: 4200,
      stripePriceId: 'price_1Up5URQi2gizvX7XA9MhaDtP',
      releaseMode: 'instant',
    },
  })
  await prisma.plan.create({
    data: {
      id: ID.planDripEarly,
      name: 'Fourteen days to find your flutter',
      description: 'Fourteen days to find your flutter',
      isFree: false,
      isActive: true,
      pricePence: 2600,
      stripePriceId: 'price_1Up7f5Qi2gizvX7XgIrkVBtf',
      releaseMode: 'daily_drip',
      cohortMode: 'fixed_date',
      // London midnight on 2027-01-18, as the drip design requires.
      cohortStartDate: londonMidnightUtc(2027, 1, 18),
    },
  })

  await prisma.planCourse.createMany({
    data: [
      { planId: ID.planSafraCode, courseId: ID.courseSafra },
      { planId: ID.planRetreatCode, courseId: ID.courseSafra },
      { planId: ID.planSafraPaid, courseId: ID.courseSafra },
      { planId: ID.planRetreatCode, courseId: ID.courseDylm },
      { planId: ID.planDylmPaid, courseId: ID.courseDylm },
      { planId: ID.planDripEarly, courseId: ID.courseDrip },
    ],
  })

  // ── Activation codes ───────────────────────────────────────────────────────
  // Staging's are all deactivated; locally we keep some usable.
  await prisma.activationCode.createMany({
    data: [
      { code: 'SAFRA-LOCAL-2027', planId: ID.planSafraCode, isActive: true },
      { code: 'HEART2027', planId: ID.planRetreatCode, isActive: true },
      { code: '2026HEART', planId: ID.planRetreatCode, isActive: false },
    ],
  })

  // ── Subscriptions + progress (fake local Stripe ids) ──────────────────────
  const periodStart = new Date('2026-12-01T00:00:00Z')
  const periodEnd = new Date('2027-01-01T00:00:00Z')
  await prisma.subscription.create({
    data: {
      userId: safraUser.id,
      planId: ID.planSafraPaid,
      stripeCustomerId: safraUser.stripeCustomerId,
      stripeSubscriptionId: 'sub_local_safra_001',
      status: 'active',
      currentPeriodStart: periodStart,
      currentPeriodEnd: periodEnd,
    },
  })
  await prisma.subscription.create({
    data: {
      userId: dylmUser.id,
      planId: ID.planDylmPaid,
      stripeCustomerId: dylmUser.stripeCustomerId,
      stripeSubscriptionId: 'sub_local_dylm_001',
      status: 'active',
      currentPeriodStart: periodStart,
      currentPeriodEnd: periodEnd,
    },
  })
  await prisma.subscription.create({
    data: {
      userId: dripUser.id,
      planId: ID.planDripEarly,
      stripeCustomerId: dripUser.stripeCustomerId,
      stripeSubscriptionId: 'sub_local_drip_001',
      status: 'active',
      currentPeriodStart: periodStart,
      currentPeriodEnd: periodEnd,
      cohortStartDate: londonMidnightUtc(2027, 1, 18),
    },
  })
  // The super-admin user is enrolled in both paid courses locally, so the
  // enrolled views (video grids, progress badges, drip gating) can be tested
  // with the same account that manages the content.
  await prisma.subscription.create({
    data: {
      userId: ID.userAdmin,
      planId: ID.planSafraPaid,
      stripeCustomerId: 'cus_local_admin',
      stripeSubscriptionId: 'sub_local_admin_safra_001',
      status: 'active',
      currentPeriodStart: periodStart,
      currentPeriodEnd: periodEnd,
    },
  })
  await prisma.subscription.create({
    data: {
      userId: ID.userAdmin,
      planId: ID.planDripEarly,
      stripeCustomerId: 'cus_local_admin',
      stripeSubscriptionId: 'sub_local_admin_drip_001',
      status: 'active',
      currentPeriodStart: periodStart,
      currentPeriodEnd: periodEnd,
      cohortStartDate: londonMidnightUtc(2027, 1, 18),
    },
  })

  // Watch progress for the Safra subscriber: lessons 1-3 watched, 4 in progress.
  await prisma.userVideoProgress.createMany({
    data: [
      { userId: safraUser.id, videoId: safraVideoIds[0], watched: true, progressSecs: 600 },
      { userId: safraUser.id, videoId: safraVideoIds[1], watched: true, progressSecs: 600 },
      { userId: safraUser.id, videoId: safraVideoIds[2], watched: true, progressSecs: 600 },
      { userId: safraUser.id, videoId: safraVideoIds[3], watched: false, progressSecs: 120 },
    ],
  })

  const counts = {
    users: await prisma.user.count(),
    videos: await prisma.video.count(),
    courses: await prisma.course.count(),
    plans: await prisma.plan.count(),
    subscriptions: await prisma.subscription.count(),
    activationCodes: await prisma.activationCode.count(),
  }
  console.log('Seed complete:', JSON.stringify(counts))
  console.log('Admin login: ppywmjr@gmail.com (superAdmin, matches BYPASS_USER_ID in .env.dev)')
  console.log('Activation codes: SAFRA-LOCAL-2027, HEART2027 (active)')
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())