import { vi } from 'vitest';
import { getAuth } from '@clerk/express';
import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { request } from '../helpers/api';
import { execSync } from 'child_process';
import { randomUUID } from 'crypto';
import app from '../../src/app';
import { getPrismaClient, disconnectPrisma } from '../../src/lib/prisma';

/**
 * Integration tests for the /admin namespace and GET /me — the admin
 * content-management API. The critical cases are the gating ones: an
 * unauthenticated caller gets 401 and a signed-in non-admin gets 403 on
 * every admin route (R4 of the admin plan).
 */

const ADMIN_CLERK_ID = 'user_test_admin_clerk';
const NON_ADMIN_CLERK_ID = 'user_test_clerk_123'; // matches the setup.ts Clerk mock

let container: StartedPostgreSqlContainer;
let courseId: string;
let draftCourseId: string;
let videoId1: string;
let videoId2: string;
let detachedVideoId: string;

const setAuth = (userId: string | null) => {
  vi.mocked(getAuth).mockReturnValue({
    userId,
    isAuthenticated: userId !== null,
  } as never);
};

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16').start();
  process.env.DATABASE_URL = container.getConnectionUri();
  execSync('npx prisma migrate deploy', {
    env: { ...process.env, DATABASE_URL: container.getConnectionUri(), DIRECT_URL: container.getConnectionUri() },
  });

  await getPrismaClient().user.create({
    data: { clerkUserId: ADMIN_CLERK_ID, email: 'admin@test.com', superAdmin: true },
  });
  await getPrismaClient().user.create({
    data: { clerkUserId: NON_ADMIN_CLERK_ID, email: 'plain@test.com' },
  });

  videoId1 = randomUUID();
  videoId2 = randomUUID();
  detachedVideoId = randomUUID();

  await getPrismaClient().video.createMany({
    data: [
      { id: videoId1, title: 'Alpha Video', url: 'https://example.com/a', thumbnail: 'https://example.com/a.jpg' },
      { id: videoId2, title: 'Beta Video', url: 'https://example.com/b', thumbnail: 'https://example.com/b.jpg' },
      { id: detachedVideoId, title: 'Lonely Video', url: 'https://example.com/lonely', thumbnail: '' },
    ],
  });

  const course = await getPrismaClient().course.create({
    data: { title: 'Admin Course', isPublished: true, sortOrder: 1 },
  });
  courseId = course.id;

  const draft = await getPrismaClient().course.create({
    data: { title: 'Draft Course', isPublished: false, sortOrder: 2 },
  });
  draftCourseId = draft.id;

  await getPrismaClient().courseVideo.createMany({
    data: [
      { courseId, videoId: videoId1, position: 1 },
      { courseId, videoId: videoId2, position: 2 },
    ],
  });

  setAuth(ADMIN_CLERK_ID);
}, 60_000);

afterAll(async () => {
  await getPrismaClient().userVideoProgress.deleteMany();
  await getPrismaClient().courseVideo.deleteMany();
  await getPrismaClient().video.deleteMany();
  await getPrismaClient().course.deleteMany();
  await getPrismaClient().user.deleteMany();
  await disconnectPrisma();
  await container.stop();
});

// The gating tests flip the Clerk mock; every other test needs the admin
// identity back.
afterEach(() => {
  setAuth(ADMIN_CLERK_ID);
});

describe('admin gating', () => {
  const adminRoutes: Array<[string, string, 'get' | 'post' | 'put' | 'patch' | 'delete']> = [
    ['GET /admin/courses', '/admin/courses', 'get'],
    ['GET /admin/videos', '/admin/videos', 'get'],
    ['GET /me', '/me', 'get'],
  ];

  it('returns 401 on /me when there is no session', async () => {
    setAuth(null);
    const res = await request(app).get('/me');
    expect(res.status).toBe(401);
  });

  it('returns 403 on admin routes for a signed-in non-admin', async () => {
    setAuth(NON_ADMIN_CLERK_ID);

    const courses = await request(app).get('/admin/courses');
    expect(courses.status).toBe(403);
    expect(courses.body).toMatchObject({ success: false, error: 'Forbidden' });

    const videos = await request(app).get('/admin/videos');
    expect(videos.status).toBe(403);

    const create = await request(app)
      .post(`/admin/courses/${courseId}/videos`)
      .send({ videoId: detachedVideoId });
    expect(create.status).toBe(403);

    const reorder = await request(app)
      .put(`/admin/courses/${courseId}/video-order`)
      .send({ videoIds: [videoId2, videoId1] });
    expect(reorder.status).toBe(403);

    const patchDetails = await request(app)
      .patch(`/admin/courses/${courseId}`)
      .send({ title: 'Hijacked' });
    expect(patchDetails.status).toBe(403);
  });

  it('returns 401 on admin routes when unauthenticated', async () => {
    setAuth(null);
    const res = await request(app).get('/admin/courses');
    expect(res.status).toBe(401);
  });

  it.each(adminRoutes)('%s succeeds for an admin', async (_name, url, method) => {
    setAuth(ADMIN_CLERK_ID);
    const res = await request(app)[method](url);
    expect(res.status).toBe(200);
  });
});

