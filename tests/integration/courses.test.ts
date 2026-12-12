import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { request } from '../helpers/api';
import { execSync } from 'child_process';
import app from '../../src/app';
import { getPrismaClient, disconnectPrisma } from '../../src/lib/prisma';

let container: StartedPostgreSqlContainer;
let courseId: string;

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16').start();
  process.env.DATABASE_URL = container.getConnectionUri();
  execSync('npx prisma migrate deploy', {
    env: { ...process.env, DATABASE_URL: container.getConnectionUri(), DIRECT_URL: container.getConnectionUri() },
  });

  // User matching the Clerk mock in tests/setup.ts
  const videoUser = await getPrismaClient().user.create({
    data: { clerkUserId: 'user_test_clerk_123', email: 'videouser@test.com' },
  });

  await getPrismaClient().video.createMany({
    data: [
      { id: '550e8400-e29b-41d4-a716-446655440001', title: 'Video One', url: 'https://example.com/v1', thumbnail: 'https://example.com/v1.jpg' },
      { id: '550e8400-e29b-41d4-a716-446655440002', title: 'Video Two', url: 'https://example.com/v2', thumbnail: 'https://example.com/v2.jpg' },
      { id: '550e8400-e29b-41d4-a716-446655440003', title: 'Video Three', url: 'https://example.com/v3', thumbnail: 'https://example.com/v3.jpg' },
    ],
  });

  const course = await getPrismaClient().course.create({
    data: { title: 'Test Course', description: 'A test course', isPublished: true, sortOrder: 1 },
  });
  courseId = course.id;

   await getPrismaClient().courseVideo.createMany({
     data: [
       { courseId, videoId: '550e8400-e29b-41d4-a716-446655440001', position: 1 },
       { courseId, videoId: '550e8400-e29b-41d4-a716-446655440002', position: 2 },
       { courseId, videoId: '550e8400-e29b-41d4-a716-446655440003', position: 3 },
     ],
   });

   // 550e8400-e29b-41d4-a716-446655440001: watched, 550e8400-e29b-41d4-a716-446655440002: in-progress, 550e8400-e29b-41d4-a716-446655440003: no entry (defaults to unwatched/0)
   await getPrismaClient().userVideoProgress.createMany({
     data: [
       { userId: videoUser.id, videoId: '550e8400-e29b-41d4-a716-446655440001', watched: true, progressSecs: 0 },
       { userId: videoUser.id, videoId: '550e8400-e29b-41d4-a716-446655440002', watched: false, progressSecs: 120 },
     ],
   });
}, 60_000);

afterAll(async () => {
  await getPrismaClient().userVideoProgress.deleteMany();
  await getPrismaClient().courseVideo.deleteMany();
  await getPrismaClient().planCourse.deleteMany();
  await getPrismaClient().subscription.deleteMany();
  await getPrismaClient().video.deleteMany();
  await getPrismaClient().course.deleteMany();
  await getPrismaClient().plan.deleteMany();
  await getPrismaClient().user.deleteMany();
  await disconnectPrisma();
  await container.stop();
});

describe('GET /courses', () => {
  it('returns 200 with a list of published courses and pagination metadata', async () => {
    const res = await request(app).get('/courses');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(Array.isArray(res.body.data)).toBe(true);
    expect(res.body.data.length).toBeGreaterThan(0);
    expect(res.body.data[0]).toMatchObject({
      id: expect.any(String),
      title: 'Test Course',
      description: 'A test course',
      sortOrder: 1,
    });
    expect(res.body.pagination).toMatchObject({
      total: expect.any(Number),
      limit: expect.any(Number),
      offset: 0,
      hasMore: false,
    });
  });

  it('does not return unpublished courses', async () => {
    await getPrismaClient().course.create({
      data: { title: 'Hidden Course', isPublished: false, sortOrder: 99 },
    });

    const res = await request(app).get('/courses');

    expect(res.status).toBe(200);
    expect(res.body.data.every((c: { title: string }) => c.title !== 'Hidden Course')).toBe(true);
  });

  it('respects limit and offset query parameters', async () => {
    const res = await request(app).get('/courses?limit=1&offset=0');

    expect(res.status).toBe(200);
    expect(res.body.data.length).toBe(1);
    expect(res.body.pagination.limit).toBe(1);
  });
});

