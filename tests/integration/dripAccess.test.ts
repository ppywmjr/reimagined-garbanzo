/**
 * Integration tests for drip-release video visibility.
 *
 * Runs the real app against a real Postgres (testcontainers, migrations
 * applied). Users are switched by overriding the Clerk mock's getAuth per
 * test; cohort start dates are seeded as London-midnight instants relative to
 * today (no fake timers — real DB timing stays intact).
 *
 * See project-planning/video-drip-release/INTEGRATION_TEST_PLAN.md (scenarios
 * A1–A11, B1–B4).
 */
import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { getAuth } from '@clerk/express';
import { vi } from 'vitest';
import { request } from '../helpers/api';
import { execSync } from 'child_process';
import { randomUUID } from 'crypto';
import app from '../../src/app';
import { getPrismaClient, disconnectPrisma } from '../../src/lib/prisma';
import {
  addLondonDays,
  londonDateParts,
  londonMidnightUtc,
} from '../../src/lib/videoRelease';

let container: StartedPostgreSqlContainer;

// Fixture ids
let dripCourseId: string;
let lessonVideoIds: string[]; // positions 1..3
let teaserVideoId: string; // position 4, the course teaser
let earlyPlanId: string;
let latePlanId: string;
let instantCourseId: string;
let instantVideoIds: string[];
let endedCourseId: string;
let endedLatePlanId: string;
let noPlanCourseId: string;

/** London midnight today. */
function londonToday(): Date {
  const p = londonDateParts(new Date());
  return londonMidnightUtc(p.year, p.month, p.day);
}

/** London midnight n days from today (negative = past). */
function londonDaysFromToday(n: number): Date {
  return addLondonDays(londonToday(), n);
}

/** Switch the mocked Clerk identity for subsequent requests. */
function asUser(clerkUserId: string) {
  vi.mocked(getAuth).mockReturnValue({ userId: clerkUserId, isAuthenticated: true } as any);
}

async function seedUser(clerkUserId: string, email: string) {
  return getPrismaClient().user.create({
    data: { clerkUserId, email },
  });
}

async function seedSubscription(userId: string, planId: string, cohortStartDate: Date | null) {
  return getPrismaClient().subscription.create({
    data: { userId, planId, status: 'active', cohortStartDate },
  });
}

