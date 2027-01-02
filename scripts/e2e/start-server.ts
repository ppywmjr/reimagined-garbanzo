/**
 * Starts the subscription-management backend for the front end's Playwright
 * e2e suite in "real backend" mode (E2E_BACKEND=real — see the front end's
 * playwright.config.ts and `pnpm e2e:real`).
 *
 * What it does:
 *  1. Starts a disposable Postgres test container (testcontainers).
 *  2. Applies the Prisma migrations.
 *  3. Seeds the e2e dataset, which mirrors the front end's mock server seed
 *     (turbo-octo-pancake/mock-server/data.ts) so the same e2e journeys pass
 *     against either backend:
 *       - plan + course "Flutters Online Training Programme" (£19.99/month,
 *         3 videos with the same titles/URLs/thumbnails as the mock),
 *       - plan + course "Free Starter Plan" (free, two videos — the catalog's
 *         free-preview fixture and the signed-out watch journeys'
 *         prev/next + "Find your next course" fixtures, mirroring the mock),
 *       - activation code ANY-CODE-WORKS (the mock accepts any code; the real
 *         backend needs it to exist),
 *       - the e2e Clerk test user with the mock's seeded video progress
 *         (video 1 watched, video 2 at 81s, video 3 untouched).
 *  4. Starts the Express app on port 3011 — the port the front end expects
 *     via SUBSCRIPTION_MANAGEMENT_URL (same as the mock server).
 *  5. Writes `.e2e-runtime.json` (DB URL + seeded ids) so
 *     scripts/e2e/reset-state.mjs can restore the e2e user's state between
 *     Playwright tests (the mock isolates state per session; the real backend
 *     keys state per Clerk user, so every test needs a reset instead).
 *
 * The e2e Clerk test user is looked up by email via the Clerk API
 * (CLERK_SECRET_KEY from .env.dev must match the front end's Clerk test
 * instance). The user is created once via the Clerk API — see the setup
 * notes in turbo-octo-pancake/e2e-tests/fixtures/index.ts.
 *
 * INTERNAL_API_SECRET in .env.dev must match the front end's (the front end's
 * BFF sends it on every upstream call).
 *
 * Run via `pnpm e2e:server` (Playwright starts it automatically in real mode).
 */

import 'dotenv/config'
import { execSync } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql'
import { PrismaPg } from '@prisma/adapter-pg'
import type { PrismaClient } from '../../prisma/generated/client.js'

// @testcontainers/postgresql is CommonJS with re-export shims that Node's ESM
// named-export detection can't follow (vitest handles it, tsx does not), so
// load it through require. The integration tests import it named — this works
// under both.
const { PostgreSqlContainer } = createRequire(import.meta.url)('@testcontainers/postgresql')

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const RUNTIME_FILE = join(ROOT, '.e2e-runtime.json')
// The front end expects the backend on 3011 (SUBSCRIPTION_MANAGEMENT_URL).
// E2E_PORT overrides it for local experimentation only.
const PORT = Number(process.env.E2E_PORT ?? 3011)

/** Set once the test container is up, so failure paths can clean it up. */
let container: StartedPostgreSqlContainer | undefined

/**
 * Fails fast (before spending a minute on the container) if the port is
 * already taken — usually by a running mock server (`pnpm mock`).
 */
function assertPortAvailable(port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        reject(
          new Error(
            `Port ${port} is already in use — is the mock server (pnpm mock) or another backend running?`,
          ),
        )
      } else {
        reject(err)
      }
    })
    probe.once('listening', () => probe.close(() => resolve()))
    probe.listen(port)
  })
}

/**
 * The e2e Clerk test user (must already exist in the Clerk test instance —
 * created once via the Clerk API, see the front end's e2e fixtures).
 * Override with E2E_TEST_EMAIL if needed.
 */
const E2E_TEST_EMAIL =
  process.env.E2E_TEST_EMAIL ?? 'e2e-activate-course+clerk_test@example.com'