describe('GET /courses/:id', () => {
  it('returns 200 with the correct course', async () => {
    const res = await request(app).get(`/courses/${courseId}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toMatchObject({
      id: courseId,
      title: 'Test Course',
      description: 'A test course',
      sortOrder: 1,
    });
  });

  it('returns 404 for a valid UUID that does not exist', async () => {
    const res = await request(app).get('/courses/00000000-0000-0000-0000-000000000000');

    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toBe('Course not found');
  });

  it('returns 400 for an invalid UUID format', async () => {
    const res = await request(app).get('/courses/not-a-valid-uuid');

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toBe('Invalid course ID format');
  });
});

describe('GET /courses/:id/videos', () => {
  it('returns 200 with videos in position order and per-user progress', async () => {
    const res = await request(app).get(`/courses/${courseId}/videos`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toMatchObject([
      { id: '550e8400-e29b-41d4-a716-446655440001', title: 'Video One', url: 'https://example.com/v1', thumbnail: 'https://example.com/v1.jpg', watched: true, progressSecs: 0 },
      { id: '550e8400-e29b-41d4-a716-446655440002', title: 'Video Two', url: 'https://example.com/v2', thumbnail: 'https://example.com/v2.jpg', watched: false, progressSecs: 120 },
      { id: '550e8400-e29b-41d4-a716-446655440003', title: 'Video Three', url: 'https://example.com/v3', thumbnail: 'https://example.com/v3.jpg', watched: false, progressSecs: 0 },
    ]);
    expect(res.body.pagination).toMatchObject({
      total: 3,
      limit: 20,
      offset: 0,
      hasMore: false,
    });
  });

  it('respects limit and offset query parameters', async () => {
    const res = await request(app).get(`/courses/${courseId}/videos?limit=1&offset=1`);

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject([
      { id: '550e8400-e29b-41d4-a716-446655440002', watched: false, progressSecs: 120 },
    ]);
    expect(res.body.pagination).toMatchObject({
      total: 3,
      limit: 1,
      offset: 1,
      hasMore: true,
    });
  });

  it('returns 400 for an invalid course UUID', async () => {
    const res = await request(app).get('/courses/not-a-uuid/videos');

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toBe('Invalid course ID format');
  });
});

describe('course responses include linked plans', () => {
  let activePlanId: string;
  let inactivePlanId: string;

  beforeAll(async () => {
    const activePlan = await getPrismaClient().plan.create({
      data: {
        name: 'Ballet Monthly',
        isFree: false,
        isActive: true,
        billingInterval: 'monthly',
        pricePence: 1999,
      },
    });
    activePlanId = activePlan.id;

    const inactivePlan = await getPrismaClient().plan.create({
      data: { name: 'Retired Plan', isActive: false, pricePence: 500 },
    });
    inactivePlanId = inactivePlan.id;

    await getPrismaClient().planCourse.createMany({
      data: [
        { planId: activePlanId, courseId },
        { planId: inactivePlanId, courseId },
      ],
    });
  });

  afterAll(async () => {
    await getPrismaClient().planCourse.deleteMany();
    await getPrismaClient().plan.deleteMany();
  });

  it('GET /courses/:id includes the active plan summary and excludes inactive plans', async () => {
    const res = await request(app).get(`/courses/${courseId}`);

    expect(res.status).toBe(200);
    expect(res.body.data.plans).toEqual([
      {
        id: activePlanId,
        name: 'Ballet Monthly',
        pricePence: 1999,
        billingInterval: 'monthly',
        isFree: false,
        isActive: true,
      },
    ]);
    expect(res.body.data.plans.every((p: { id: string }) => p.id !== inactivePlanId)).toBe(true);
  });

  it('GET /courses includes the plans array on each course', async () => {
    const res = await request(app).get('/courses');

    expect(res.status).toBe(200);
    const course = res.body.data.find((c: { id: string }) => c.id === courseId);
    expect(course.plans).toMatchObject([{ id: activePlanId, name: 'Ballet Monthly' }]);
  });

  it('returns an empty plans array for a course with no linked plans', async () => {
    const orphanCourse = await getPrismaClient().course.create({
      data: { title: 'Orphan Course', isPublished: true, sortOrder: 50 },
    });

    try {
      const res = await request(app).get(`/courses/${orphanCourse.id}`);

      expect(res.status).toBe(200);
      expect(res.body.data.plans).toEqual([]);
    } finally {
      await getPrismaClient().course.delete({ where: { id: orphanCourse.id } });
    }
  });
});
