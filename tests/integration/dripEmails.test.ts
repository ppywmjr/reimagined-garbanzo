/**
 * Integration tests for the daily drip-release email pass.
 *
 * Real app + real Postgres (testcontainers) + the real
 * `POST /internal/drip/emails` endpoint. The ONLY mocked boundary is Resend
 * itself (`src/lib/resend.js` → `getResendClient`), replaced with a spy:
 * no test ever hits the Resend API. Assertions cover the spy calls
 * (recipients, subjects, body) and the `release_emails` rows.
 *
 * Each test truncates and reseeds so counts are exact. Cohort/purchase dates
 * are London-midnight instants relative to today (no fake timers).
 *
 * See project-planning/video-drip-release/INTEGRATION_TEST_PLAN.md (C1–C8).
 */
import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import supertest from 'supertest';
import { vi, describe, it, expect, beforeEach, beforeAll, afterAll } from 'vitest';
import { execSync } from 'child_process';
import app from '../../src/app';
import { getPrismaClient, disconnectPrisma } from '../../src/lib/prisma';
import { request } from '../helpers/api';
import {
  addLondonDays,
  londonDateParts,
  londonMidnightUtc,
} from '../../src/lib/videoRelease';

// The one mocked boundary: Resend. Never a real network call.
vi.mock('../../src/lib/resend.js', () => ({
  getResendClient: vi.fn(),
}));

// eslint-disable-next-line import/first
import { getResendClient } from '../../src/lib/resend.js';

let container: StartedPostgreSqlContainer;
const mockEmailsSend = vi.fn();

function londonToday(): Date {
  const p = londonDateParts(new Date());
  return londonMidnightUtc(p.year, p.month, p.day);
}

function londonDaysFromToday(n: number): Date {
  return addLondonDays(londonToday(), n);
}

async function resetDb() {
  const db = getPrismaClient();
  await db.releaseEmail.deleteMany();
  await db.userVideoProgress.deleteMany();
  await db.subscription.deleteMany();
  await db.courseVideo.deleteMany();
  await db.planCourse.deleteMany();
  await db.course.deleteMany();
  await db.video.deleteMany();
  await db.plan.deleteMany();
  await db.user.deleteMany();
}

interface DripFixture {
  courseId: string;
  earlyPlanId: string;
  latePlanId: string;
}

async function seedDripCourse(title = 'Flutters Drip'): Promise<DripFixture> {
  const db = getPrismaClient();
  const videos = await db.video.createManyAndReturn({
    data: ['One', 'Two', 'Three'].map((word, i) => ({
      title: `Drip Video ${word}`,
      url: `https://example.com/drip-v${i + 1}`,
      thumbnail: `https://example.com/drip-v${i + 1}.jpg`,
    })),
  });
  const course = await db.course.create({
    data: {
      title,
      isPublished: true,
      sortOrder: 1,
      releaseMode: 'daily_drip',
      videoReleaseDayCount: 3,
    },
  });
  await db.courseVideo.createMany({
    data: videos.map((v, i) => ({ courseId: course.id, videoId: v.id, position: i + 1 })),
  });
  const earlyPlan = await db.plan.create({
    data: {
      name: `${title} Early`,
      isActive: true,
      releaseMode: 'daily_drip',
      cohortMode: 'fixed_date',
      cohortStartDate: londonToday(),
      pricePence: 2500,
    },
  });
  const latePlan = await db.plan.create({
    data: {
      name: `${title} Late`,
      isActive: true,
      releaseMode: 'daily_drip',
      cohortMode: 'purchase_date',
      pricePence: 2500,
    },
  });
  await db.planCourse.createMany({
    data: [
      { planId: earlyPlan.id, courseId: course.id },
      { planId: latePlan.id, courseId: course.id },
    ],
  });
  return { courseId: course.id, earlyPlanId: earlyPlan.id, latePlanId: latePlan.id };
}

async function seedSub(options: {
  clerkUserId: string;
  email: string;
  planId: string;
  cohortStartDate: Date | null;
  createdAt?: Date;
  status?: 'active' | 'cancelled';
}) {
  const db = getPrismaClient();
  const user = await db.user.create({
    data: { clerkUserId: options.clerkUserId, email: options.email },
  });
  await db.subscription.create({
    data: {
      userId: user.id,
      planId: options.planId,
      status: options.status ?? 'active',
      cohortStartDate: options.cohortStartDate,
      ...(options.createdAt ? { createdAt: options.createdAt } : {}),
    },
  });
}

async function runEmails() {
  const res = await request(app).post('/internal/drip/emails');
  expect(res.status).toBe(200);
  return res.body.data as {
    sent: number;
    failed: number;
    skipped: number;
    dryRun: boolean;
    courses: number;
    subscriptions: number;
  };
}

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16').start();
  process.env.DATABASE_URL = container.getConnectionUri();
  execSync('npx prisma migrate deploy', {
    env: { ...process.env, DATABASE_URL: container.getConnectionUri(), DIRECT_URL: container.getConnectionUri() },
  });
}, 120_000);