interface VideoRow {
  id: string;
  title: string;
  url: string | null;
  isLocked: boolean;
  releasedAt: string | null;
}

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16').start();
  process.env.DATABASE_URL = container.getConnectionUri();
  execSync('npx prisma migrate deploy', {
    env: { ...process.env, DATABASE_URL: container.getConnectionUri(), DIRECT_URL: container.getConnectionUri() },
  });

  const db = getPrismaClient();

  // ── Drip course: 3 lesson videos + 1 teaser, 3 release days ─────────────
  const videoData = [1, 2, 3, 4].map((n) => ({
    title: `Drip Video ${n}`,
    url: `https://example.com/drip-v${n}`,
    thumbnail: `https://example.com/drip-v${n}.jpg`,
  }));
  const videos = await db.video.createManyAndReturn({ data: videoData });
  lessonVideoIds = videos.slice(0, 3).map((v) => v.id);
  teaserVideoId = videos[3].id;

  const dripCourse = await db.course.create({
    data: {
      title: 'Flutters Drip',
      isPublished: true,
      sortOrder: 1,
      releaseMode: 'daily_drip',
      videoReleaseDayCount: 3,
      teaserVideoId,
    },
  });
  dripCourseId = dripCourse.id;

  await db.courseVideo.createMany({
    data: [
      { courseId: dripCourseId, videoId: lessonVideoIds[0], position: 1 },
      { courseId: dripCourseId, videoId: lessonVideoIds[1], position: 2 },
      { courseId: dripCourseId, videoId: lessonVideoIds[2], position: 3 },
      { courseId: dripCourseId, videoId: teaserVideoId, position: 4 },
    ],
  });

  // ── Plans: early (fixed cohort) + late (purchase-date cohort), same price ─
  const earlyPlan = await db.plan.create({
    data: {
      name: 'Flutters Early',
      isActive: true,
      releaseMode: 'daily_drip',
      cohortMode: 'fixed_date',
      cohortStartDate: londonToday(),
      pricePence: 2500,
    },
  });
  earlyPlanId = earlyPlan.id;
  const latePlan = await db.plan.create({
    data: {
      name: 'Flutters Late',
      isActive: true,
      releaseMode: 'daily_drip',
      cohortMode: 'purchase_date',
      pricePence: 2500,
    },
  });
  latePlanId = latePlan.id;
  await db.planCourse.createMany({
    data: [
      { planId: earlyPlanId, courseId: dripCourseId },
      { planId: latePlanId, courseId: dripCourseId },
    ],
  });

  // ── Instant-release course (regression: drip logic must not leak) ─────────
  const instantVideos = await db.video.createManyAndReturn({
    data: [1, 2].map((n) => ({
      title: `Instant Video ${n}`,
      url: `https://example.com/instant-v${n}`,
      thumbnail: `https://example.com/instant-v${n}.jpg`,
    })),
  });
  instantVideoIds = instantVideos.map((v) => v.id);
  const instantCourse = await db.course.create({
    data: { title: 'Instant Course', isPublished: true, sortOrder: 2 },
  });
  instantCourseId = instantCourse.id;
  await db.courseVideo.createMany({
    data: [
      { courseId: instantCourseId, videoId: instantVideoIds[0], position: 1 },
      { courseId: instantCourseId, videoId: instantVideoIds[1], position: 2 },
    ],
  });
  const instantPlan = await db.plan.create({ data: { name: 'Instant Plan', isActive: true, pricePence: 1000 } });
  await db.planCourse.create({ data: { planId: instantPlan.id, courseId: instantCourseId } });

  // ── Drip course whose cohort has ENDED (for plan-window tests) ────────────
  const endedCourse = await db.course.create({
    data: {
      title: 'Ended Drip Course',
      isPublished: true,
      sortOrder: 3,
      releaseMode: 'daily_drip',
      videoReleaseDayCount: 3,
    },
  });
  endedCourseId = endedCourse.id;
  await db.plan.create({
    data: {
      name: 'Ended Early Plan',
      isActive: true,
      releaseMode: 'daily_drip',
      cohortMode: 'fixed_date',
      cohortStartDate: londonDaysFromToday(-10),
      pricePence: 2500,
    },
  }).then(async (endedEarlyPlan) => {
    const endedLate = await db.plan.create({
      data: {
        name: 'Ended Late Plan',
        isActive: true,
        releaseMode: 'daily_drip',
        cohortMode: 'purchase_date',
        pricePence: 2500,
      },
    });
    endedLatePlanId = endedLate.id;
    await db.planCourse.createMany({
      data: [
        { planId: endedEarlyPlan.id, courseId: endedCourseId },
        { planId: endedLate.id, courseId: endedCourseId },
      ],
    });
  });

  // ── Course with no plans ──────────────────────────────────────────────────
  const noPlanCourse = await db.course.create({
    data: { title: 'No Plan Course', isPublished: true, sortOrder: 4 },
  });
  noPlanCourseId = noPlanCourse.id;

  // ── Users + cohort-stamped subscriptions (one per scenario) ───────────────
  const userEarlyBefore = await seedUser('clerk_early_before', 'early-before@test.com');
  await seedSubscription(userEarlyBefore.id, earlyPlanId, londonDaysFromToday(1)); // not started

  const userDay0 = await seedUser('clerk_day0', 'day0@test.com');
  await seedSubscription(userDay0.id, earlyPlanId, londonToday()); // day zero

  const userMid = await seedUser('clerk_mid', 'mid@test.com');
  await seedSubscription(userMid.id, earlyPlanId, londonDaysFromToday(-1)); // mid-course

  const userEnd = await seedUser('clerk_end', 'end@test.com');
  await seedSubscription(userEnd.id, earlyPlanId, londonDaysFromToday(-5)); // finished

  const userLate = await seedUser('clerk_late', 'late@test.com');
  await seedSubscription(userLate.id, latePlanId, londonToday()); // purchased today

  const userMulti = await seedUser('clerk_multi', 'multi@test.com');
  await seedSubscription(userMulti.id, earlyPlanId, londonDaysFromToday(1));
  await seedSubscription(userMulti.id, latePlanId, londonDaysFromToday(-1));

  const userInstant = await seedUser('clerk_instant', 'instant@test.com');
  await seedSubscription(userInstant.id, (await db.plan.findFirstOrThrow({ where: { name: 'Instant Plan' } })).id, null);

  await seedUser('clerk_none', 'none@test.com'); // no subscriptions at all
}, 120_000);

