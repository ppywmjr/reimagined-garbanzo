#!/usr/bin/env node
/**
 * Resets the e2e user's state in the test-container database to the seeded
 * baseline (no subscriptions; video 1 watched, video 2 at 81s, video 3
 * untouched).
 *
 * The mock server isolates state per Clerk *session* (every browser context
 * gets a fresh session), but the real backend keys state per Clerk *user* —
 * and every e2e journey signs in as the same test user. Playwright therefore
 * runs this script before each test in real-backend mode (E2E_BACKEND=real,
 * see the front end's e2e-tests/fixtures/index.ts) to reproduce the mock's
 * "fresh session" semantics.
 *
 * Reads .e2e-runtime.json (written by scripts/e2e/start-server.ts) for the
 * database URL, the e2e user's Clerk id, and the seeded progress rows.
 *
 * Plain node + pg (no tsx/prisma) so the per-test reset stays fast.
 */

import { readFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const RUNTIME_FILE = join(ROOT, '.e2e-runtime.json')

if (!existsSync(RUNTIME_FILE)) {
  console.error(
    `[e2e] ${RUNTIME_FILE} not found — start the backend with \`pnpm e2e:server\` ` +
      '(Playwright starts it automatically in real-backend mode).',
  )
  process.exit(1)
}

const runtime = JSON.parse(readFileSync(RUNTIME_FILE, 'utf8'))

const pool = new pg.Pool({ connectionString: runtime.databaseUrl })

try {
  const userResult = await pool.query('SELECT id FROM users WHERE clerk_user_id = $1', [
    runtime.clerkUserId,
  ])
  if (userResult.rowCount === 0) {
    console.error(
      `[e2e] No user with clerk_user_id ${runtime.clerkUserId} — the database was ` +
        're-seeded or reset; restart `pnpm e2e:server`.',
    )
    process.exit(1)
  }
  const userId = userResult.rows[0].id

  // Drop everything the journeys mutate, then restore the seeded baseline.
  await pool.query('DELETE FROM subscriptions WHERE user_id = $1', [userId])
  await pool.query('DELETE FROM user_video_progress WHERE user_id = $1', [userId])
  for (const video of runtime.videos ?? []) {
    await pool.query(
      `INSERT INTO user_video_progress (user_id, video_id, watched, progress_secs, updated_at)
       VALUES ($1, $2, $3, $4, now())`,
      [userId, video.id, video.watched, video.progressSecs],
    )
  }

  // Remove the drip-release e2e fixtures (created per-test by
  // scripts/e2e/drip-setup.ts with fixed ids) so a crashed drip test can't
  // leak its course into later journeys' catalogues. Fixed ids mirror
  // drip-setup.ts.
  const DRIP_COURSE_ID = '00000003-0000-4000-8000-000000000001'
  const DRIP_PLAN_IDS = [
    '00000003-0000-4000-8000-000000000002',
    '00000003-0000-4000-8000-000000000003',
  ]
  const DRIP_VIDEO_IDS = [
    '00000003-0000-4000-8000-000000000011',
    '00000003-0000-4000-8000-000000000012',
    '00000003-0000-4000-8000-000000000013',
    '00000003-0000-4000-8000-000000000014',
  ]
  await pool.query('DELETE FROM release_emails WHERE course_id = $1', [DRIP_COURSE_ID])
  await pool.query('DELETE FROM subscriptions WHERE plan_id = ANY($1::uuid[])', [DRIP_PLAN_IDS])
  await pool.query('DELETE FROM course_videos WHERE course_id = $1', [DRIP_COURSE_ID])
  await pool.query(
    'DELETE FROM plan_courses WHERE course_id = $1 OR plan_id = ANY($2::uuid[])',
    [DRIP_COURSE_ID, DRIP_PLAN_IDS],
  )
  await pool.query('DELETE FROM courses WHERE id = $1', [DRIP_COURSE_ID])
  await pool.query('DELETE FROM videos WHERE id = ANY($1::uuid[])', [DRIP_VIDEO_IDS])
  await pool.query('DELETE FROM plans WHERE id = ANY($1::uuid[])', [DRIP_PLAN_IDS])

  // Restore the admin-e2e baseline (course membership/order, library and
  // teasers). The admin journeys reorder, attach, detach and create videos,
  // so without this restore later journeys would see a mutated course (and a
  // stale teaser would change the public course-detail banner). Fields come
  // from .e2e-runtime.json (written by start-server.ts); a runtime file
  // without them (pre-admin seed) skips the restore with a warning.
  if (runtime.courseVideoBaseline && runtime.seededVideoIds) {
    // All memberships first (FK-safe before deleting videos), then any video
    // the admin journeys created ("add new video") — seeded videos are kept
    // (only they carry progress rows), then the seeded order is re-inserted.
    await pool.query('DELETE FROM course_videos')
    await pool.query('DELETE FROM videos WHERE id <> ALL($1::uuid[])', [
      runtime.seededVideoIds,
    ])
    for (const cv of runtime.courseVideoBaseline) {
      await pool.query(
        'INSERT INTO course_videos (course_id, video_id, position) VALUES ($1, $2, $3)',
        [cv.courseId, cv.videoId, cv.position],
      )
    }
    // The seed sets no teaser — clear any the admin journeys set.
    await pool.query('UPDATE courses SET teaser_video_id = NULL')
  } else {
    console.warn(
      '[e2e] runtime file has no admin baseline (courseVideoBaseline/seededVideoIds) — ' +
        'skipping the admin state restore; restart `pnpm e2e:server` to re-seed.',
    )
  }

  // Restore the course fields the admin journeys mutate (sortOrder, description,
  // published/unlisted/free flags). The mock server's /__reset restores its
  // global catalogue the same way, so both backends hand every test the same
  // clean starting point and the journeys never restore field values manually.
  if (runtime.courseFieldsBaseline) {
    for (const course of runtime.courseFieldsBaseline) {
      await pool.query(
        `UPDATE courses
            SET sort_order = $2, description = $3, is_published = $4,
                is_unlisted = $5, is_free = $6
           WHERE id = $1`,
        [
          course.id,
          course.sortOrder,
          course.description,
          course.isPublished,
          course.isUnlisted,
          course.isFree,
        ],
      )
    }
  } else {
    console.warn(
      '[e2e] runtime file has no courseFieldsBaseline — skipping the course-field ' +
        'restore; restart `pnpm e2e:server` to re-seed.',
    )
  }

  // Restore the unlisted-courses fixture (E2E_TEST_PLAN.md): the U1 journey
  // relists/unlists it, so without this a crashed (or finished) journey would
  // leave a catalogue-visible course behind for later journeys.
  if (runtime.unlistedCourseId) {
    await pool.query('UPDATE courses SET is_unlisted = TRUE WHERE id = $1', [
      runtime.unlistedCourseId,
    ])
  } else {
    console.warn(
      '[e2e] runtime file has no unlistedCourseId — skipping the unlisted-fixture ' +
        'restore; restart `pnpm e2e:server` to re-seed.',
    )
  }

  // Delete the courses the creation journeys make via the admin UI
  // (admin-course-creation.spec.ts). They carry no videos/plans today; the
  // course_videos guard is for future journeys that attach some. The title
  // PREFIX is the marker (the C2 journey renames the course, keeping the
  // prefix) — mirror E2E_CREATED_COURSE_NAME in the front end's
  // e2e-tests/test-data.ts.
  const CREATED_COURSE_TITLE = 'E2E Created Course%'
  await pool.query(
    `DELETE FROM course_videos WHERE course_id IN
       (SELECT id FROM courses WHERE title LIKE $1)`,
    [CREATED_COURSE_TITLE],
  )
  await pool.query('DELETE FROM courses WHERE title LIKE $1', [CREATED_COURSE_TITLE])
} finally {
  await pool.end()
}