describe('GET /me', () => {
  it('returns the caller profile with the superAdmin flag', async () => {
    setAuth(ADMIN_CLERK_ID);
    const res = await request(app).get('/me');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      email: 'admin@test.com',
      superAdmin: true,
    });
  });

  it('returns superAdmin false for a plain user', async () => {
    setAuth(NON_ADMIN_CLERK_ID);
    const res = await request(app).get('/me');
    expect(res.status).toBe(200);
    expect(res.body.data.superAdmin).toBe(false);
  });

  it('404s when the Clerk user has no local row', async () => {
    setAuth('user_without_local_row');
    const res = await request(app).get('/me');
    expect(res.status).toBe(404);
  });
});

describe('GET /admin/courses', () => {
  it('includes unpublished courses with isPublished and videoCount', async () => {
    const res = await request(app).get('/admin/courses');

    expect(res.status).toBe(200);
    const admin = res.body.data.find((c: { id: string }) => c.id === courseId);
    const draft = res.body.data.find((c: { id: string }) => c.id === draftCourseId);
    expect(admin).toMatchObject({ title: 'Admin Course', isPublished: true, videoCount: 2 });
    expect(draft).toMatchObject({ title: 'Draft Course', isPublished: false, videoCount: 0 });
    expect(res.body.pagination.total).toBe(2);
  });
});

describe('PATCH /admin/courses/:id', () => {
  it('updates course details for an admin', async () => {
    const res = await request(app)
      .patch(`/admin/courses/${draftCourseId}`)
      .send({ title: 'Renamed Draft', description: 'New description', isPublished: true });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      title: 'Renamed Draft',
      description: 'New description',
      isPublished: true,
    });
    const row = await getPrismaClient().course.findUnique({ where: { id: draftCourseId } });
    expect(row).toMatchObject({ title: 'Renamed Draft', isPublished: true });
  });

  it('returns 400 for an empty patch body', async () => {
    const res = await request(app).patch(`/admin/courses/${courseId}`).send({});
    expect(res.status).toBe(400);
  });
});

describe('GET /admin/courses/:id/videos', () => {
  it('returns the ordered video list with positions', async () => {
    const res = await request(app).get(`/admin/courses/${courseId}/videos`);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([
      { id: videoId1, title: 'Alpha Video', url: 'https://example.com/a', thumbnail: 'https://example.com/a.jpg', position: 1 },
      { id: videoId2, title: 'Beta Video', url: 'https://example.com/b', thumbnail: 'https://example.com/b.jpg', position: 2 },
    ]);
    expect(res.body.pagination.total).toBe(2);
  });

  it('serves videos of unpublished courses too', async () => {
    await getPrismaClient().courseVideo.create({
      data: { courseId: draftCourseId, videoId: detachedVideoId, position: 1 },
    });
    const res = await request(app).get(`/admin/courses/${draftCourseId}/videos`);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);

    await getPrismaClient().courseVideo.deleteMany({ where: { courseId: draftCourseId } });
  });

  it('404s for an unknown course', async () => {
    const res = await request(app).get(`/admin/courses/${randomUUID()}/videos`);
    expect(res.status).toBe(404);
  });
});

describe('POST /admin/courses/:id/videos', () => {
  it('attaches an existing video at the end of the order', async () => {
    const res = await request(app)
      .post(`/admin/courses/${courseId}/videos`)
      .send({ videoId: detachedVideoId });

    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ id: detachedVideoId, position: 3 });
  });

  it('409s when the video is already on the course', async () => {
    const res = await request(app)
      .post(`/admin/courses/${courseId}/videos`)
      .send({ videoId: detachedVideoId });
    expect(res.status).toBe(409);
  });

  it('creates and attaches a new video in one call', async () => {
    const res = await request(app)
      .post(`/admin/courses/${courseId}/videos`)
      .send({ video: { title: 'Brand New', url: 'https://example.com/new' } });

    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ title: 'Brand New', thumbnail: '', position: 4 });

    // cleanup
    await getPrismaClient().courseVideo.deleteMany({ where: { videoId: res.body.data.id } });
    await getPrismaClient().video.deleteMany({ where: { id: res.body.data.id } });
  });

  it('400s when neither videoId nor video is given, or both', async () => {
    const neither = await request(app)
      .post(`/admin/courses/${courseId}/videos`)
      .send({});
    expect(neither.status).toBe(400);

    const both = await request(app)
      .post(`/admin/courses/${courseId}/videos`)
      .send({ videoId: detachedVideoId, video: { title: 'X', url: 'https://x.example' } });
    expect(both.status).toBe(400);
  });

  it('404s for an unknown videoId', async () => {
    const res = await request(app)
      .post(`/admin/courses/${courseId}/videos`)
      .send({ videoId: randomUUID() });
    expect(res.status).toBe(404);
  });
});