afterAll(async () => {
  const db = getPrismaClient();
  await db.userVideoProgress.deleteMany();
  await db.subscription.deleteMany();
  await db.courseVideo.deleteMany();
  await db.planCourse.deleteMany();
  await db.course.deleteMany();
  await db.video.deleteMany();
  await db.plan.deleteMany();
  await db.user.deleteMany();
  await disconnectPrisma();
  await container.stop();
});

async function getVideos(courseId: string): Promise<VideoRow[]> {
  const res = await request(app).get(`/me/courses/${courseId}/videos?limit=20`);
  expect(res.status).toBe(200);
  return res.body.data as VideoRow[];
}

describe('A. drip video visibility per user/plan', () => {
  it('A1: early buyer before cohort start sees all lessons locked with future releasedAt dates', async () => {
    asUser('clerk_early_before');
    const videos = await getVideos(dripCourseId);
    // Ordered by position: lessons 1-3, then the teaser.
    const lessons = videos.filter((v) => v.id !== teaserVideoId);
    const teaser = videos.find((v) => v.id === teaserVideoId)!;

    const cohort = londonDaysFromToday(1);
    expect(lessons.map((v) => v.isLocked)).toEqual([true, true, true]);
    expect(lessons.every((v) => v.url === null)).toBe(true);
    expect(lessons.map((v) => v.releasedAt)).toEqual([
      addLondonDays(cohort, 0).toISOString(),
      addLondonDays(cohort, 1).toISOString(),
      addLondonDays(cohort, 2).toISOString(),
    ]);
    // The teaser is the free sample — unlocked even before the cohort starts.
    expect(teaser.isLocked).toBe(false);
    expect(teaser.url).toBe('https://example.com/drip-v4');
  });

  it('A2: day-zero buyer sees exactly one video unlocked', async () => {
    asUser('clerk_day0');
    const videos = await getVideos(dripCourseId);
    const lessons = videos.filter((v) => v.id !== teaserVideoId);

    expect(lessons[0].isLocked).toBe(false);
    expect(lessons[0].url).toBe('https://example.com/drip-v1');
    expect(lessons[1].isLocked).toBe(true);
    expect(lessons[2].isLocked).toBe(true);
    // Unreleased videos carry their unlock instants (London midnights).
    expect(lessons[1].releasedAt).toBe(londonDaysFromToday(1).toISOString());
    expect(lessons[2].releasedAt).toBe(londonDaysFromToday(2).toISOString());
  });

  it('A3: mid-course buyer sees the catch-up bundle (videos 1-2), video 3 locked', async () => {
    asUser('clerk_mid');
    const videos = await getVideos(dripCourseId);
    const lessons = videos.filter((v) => v.id !== teaserVideoId);

    expect(lessons.map((v) => v.isLocked)).toEqual([false, false, true]);
    // Cohort started yesterday: video 3 (position 3, cohort day 2) releases
    // tomorrow at London midnight.
    expect(lessons[2].releasedAt).toBe(londonDaysFromToday(1).toISOString());
  });

  it('A4: buyer after the cohort finished sees everything unlocked (clamped)', async () => {
    asUser('clerk_end');
    const videos = await getVideos(dripCourseId);
    const lessons = videos.filter((v) => v.id !== teaserVideoId);

    expect(lessons.every((v) => v.isLocked === false)).toBe(true);
    expect(lessons.every((v) => v.url !== null)).toBe(true);
  });

  it('A5: late buyer on purchase day sees exactly one video (their own cohort)', async () => {
    asUser('clerk_late');
    const videos = await getVideos(dripCourseId);
    const lessons = videos.filter((v) => v.id !== teaserVideoId);

    expect(lessons.map((v) => v.isLocked)).toEqual([false, true, true]);
  });

  it('A6: the most generous cohort wins when a user holds two subscriptions', async () => {
    asUser('clerk_multi');
    const videos = await getVideos(dripCourseId);
    const lessons = videos.filter((v) => v.id !== teaserVideoId);

    // Cohorts: tomorrow (0 released) and 1 day ago (2 released) → 2 unlocked.
    expect(lessons.map((v) => v.isLocked)).toEqual([false, false, true]);
  });

  it('A7: user without a subscription gets 401 on /me and a fully locked public syllabus', async () => {
    asUser('clerk_none');

    const meRes = await request(app).get(`/me/courses/${dripCourseId}/videos?limit=20`);
    expect(meRes.status).toBe(401);

    const syllabusRes = await request(app).get(`/courses/${dripCourseId}/videos?limit=20`);
    expect(syllabusRes.status).toBe(200);
    const rows = syllabusRes.body.data as Array<{ id: string; isLocked: boolean; url: string | null; releasedAt: string | null }>;
    const lessons = rows.filter((v) => v.id !== teaserVideoId);
    expect(lessons.every((v) => v.isLocked === true)).toBe(true);
    expect(lessons.every((v) => v.url === null)).toBe(true);
    // Non-enrolled viewers get no cohort schedule leaked.
    expect(lessons.every((v) => v.releasedAt === null)).toBe(true);
    // Teaser remains the free sample.
    expect(rows.find((v) => v.id === teaserVideoId)!.isLocked).toBe(false);
  });

  it('A8: single-video route enforces the drip server-side (200/403/404/401)', async () => {
    // Released video for a day-zero user → 200 with the URL.
    asUser('clerk_day0');
    const ok = await request(app).get(`/me/courses/${dripCourseId}/videos/${lessonVideoIds[0]}`);
    expect(ok.status).toBe(200);
    expect(ok.body.data.url).toBe('https://example.com/drip-v1');

    // Unreleased video → 403, no URL leak.
    const forbidden = await request(app).get(`/me/courses/${dripCourseId}/videos/${lessonVideoIds[1]}`);
    expect(forbidden.status).toBe(403);
    expect(forbidden.body).toEqual({ success: false, error: 'Video not released yet' });

    // The teaser is the free sample — watchable even before the cohort starts.
    const teaser = await request(app).get(`/me/courses/${dripCourseId}/videos/${teaserVideoId}`);
    expect(teaser.status).toBe(200);
    expect(teaser.body.data.url).toBe('https://example.com/drip-v4');

    // Unknown video → 404 (existence checked before the release rule).
    const missing = await request(app).get(`/me/courses/${dripCourseId}/videos/${randomUUID()}`);
    expect(missing.status).toBe(404);

    // No subscription → 401.
    asUser('clerk_none');
    const unauthorized = await request(app).get(`/me/courses/${dripCourseId}/videos/${lessonVideoIds[0]}`);
    expect(unauthorized.status).toBe(401);
  });

  it('A9: instant-release courses are unaffected by drip logic (regression)', async () => {
    asUser('clerk_instant');
    const res = await request(app).get(`/me/courses/${instantCourseId}/videos?limit=20`);
    expect(res.status).toBe(200);
    const rows = res.body.data as VideoRow[];
    expect(rows).toHaveLength(2);
    expect(rows.every((v) => v.isLocked === false)).toBe(true);
    expect(rows.every((v) => v.releasedAt === null)).toBe(true);
  });

  it('A10: the drip course appears in GET /me/courses for a subscriber (enrolment is subscription-level)', async () => {
    asUser('clerk_day0');
    const res = await request(app).get('/me/courses?limit=20');
    expect(res.status).toBe(200);
    const ids = (res.body.data as Array<{ id: string }>).map((c) => c.id);
    expect(ids).toContain(dripCourseId);
  });
});

describe('B. GET /courses/:id/plans/current (date-window plan selection)', () => {
  it('B1: offers the early plan while the cohort is still running', async () => {
    const res = await request(app).get(`/courses/${dripCourseId}/plans/current`);
    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(earlyPlanId);
  });

  it('B2: offers the late plan once the cohort has finished', async () => {
    const res = await request(app).get(`/courses/${endedCourseId}/plans/current`);
    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(endedLatePlanId);
  });

  it('B3: returns null data when the course has no active plans', async () => {
    const res = await request(app).get(`/courses/${noPlanCourseId}/plans/current`);
    expect(res.status).toBe(200);
    expect(res.body.data).toBeNull();
  });

  it('B4: 404 for an unknown course', async () => {
    const res = await request(app).get(`/courses/${randomUUID()}/plans/current`);
    expect(res.status).toBe(404);
  });
});