afterAll(async () => {
  await disconnectPrisma();
  await container.stop();
});

beforeEach(async () => {
  // Truncate everything so each test seeds its own scenario and exact
  // counts hold (tests share one container for speed).
  await resetDb();
  vi.clearAllMocks();
  delete process.env.DRIP_EMAIL_DRY_RUN;
  vi.mocked(getResendClient).mockReturnValue({
    emails: { send: mockEmailsSend },
  } as any);
  mockEmailsSend.mockResolvedValue({ data: { id: 're_test_1' }, error: null });
});

describe('C. POST /internal/drip/emails (Resend mocked at lib/resend)', () => {
  it('C1: emails an early buyer about every video released since purchase', async () => {
    const fixture = await seedDripCourse();
    // Purchased 4 days ago; cohort started 3 days ago → all 3 videos
    // released after purchase by now (cohort day 3, capped at 3 videos).
    await seedSub({
      clerkUserId: 'clerk_early',
      email: 'early@test.com',
      planId: fixture.earlyPlanId,
      cohortStartDate: londonDaysFromToday(-3),
      createdAt: new Date(Date.now() - 4 * 86400_000),
    });

    const data = await runEmails();

    expect(data.sent).toBe(3);
    expect(data.failed).toBe(0);
    expect(data.courses).toBe(1);

    // One send per video, in release order, to the buyer's email.
    expect(mockEmailsSend).toHaveBeenCalledTimes(3);
    const firstCall = mockEmailsSend.mock.calls[0][0];
    expect(firstCall.to).toBe('early@test.com');
    expect(firstCall.subject).toBe('New video available: Drip Video One');
    expect(firstCall.html).toContain('Flutters Drip');
    expect(firstCall.html).toContain('Day 1 of 3');
    const subjects = mockEmailsSend.mock.calls.map((call) => (call[0] as { subject: string }).subject);
    expect(subjects).toEqual([
      'New video available: Drip Video One',
      'New video available: Drip Video Two',
      'New video available: Drip Video Three',
    ]);

    // Rows recorded with the right day indexes (idempotency guard).
    const rows = await getPrismaClient().releaseEmail.findMany({
      where: { courseId: fixture.courseId },
      orderBy: { dayIndex: 'asc' },
    });
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.dayIndex)).toEqual([0, 1, 2]);
    expect(rows.every((r) => r.status === 'sent')).toBe(true);
  });

  it('C2: a second run sends nothing new (idempotent re-runs)', async () => {
    const fixture = await seedDripCourse();
    await seedSub({
      clerkUserId: 'clerk_early',
      email: 'early@test.com',
      planId: fixture.earlyPlanId,
      cohortStartDate: londonDaysFromToday(-3),
      createdAt: new Date(Date.now() - 4 * 86400_000),
    });

    const first = await runEmails();
    expect(first.sent).toBe(3);
    expect(mockEmailsSend).toHaveBeenCalledTimes(3);

    const second = await runEmails();
    expect(second.sent).toBe(0);
    expect(second.skipped).toBe(3);
    // Spy call count unchanged — no duplicate emails on re-run.
    expect(mockEmailsSend).toHaveBeenCalledTimes(3);

    const rows = await getPrismaClient().releaseEmail.findMany({
      where: { courseId: fixture.courseId },
    });
    expect(rows).toHaveLength(3);
  });

  it('C3: a mid-course buyer gets no catch-up emails, only post-purchase releases', async () => {
    const fixture = await seedDripCourse();
    // Cohort started 3 days ago; purchased 2 days ago → videos 1-2 were
    // already released at purchase (visible in the UI, no email), video 3
    // released yesterday midnight → exactly one email.
    await seedSub({
      clerkUserId: 'clerk_mid',
      email: 'mid@test.com',
      planId: fixture.earlyPlanId,
      cohortStartDate: londonDaysFromToday(-3),
      createdAt: new Date(Date.now() - 2 * 86400_000),
    });

    const data = await runEmails();

    expect(data.sent).toBe(1);
    expect(data.skipped).toBeGreaterThanOrEqual(2);
    expect(mockEmailsSend).toHaveBeenCalledTimes(1);
    expect(mockEmailsSend.mock.calls[0][0]).toMatchObject({
      to: 'mid@test.com',
      subject: 'New video available: Drip Video Three',
    });
  });

  it('C4: a late buyer is not emailed about the video they bought with, then gets the next day', async () => {
    const fixture = await seedDripCourse();
    // Purchased yesterday (cohort = yesterday midnight, purchase an hour
    // later). Video 1 released at/before purchase → no email. Video 2
    // released at today's London midnight → exactly one email.
    const cohort = londonDaysFromToday(-1);
    await seedSub({
      clerkUserId: 'clerk_late',
      email: 'late@test.com',
      planId: fixture.latePlanId,
      cohortStartDate: cohort,
      createdAt: new Date(cohort.getTime() + 3600_000),
    });

    const data = await runEmails();

    expect(data.sent).toBe(1);
    expect(mockEmailsSend).toHaveBeenCalledTimes(1);
    expect(mockEmailsSend.mock.calls[0][0]).toMatchObject({
      to: 'late@test.com',
      subject: 'New video available: Drip Video Two',
    });
  });

  it('C5: rejects requests without the internal API key and sends nothing', async () => {
    const fixture = await seedDripCourse();
    await seedSub({
      clerkUserId: 'clerk_early',
      email: 'early@test.com',
      planId: fixture.earlyPlanId,
      cohortStartDate: londonDaysFromToday(-3),
      createdAt: new Date(Date.now() - 4 * 86400_000),
    });

    const res = await supertest(app).post('/internal/drip/emails');

    expect(res.status).toBe(401);
    expect(mockEmailsSend).not.toHaveBeenCalled();
  });

  it('C6: dry-run mode reports eligibility without sending or recording', async () => {
    process.env.DRIP_EMAIL_DRY_RUN = 'true';
    const fixture = await seedDripCourse();
    await seedSub({
      clerkUserId: 'clerk_early',
      email: 'early@test.com',
      planId: fixture.earlyPlanId,
      cohortStartDate: londonDaysFromToday(-3),
      createdAt: new Date(Date.now() - 4 * 86400_000),
    });

    const data = await runEmails();

    expect(data.dryRun).toBe(true);
    expect(data.sent).toBe(3); // would-be sends
    expect(mockEmailsSend).not.toHaveBeenCalled();
    const rows = await getPrismaClient().releaseEmail.findMany();
    expect(rows).toHaveLength(0);
  });

  it('C7: a Resend failure is counted, leaves no rows, and retries on the next run', async () => {
    const fixture = await seedDripCourse();
    await seedSub({
      clerkUserId: 'clerk_early',
      email: 'early@test.com',
      planId: fixture.earlyPlanId,
      cohortStartDate: londonDaysFromToday(-3),
      createdAt: new Date(Date.now() - 4 * 86400_000),
    });

    // First run: Resend is down.
    mockEmailsSend.mockRejectedValue(new Error('resend down'));
    const failed = await runEmails();
    expect(failed.sent).toBe(0);
    expect(failed.failed).toBe(3);
    const rowsAfterFailure = await getPrismaClient().releaseEmail.findMany();
    expect(rowsAfterFailure).toHaveLength(0); // nothing recorded → retryable

    // Second run: Resend recovers → the same three emails go out.
    mockEmailsSend.mockResolvedValue({ data: { id: 're_test_2' }, error: null });
    const retried = await runEmails();
    expect(retried.sent).toBe(3);
    expect(mockEmailsSend).toHaveBeenCalledTimes(6); // 3 failed + 3 succeeded
    const rows = await getPrismaClient().releaseEmail.findMany({
      where: { courseId: fixture.courseId },
    });
    expect(rows).toHaveLength(3);
  });

  it('C8: skips cohort-less, cancelled, and non-drip subscriptions entirely', async () => {
    const fixture = await seedDripCourse();
    // Cohort-less subscription on the drip course (e.g. legacy instant plan).
    await seedSub({
      clerkUserId: 'clerk_nocohort',
      email: 'nocohort@test.com',
      planId: fixture.earlyPlanId,
      cohortStartDate: null,
      createdAt: new Date(Date.now() - 4 * 86400_000),
    });
    // Cancelled subscription — access revoked, no emails.
    await seedSub({
      clerkUserId: 'clerk_cancelled',
      email: 'cancelled@test.com',
      planId: fixture.earlyPlanId,
      cohortStartDate: londonDaysFromToday(-3),
      createdAt: new Date(Date.now() - 4 * 86400_000),
      status: 'cancelled',
    });
    // A non-drip course is never even considered.
    const db = getPrismaClient();
    const instantCourse = await db.course.create({
      data: { title: 'Instant Course', isPublished: true, sortOrder: 2 },
    });
    const instantPlan = await db.plan.create({ data: { name: 'Instant Plan', isActive: true } });
    await db.planCourse.create({ data: { planId: instantPlan.id, courseId: instantCourse.id } });
    const instantUser = await db.user.create({
      data: { clerkUserId: 'clerk_instant', email: 'instant@test.com' },
    });
    await db.subscription.create({
      data: { userId: instantUser.id, planId: instantPlan.id, status: 'active' },
    });

    const data = await runEmails();

    expect(data.sent).toBe(0);
    expect(data.failed).toBe(0);
    expect(data.courses).toBe(1); // only the drip course is processed
    expect(data.subscriptions).toBe(0); // both drip subs filtered out
    expect(mockEmailsSend).not.toHaveBeenCalled();
  });
});