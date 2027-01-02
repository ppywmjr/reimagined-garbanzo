import { vi } from 'vitest';
import { getAuth } from '@clerk/express';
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

  it('does not return unlisted courses in the catalogue but serves them by direct id', async () => {
    const unlisted = await getPrismaClient().course.create({
      data: { title: 'Unlisted Course', isPublished: true, isUnlisted: true, sortOrder: 98 },
    });

    const res = await request(app).get('/courses');

    expect(res.status).toBe(200);
    expect(res.body.data.every((c: { title: string }) => c.title !== 'Unlisted Course')).toBe(true);
    // Direct link still works: the single-course endpoint ignores isUnlisted.
    const direct = await request(app).get(`/courses/${unlisted.id}`);
    expect(direct.status).toBe(200);
    expect(direct.body.data).toMatchObject({ title: 'Unlisted Course', isUnlisted: true });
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
    // The mock user has no subscription, so on this paid course every video is
    // locked: urls are withheld (null) and only metadata + progress are returned.
    expect(res.body.data).toMatchObject([
      { id: '550e8400-e29b-41d4-a716-446655440001', title: 'Video One', url: null, thumbnail: 'https://example.com/v1.jpg', watched: true, progressSecs: 0, isLocked: true },
      { id: '550e8400-e29b-41d4-a716-446655440002', title: 'Video Two', url: null, thumbnail: 'https://example.com/v2.jpg', watched: false, progressSecs: 120, isLocked: true },
      { id: '550e8400-e29b-41d4-a716-446655440003', title: 'Video Three', url: null, thumbnail: 'https://example.com/v3.jpg', watched: false, progressSecs: 0, isLocked: true },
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

describe('free courses, teaser videos and admin gating', () => {
  const ADMIN_CLERK_ID = 'user_test_admin_clerk'
  const TEASER_VIDEO_ID = '550e8400-e29b-41d4-a716-446655440002'
  const OTHER_VIDEO_ID = '550e8400-e29b-41d4-a716-446655440001'
  const NON_TEASER_VIDEO_ID = '550e8400-e29b-41d4-a716-446655440003'
  let freeCourseId: string
  let unpublishedCourseId: string

  const setAuth = (userId: string | null) => {
    vi.mocked(getAuth).mockReturnValue({
      userId,
      isAuthenticated: userId !== null,
    } as never)
  }

  beforeAll(async () => {
    await getPrismaClient().user.create({
      data: { clerkUserId: ADMIN_CLERK_ID, email: 'admin@test.com', superAdmin: true },
    })

    const freeCourse = await getPrismaClient().course.create({
      data: { title: 'Free Course', isPublished: true, isFree: true, sortOrder: 60 },
    })
    freeCourseId = freeCourse.id
    await getPrismaClient().courseVideo.create({
      data: { courseId: freeCourseId, videoId: NON_TEASER_VIDEO_ID, position: 1 },
    })

    const unpublishedCourse = await getPrismaClient().course.create({
      data: { title: 'Unpublished Course', isPublished: false, sortOrder: 61 },
    })
    unpublishedCourseId = unpublishedCourse.id

    // The main paid course gets a teaser video.
    await getPrismaClient().course.update({
      where: { id: courseId },
      data: { teaserVideoId: TEASER_VIDEO_ID },
    })
  })

  afterAll(async () => {
    await getPrismaClient().course.update({
      where: { id: courseId },
      data: { teaserVideoId: null },
    })
    await getPrismaClient().courseVideo.deleteMany({ where: { courseId: freeCourseId } })
    await getPrismaClient().course.delete({ where: { id: freeCourseId } })
    await getPrismaClient().course.delete({ where: { id: unpublishedCourseId } })
    await getPrismaClient().user.delete({ where: { clerkUserId: ADMIN_CLERK_ID } })
    setAuth('user_test_clerk_123')
  })

  afterEach(() => {
    setAuth('user_test_clerk_123')
  })

  describe('course responses', () => {
    it('GET /courses/:id includes isFree and the teaser video', async () => {
      const res = await request(app).get(`/courses/${courseId}`)

      expect(res.status).toBe(200)
      expect(res.body.data).toMatchObject({
        isFree: false,
        teaserVideo: { id: TEASER_VIDEO_ID, title: 'Video Two' },
      })
    })

    it('GET /courses/:id reports isFree true and a null teaser for free courses', async () => {
      const res = await request(app).get(`/courses/${freeCourseId}`)

      expect(res.status).toBe(200)
      expect(res.body.data.isFree).toBe(true)
      expect(res.body.data.teaserVideo).toBeNull()
    })

    it('GET /courses includes isFree on every course', async () => {
      const res = await request(app).get('/courses')

      expect(res.status).toBe(200)
      const course = res.body.data.find((c: { id: string }) => c.id === courseId)
      const freeCourse = res.body.data.find((c: { id: string }) => c.id === freeCourseId)
      expect(course.isFree).toBe(false)
      expect(freeCourse.isFree).toBe(true)
    })
  })

  describe('GET /courses/:id/videos isLocked flags', () => {
    it('anonymous users on a paid course see only the teaser unlocked', async () => {
      setAuth(null)

      const res = await request(app).get(`/courses/${courseId}/videos`)

      expect(res.status).toBe(200)
      const byId = Object.fromEntries(res.body.data.map((v: { id: string }) => [v.id, v.isLocked]))
      expect(byId[TEASER_VIDEO_ID]).toBe(false)
      expect(byId[OTHER_VIDEO_ID]).toBe(true)
      expect(byId[NON_TEASER_VIDEO_ID]).toBe(true)
    })

    it('anonymous users see every video unlocked on a free course', async () => {
      setAuth(null)

      const res = await request(app).get(`/courses/${freeCourseId}/videos`)

      expect(res.status).toBe(200)
      expect(res.body.data.every((v: { isLocked: boolean }) => v.isLocked === false)).toBe(true)
      expect(res.body.data[0].url).toBe('https://example.com/v3')
    })

    it('signed-in users without a subscription see only the teaser unlocked', async () => {
      // Default mocked user has no subscriptions.
      const res = await request(app).get(`/courses/${courseId}/videos`)

      expect(res.status).toBe(200)
      const byId = Object.fromEntries(res.body.data.map((v: { id: string }) => [v.id, v.isLocked]))
      expect(byId[TEASER_VIDEO_ID]).toBe(false)
      expect(byId[OTHER_VIDEO_ID]).toBe(true)
    })

    it('returns 404 for an unpublished course', async () => {
      const res = await request(app).get(`/courses/${unpublishedCourseId}/videos`)

      expect(res.status).toBe(404)
      expect(res.body).toEqual({ success: false, error: 'Course not found' })
    })
  })

  describe('GET /courses/:id/videos/:videoId (public)', () => {
    it('serves the teaser video of a paid course without authentication', async () => {
      setAuth(null)

      const res = await request(app).get(`/courses/${courseId}/videos/${TEASER_VIDEO_ID}`)

      expect(res.status).toBe(200)
      expect(res.body.data).toMatchObject({
        id: TEASER_VIDEO_ID,
        title: 'Video Two',
        url: 'https://example.com/v2',
        thumbnail: 'https://example.com/v2.jpg',
      })
      expect(res.body.data.watched).toBeUndefined()
    })

    it('serves any video of a free course without authentication', async () => {
      setAuth(null)

      const res = await request(app).get(`/courses/${freeCourseId}/videos/${NON_TEASER_VIDEO_ID}`)

      expect(res.status).toBe(200)
      expect(res.body.data.id).toBe(NON_TEASER_VIDEO_ID)
    })

    it('returns 403 for a non-teaser video on a paid course', async () => {
      setAuth(null)

      const res = await request(app).get(`/courses/${courseId}/videos/${OTHER_VIDEO_ID}`)

      expect(res.status).toBe(403)
      expect(res.body.success).toBe(false)
    })

    it('returns 404 when the video is not part of the course', async () => {
      // OTHER_VIDEO_ID is not linked to the free course → not found
      const res = await request(app).get(`/courses/${freeCourseId}/videos/${OTHER_VIDEO_ID}`)

      expect(res.status).toBe(404)
    })

    it('returns 404 for an unpublished course', async () => {
      const res = await request(app).get(`/courses/${unpublishedCourseId}/videos/${TEASER_VIDEO_ID}`)

      expect(res.status).toBe(404)
    })

    it('returns 400 for invalid UUIDs', async () => {
      const res = await request(app).get(`/courses/not-a-uuid/videos/${TEASER_VIDEO_ID}`)

      expect(res.status).toBe(400)
    })
  })

  describe('admin gating on POST/PATCH /courses', () => {
    it('POST /courses returns 403 for an authenticated non-admin', async () => {
      const res = await request(app).post('/courses').send({ title: 'Nope' })

      expect(res.status).toBe(403)
    })

    it('POST /courses returns 401 with no Clerk session', async () => {
      setAuth(null)

      const res = await request(app).post('/courses').send({ title: 'Nope' })

      expect(res.status).toBe(401)
    })

    it('POST /courses creates a free course for a super admin', async () => {
      setAuth(ADMIN_CLERK_ID)

      const res = await request(app).post('/courses').send({
        title: 'Admin Free Course',
        isPublished: true,
        isFree: true,
      })

      expect(res.status).toBe(201)
      expect(res.body.data.isFree).toBe(true)

      await getPrismaClient().course.delete({ where: { id: res.body.data.id } })
    })

    it('PATCH /courses/:id sets a teaser video owned by the course', async () => {
      setAuth(ADMIN_CLERK_ID)

      const res = await request(app)
        .patch(`/courses/${courseId}`)
        .send({ teaserVideoId: TEASER_VIDEO_ID })

      expect(res.status).toBe(200)
      const check = await request(app).get(`/courses/${courseId}`)
      expect(check.body.data.teaserVideo.id).toBe(TEASER_VIDEO_ID)
    })

    it('PATCH /courses/:id rejects a teaser video that is not in the course', async () => {
      setAuth(ADMIN_CLERK_ID)

      const res = await request(app)
        .patch(`/courses/${freeCourseId}`)
        .send({ teaserVideoId: OTHER_VIDEO_ID })

      expect(res.status).toBe(400)
      expect(res.body.error).toBe('Teaser video must belong to this course')
    })

    it('PATCH /courses/:id flips isFree for a super admin', async () => {
      setAuth(ADMIN_CLERK_ID)

      const res = await request(app)
        .patch(`/courses/${freeCourseId}`)
        .send({ isFree: false })

      expect(res.status).toBe(200)
      expect(res.body.data.isFree).toBe(false)

      // restore
      await getPrismaClient().course.update({ where: { id: freeCourseId }, data: { isFree: true } })
    })
  })
})