// ── Deterministic seed ids ───────────────────────────────────────────────────
// The front end compares plan ids against course ids to detect subscriptions
// (the home page filters plans by the user's course ids, and catalog cards
// link by plan id), so — exactly like the mock server's `plan-flutter` — the
// seeded plan and course share one id. All ids are UUIDs because the real
// backend validates them with z.uuid().
const FLUTTER_PLAN_ID = '00000001-0000-4000-8000-000000000001'
const FLUTTER_COURSE_ID = FLUTTER_PLAN_ID
const FREE_PLAN_ID = '00000001-0000-4000-8000-000000000002'
// Independent of the free plan id, mirroring the mock's separate course id.
const FREE_COURSE_ID = '00000001-0000-4000-8000-000000000004'
const VIDEO_IDS = {
  // "Flutter Basics — Getting Started" — watched (seeded progress below).
  started: '00000002-0000-4000-8000-000000000001',
  // "Flutter Basics — Widgets & Layouts" — in progress at 81s.
  layouts: '00000002-0000-4000-8000-000000000002',
  // "Flutter Basics — State Management" — untouched.
  stateManagement: '00000002-0000-4000-8000-000000000003',
  // "Flutter Basics — Deployment & Shipping" — library-only (on NO course):
  // the admin e2e journeys' "add existing video" target and detached-filter
  // fixture. Invisible to public journeys (videos surface via courses only).
  deployment: '00000002-0000-4000-8000-000000000004',
  // The free course's two videos — the signed-out watch journeys' fixtures
  // (prev/next navigation and the "Find your next course" band on
  // free-course pages). Mirrored by the mock server's seed.
  freeWelcome: '00000002-0000-4000-8000-000000000005',
  freeFirstApp: '00000002-0000-4000-8000-000000000006',
} as const

// Unpublished course for the admin course list's Draft-badge assertion.
// Invisible to the public catalog (GET /courses filters isPublished).
const DRAFT_COURSE_ID = '00000001-0000-4000-8000-000000000005'
const DRAFT_COURSE_NAME = 'E2E Admin Draft Course'

// Published-but-unlisted course for the unlisted-courses e2e journeys
// (project-planning/unlisted-courses/E2E_TEST_PLAN.md): hidden from every
// catalogue list (GET /courses filters isUnlisted), reachable only via its
// direct link. Fixed id so the front-end specs can build the link without
// reading the runtime file; reset-state.mjs restores its is_unlisted flag.
const UNLISTED_COURSE_ID = '00000001-0000-4000-8000-000000000006'
const UNLISTED_COURSE_NAME = 'E2E Unlisted Course'

/** The activation code the e2e journeys use (the mock accepts any code). */
const ACTIVATION_CODE = 'ANY-CODE-WORKS'

// Force the e2e configuration. Set before importing anything that reads env
// (dotenv/config above does not override already-set variables).
process.env.BYPASS_AUTH = 'false' // real Clerk JWTs, like production
process.env.NODE_ENV = 'development'
process.env.PORT = String(PORT)