describe('DELETE /admin/courses/:id/videos/:videoId', () => {
  it('detaches the video and compacts positions', async () => {
    // state: videoId1@1, videoId2@2, detachedVideoId@3
    const res = await request(app).delete(
      `/admin/courses/${courseId}/videos/${detachedVideoId}`,
    );
    expect(res.status).toBe(204);

    const list = await request(app).get(`/admin/courses/${courseId}/videos`);
    expect(list.body.data.map((v: { videoId?: string; id: string }) => v.id)).toEqual([videoId1, videoId2]);
    expect(list.body.data.map((v: { position: number }) => v.position)).toEqual([1, 2]);

    // The Video row survives detachment.
    const library = await request(app).get('/admin/videos?search=Lonely');
    expect(library.body.data).toHaveLength(1);
    expect(library.body.data[0].courseCount).toBe(0);
  });

  it('404s when the video is not on the course', async () => {
    const res = await request(app).delete(
      `/admin/courses/${courseId}/videos/${randomUUID()}`,
    );
    expect(res.status).toBe(404);
  });
});

describe('PUT /admin/courses/:id/video-order', () => {
  it('applies a full reordering transactionally', async () => {
    const res = await request(app)
      .put(`/admin/courses/${courseId}/video-order`)
      .send({ videoIds: [videoId2, videoId1] });
    expect(res.status).toBe(200);

    const list = await request(app).get(`/admin/courses/${courseId}/videos`);
    expect(list.body.data.map((v: { id: string }) => v.id)).toEqual([videoId2, videoId1]);
    expect(list.body.data.map((v: { position: number }) => v.position)).toEqual([1, 2]);
  });

  it('400s when the list is not an exact permutation', async () => {
    const missing = await request(app)
      .put(`/admin/courses/${courseId}/video-order`)
      .send({ videoIds: [videoId1] });
    expect(missing.status).toBe(400);

    const foreign = await request(app)
      .put(`/admin/courses/${courseId}/video-order`)
      .send({ videoIds: [videoId2, videoId1, detachedVideoId] });
    expect(foreign.status).toBe(400);
  });
});

describe('PUT /admin/courses/:id/teaser', () => {
  it('sets a course video as the teaser and clears it with null', async () => {
    const set = await request(app)
      .put(`/admin/courses/${courseId}/teaser`)
      .send({ videoId: videoId1 });
    expect(set.status).toBe(200);

    const course = await getPrismaClient().course.findUnique({ where: { id: courseId } });
    expect(course?.teaserVideoId).toBe(videoId1);

    const unset = await request(app)
      .put(`/admin/courses/${courseId}/teaser`)
      .send({ videoId: null });
    expect(unset.status).toBe(200);

    const cleared = await getPrismaClient().course.findUnique({ where: { id: courseId } });
    expect(cleared?.teaserVideoId).toBeNull();
  });

  it('400s when the video is not on the course', async () => {
    const res = await request(app)
      .put(`/admin/courses/${courseId}/teaser`)
      .send({ videoId: detachedVideoId });
    expect(res.status).toBe(400);
  });
});

describe('video library', () => {
  it('GET /admin/videos searches by title (case-insensitive)', async () => {
    const res = await request(app).get('/admin/videos?search=alpha');
    expect(res.status).toBe(200);
    expect(res.body.data.map((v: { id: string }) => v.id)).toEqual([videoId1]);
    expect(res.body.data[0].courses).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: courseId, title: 'Admin Course' })]),
    );
  });

  it('GET /admin/videos?detached=true returns only videos on no course', async () => {
    const res = await request(app).get('/admin/videos?detached=true');
    expect(res.status).toBe(200);
    expect(res.body.data.map((v: { id: string }) => v.id)).toEqual([detachedVideoId]);
    expect(res.body.data[0].courseCount).toBe(0);
  });

  it('POST /admin/videos creates a library video', async () => {
    const res = await request(app)
      .post('/admin/videos')
      .send({ title: 'Standalone', url: 'https://example.com/standalone' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ title: 'Standalone', thumbnail: '' });

    await getPrismaClient().video.delete({ where: { id: res.body.data.id } });
  });

  it('POST /admin/videos 400s on a missing title', async () => {
    const res = await request(app).post('/admin/videos').send({ url: 'https://x.example' });
    expect(res.status).toBe(400);
  });

  it('PATCH /admin/videos/:id updates fields and 404s when unknown', async () => {
    const res = await request(app)
      .patch(`/admin/videos/${videoId1}`)
      .send({ title: 'Alpha Renamed' });
    expect(res.status).toBe(200);
    expect(res.body.data.title).toBe('Alpha Renamed');

    const missing = await request(app)
      .patch(`/admin/videos/${randomUUID()}`)
      .send({ title: 'Nope' });
    expect(missing.status).toBe(404);

    // restore for later tests
    await request(app).patch(`/admin/videos/${videoId1}`).send({ title: 'Alpha Video' });
  });

  it('PATCH /admin/videos/:id 400s on an empty patch', async () => {
    const res = await request(app).patch(`/admin/videos/${videoId1}`).send({});
    expect(res.status).toBe(400);
  });
});