async function main() {
  await assertPortAvailable(PORT)

  console.log('[e2e] Starting Postgres test container…')
  const started = await new PostgreSqlContainer('postgres:16').start()
  container = started
  const databaseUrl = started.getConnectionUri()
  process.env.DATABASE_URL = databaseUrl
  console.log(`[e2e] Postgres ready: ${databaseUrl.replace(/:[^:@]*@/, ':***@')}`)

  // Ensure the Prisma client exists (prisma/generated is gitignored), then
  // apply the migrations — the same pattern as the integration tests.
  if (!existsSync(join(ROOT, 'prisma', 'generated'))) {
    console.log('[e2e] Generating Prisma client…')
    execSync('npx prisma generate', { cwd: ROOT, stdio: 'inherit' })
  }
  console.log('[e2e] Applying Prisma migrations…')
  execSync('npx prisma migrate deploy', {
    cwd: ROOT,
    env: { ...process.env, DATABASE_URL: databaseUrl, DIRECT_URL: databaseUrl },
    stdio: 'inherit',
  })

  const { PrismaClient } = await import('../../prisma/generated/client.js')
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) })

  // Resolve the e2e Clerk test user so we can seed its video progress.
  const clerkUserId = await resolveClerkUserId(E2E_TEST_EMAIL)
  console.log(`[e2e] Resolved Clerk test user ${clerkUserId} (${E2E_TEST_EMAIL})`)

  await seedE2E(prisma, { clerkUserId, email: E2E_TEST_EMAIL })
  console.log('[e2e] Seeded e2e dataset (plans, course, videos, activation code, user progress)')

  writeFileSync(
    RUNTIME_FILE,
    JSON.stringify(
      {
        databaseUrl,
        clerkUserId,
        email: E2E_TEST_EMAIL,
        flutterPlanId: FLUTTER_PLAN_ID,
        flutterCourseId: FLUTTER_COURSE_ID,
        // Seeded per-user video progress (restored by reset-state.mjs between
        // tests — mirrors the mock server's per-session seed).
        videos: [
          { id: VIDEO_IDS.started, watched: true, progressSecs: 0 },
          { id: VIDEO_IDS.layouts, watched: false, progressSecs: 81 },
        ],
        // Admin-e2e baseline (restored by reset-state.mjs): every seeded video
        // id, the course-video membership/order, the library-only video and
        // the draft course.
        seededVideoIds: Object.values(VIDEO_IDS),
        courseVideoBaseline: [
          { courseId: FLUTTER_COURSE_ID, videoId: VIDEO_IDS.started, position: 1 },
          { courseId: FLUTTER_COURSE_ID, videoId: VIDEO_IDS.layouts, position: 2 },
          { courseId: FLUTTER_COURSE_ID, videoId: VIDEO_IDS.stateManagement, position: 3 },
          { courseId: FREE_COURSE_ID, videoId: VIDEO_IDS.freeWelcome, position: 1 },
          { courseId: FREE_COURSE_ID, videoId: VIDEO_IDS.freeFirstApp, position: 2 },
        ],
        libraryVideoId: VIDEO_IDS.deployment,
        draftCourseId: DRAFT_COURSE_ID,
        unlistedCourseId: UNLISTED_COURSE_ID,
        // Course-field baseline (restored by reset-state.mjs between tests —
        // mirrors the mock server's catalogue reset in /__reset): the admin
        // journeys mutate sortOrder/description and the published/unlisted/
        // free flags, and a mid-test failure must not leak them into later
        // journeys. Queried post-seed so it always matches the seed exactly.
        courseFieldsBaseline: await prisma.course.findMany({
          select: {
            id: true,
            sortOrder: true,
            description: true,
            isPublished: true,
            isUnlisted: true,
            isFree: true,
          },
          orderBy: { sortOrder: 'asc' },
        }),
      },
      null,
      2,
    ),
  )

  const { default: app } = await import('../../src/app.js')
  const server = app.listen(PORT, () => {
    console.log(`[e2e] 🚀 Real backend (test container DB) listening on http://localhost:${PORT}`)
    console.log('[e2e] Run the front end e2e suite against it with: pnpm e2e:real')
  })

  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      console.error(
        `[e2e] Port ${PORT} is already in use — is the mock server (pnpm mock) or another backend running?`,
      )
      void container?.stop().then(() => process.exit(1))
    }
    throw err
  })

  const shutdown = async (signal: string) => {
    console.log(`[e2e] ${signal} received, shutting down…`)
    server.close()
    await prisma.$disconnect().catch(() => undefined)
    await container?.stop().catch(() => undefined)
    process.exit(0)
  }
  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('SIGTERM', () => void shutdown('SIGTERM'))
}

/** Looks up the Clerk user id for `email` via the Clerk API. */
async function resolveClerkUserId(email: string): Promise<string> {
  const secret = process.env.CLERK_SECRET_KEY
  if (!secret) {
    console.error('[e2e] CLERK_SECRET_KEY is not set (expected in .env).')
    process.exit(1)
  }
  const url = `https://api.clerk.com/v1/users?email_address=${encodeURIComponent(email)}&limit=1`
  const res = await fetch(url, { headers: { Authorization: `Bearer ${secret}` } })
  if (!res.ok) {
    console.error(`[e2e] Clerk API lookup failed with ${res.status}: ${await res.text()}`)
    process.exit(1)
  }
  const users = (await res.json()) as Array<{ id: string }>
  if (!users.length) {
    console.error(
      `[e2e] No Clerk user found for ${email}. Create the e2e test user once via the Clerk API ` +
        '(see the setup notes in turbo-octo-pancake/e2e-tests/fixtures/index.ts), or set E2E_TEST_EMAIL.',
    )
    process.exit(1)
  }
  return users[0].id
}

/**
 * Seeds the e2e dataset. Values mirror turbo-octo-pancake/mock-server/data.ts
 * so the same journeys pass against either backend.
 */
async function seedE2E(prisma: PrismaClient, user: { clerkUserId: string; email: string }) {
  // Delete in FK-safe order (dependents first) so re-seeding is clean.
  await prisma.userVideoProgress.deleteMany()
  await prisma.courseVideo.deleteMany()
  await prisma.planCourse.deleteMany()
  await prisma.subscription.deleteMany()
  await prisma.activationCode.deleteMany()
  await prisma.video.deleteMany()
  await prisma.course.deleteMany()
  await prisma.plan.deleteMany()
  await prisma.user.deleteMany()

  // The e2e Clerk test user (progress rows below hang off it). Super admin
  // so the /admin e2e journeys can pass the layout gate — the flag only
  // affects the admin layout; public pages ignore it.
  await prisma.user.create({
    data: { clerkUserId: user.clerkUserId, email: user.email, superAdmin: true },
  })

  // Plans (order matters for the home page catalog — Flutter first).
  await prisma.plan.create({
    data: {
      id: FLUTTER_PLAN_ID,
      name: 'Flutters Online Training Programme',
      description: 'Master Flutter development from scratch with hands-on projects.',
      isFree: false,
      billingInterval: 'monthly',
      pricePence: 1999,
      isActive: true,
      thumbnail: 'https://i.ytimg.com/vi/qnJ6LTcDHqs/hqdefault.jpg',
    },
  })
  await prisma.plan.create({
    data: {
      id: FREE_PLAN_ID,
      name: 'Free Starter Plan',
      description: 'A free plan to explore the platform.',
      isFree: true,
      isActive: true,
      thumbnail: 'https://i.ytimg.com/vi/Zb-nruUTCGo/hqdefault.jpg',
    },
  })

  // Course — same id as the Flutter plan (the front end's plan-id == course-id
  // invariant, mirroring the mock server's `plan-flutter`).
  await prisma.course.create({
    data: {
      id: FLUTTER_COURSE_ID,
      title: 'Flutters Online Training Programme',
      description: 'Master Flutter development from scratch with hands-on projects.',
      thumbnail: 'https://i.ytimg.com/vi/irhT5ktBg-4/hqdefault.jpg',
      sortOrder: 0,
      isPublished: true,
    },
  })

  // Free course — mirrors the mock seed's "Free Starter Plan" course (same
  // title/description/thumbnail/sortOrder) so the catalog's free-preview
  // band and cards render identically in both e2e modes. isFree: true is the
  // real backend's freeness flag (the mock derives it from the linked free
  // plan) — without it the app treats the course as paid and locks its videos.
  await prisma.course.create({
    data: {
      id: FREE_COURSE_ID,
      title: 'Free Starter Plan',
      description: 'A free plan to explore the platform.',
      thumbnail: 'https://i.ytimg.com/vi/Zb-nruUTCGo/hqdefault.jpg',
      sortOrder: 1,
      isPublished: true,
      isFree: true,
    },
  })

  // Videos — titles/URLs/thumbnails identical to the mock's seed so the
  // player pages (and VRT baselines) render the same.
  await prisma.video.createMany({
    data: [
      {
        id: VIDEO_IDS.started,
        title: 'Flutter Basics — Getting Started',
        url: 'https://www.youtube.com/watch?v=bjgqwBQ8-7g',
        thumbnail: 'https://i.ytimg.com/vi/bjgqwBQ8-7g/hqdefault.jpg',
      },
      {
        id: VIDEO_IDS.layouts,
        title: 'Flutter Basics — Widgets & Layouts',
        url: 'https://www.youtube.com/watch?v=DN22xptfnes',
        thumbnail: 'https://i.ytimg.com/vi/DN22xptfnes/hqdefault.jpg',
      },
      {
        id: VIDEO_IDS.stateManagement,
        title: 'Flutter Basics — State Management',
        url: 'https://www.youtube.com/watch?v=BMkwmQmUa_g',
        thumbnail: 'https://i.ytimg.com/vi/BMkwmQmUa_g/hqdefault.jpg',
      },
      {
        // Library-only: attached to no course (admin e2e fixture).
        id: VIDEO_IDS.deployment,
        title: 'Flutter Basics — Deployment & Shipping',
        url: 'https://www.youtube.com/watch?v=9msIs0eu3KM',
        thumbnail: 'https://i.ytimg.com/vi/9msIs0eu3KM/hqdefault.jpg',
      },
      // The free course's videos — titles/URLs/thumbnails identical to the
      // mock's seed (signed-out watch journeys' fixtures).
      {
        id: VIDEO_IDS.freeWelcome,
        title: 'Free Starter — Welcome Aboard',
        url: 'https://www.youtube.com/watch?v=bjgqwBQ8-7g',
        thumbnail: 'https://i.ytimg.com/vi/bjgqwBQ8-7g/hqdefault.jpg',
      },
      {
        id: VIDEO_IDS.freeFirstApp,
        title: 'Free Starter — Your First App',
        url: 'https://www.youtube.com/watch?v=DN22xptfnes',
        thumbnail: 'https://i.ytimg.com/vi/DN22xptfnes/hqdefault.jpg',
      },
    ],
  })

  // Draft course — admin course-list Draft-badge fixture (no videos, no
  // plan; the public catalog never shows it).
  await prisma.course.create({
    data: {
      id: DRAFT_COURSE_ID,
      title: DRAFT_COURSE_NAME,
      description: 'Admin e2e fixture — never published.',
      sortOrder: 9,
      isPublished: false,
    },
  })

  // Unlisted course — direct-link-only fixture for the unlisted-courses
  // journeys (published, so the direct link serves it, but excluded from
  // every catalogue list; no videos, no plan links).
  await prisma.course.create({
    data: {
      id: UNLISTED_COURSE_ID,
      title: UNLISTED_COURSE_NAME,
      description: 'Unlisted e2e fixture — direct link only.',
      thumbnail: 'https://i.ytimg.com/vi/9msIs0eu3KM/hqdefault.jpg',
      sortOrder: 8,
      isPublished: true,
      isUnlisted: true,
    },
  })

  await prisma.planCourse.create({
    data: { planId: FLUTTER_PLAN_ID, courseId: FLUTTER_COURSE_ID },
  })
  await prisma.planCourse.create({
    data: { planId: FREE_PLAN_ID, courseId: FREE_COURSE_ID },
  })

  await prisma.courseVideo.createMany({
    data: [
      { courseId: FLUTTER_COURSE_ID, videoId: VIDEO_IDS.started, position: 1 },
      { courseId: FLUTTER_COURSE_ID, videoId: VIDEO_IDS.layouts, position: 2 },
      { courseId: FLUTTER_COURSE_ID, videoId: VIDEO_IDS.stateManagement, position: 3 },
      // The free course's two videos (signed-out watch journeys' fixtures).
      { courseId: FREE_COURSE_ID, videoId: VIDEO_IDS.freeWelcome, position: 1 },
      { courseId: FREE_COURSE_ID, videoId: VIDEO_IDS.freeFirstApp, position: 2 },
    ],
  })

  // The activation code the e2e journeys use. (The mock accepts any code;
  // unknown codes — like the journeys' INVALID-CODE-123 — are rejected 400 by
  // both backends.)
  await prisma.activationCode.create({
    data: { code: ACTIVATION_CODE, planId: FLUTTER_PLAN_ID, isActive: true },
  })

  // Seeded video progress for the e2e user (mirrors the mock's per-session
  // seed: video 1 watched, video 2 in progress at 81s, video 3 untouched).
  // NOTE: no subscription is seeded — the journeys activate the course
  // themselves, so every test starts from "signed in, no courses".
  const e2eUser = await prisma.user.findUniqueOrThrow({
    where: { clerkUserId: user.clerkUserId },
  })
  await prisma.userVideoProgress.createMany({
    data: [
      { userId: e2eUser.id, videoId: VIDEO_IDS.started, watched: true, progressSecs: 0 },
      { userId: e2eUser.id, videoId: VIDEO_IDS.layouts, watched: false, progressSecs: 81 },
    ],
  })
}

main().catch(async (err) => {
  console.error('[e2e] Failed to start the e2e backend:', err)
  await container?.stop().catch(() => undefined)
  process.exit(1)
})