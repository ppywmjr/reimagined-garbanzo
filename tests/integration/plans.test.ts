import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { request } from '../helpers/api';
import { execSync } from 'child_process';
import app from '../../src/app';
import { getPrismaClient, disconnectPrisma } from '../../src/lib/prisma';

let container: StartedPostgreSqlContainer;

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16').start();
  process.env.DATABASE_URL = container.getConnectionUri();
  execSync('npx prisma migrate deploy', {
    env: { ...process.env, DATABASE_URL: container.getConnectionUri(), DIRECT_URL: container.getConnectionUri() },
  });
}, 60_000);

afterAll(async () => {
  await getPrismaClient().plan.deleteMany();
  await disconnectPrisma();
  await container.stop();
});

const validPlan = {
  name: 'Monthly',
  stripeProductId: 'prod_test_001',
  stripePriceId: 'price_test_001',
  billingInterval: 'monthly',
  pricePence: 999,
  isActive: true,
};

describe('POST /plans', () => {
  it('returns 201 and creates a plan', async () => {
    const res = await request(app).post('/plans').send(validPlan);

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toMatchObject({
      id: expect.any(String),
      name: 'Monthly',
      billingInterval: 'monthly',
      pricePence: 999,
      isActive: true,
    });
  });

  it('returns 400 for an invalid billingInterval', async () => {
    const res = await request(app).post('/plans').send({ ...validPlan, billingInterval: 'week' });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });
});

describe('GET /plans', () => {
  it('returns 200 with a list of plans and pagination metadata', async () => {
    const res = await request(app).get('/plans');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(Array.isArray(res.body.data)).toBe(true);
    expect(res.body.data.length).toBeGreaterThan(0);
    expect(res.body.pagination).toMatchObject({
      total: expect.any(Number),
      limit: expect.any(Number),
      offset: 0,
      hasMore: expect.any(Boolean),
    });
  });

  it('respects limit and offset query parameters', async () => {
    const res = await request(app).get('/plans?limit=1&offset=0');

    expect(res.status).toBe(200);
    expect(res.body.data.length).toBe(1);
    expect(res.body.pagination.limit).toBe(1);
  });
});

describe('GET /plans/:id', () => {
  let existingPlanId: string;

  beforeAll(async () => {
    const plan = await getPrismaClient().plan.findFirst();
    if (!plan) throw new Error('No plan seed data found');
    existingPlanId = plan.id;
  });

  it('returns 200 with the correct plan for a valid existing ID', async () => {
    const res = await request(app).get(`/plans/${existingPlanId}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.id).toBe(existingPlanId);
  });

  it('returns 404 for a valid UUID that does not exist', async () => {
    const res = await request(app).get('/plans/00000000-0000-0000-0000-000000000000');

    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toBe('Plan not found');
  });

  it('returns 400 for an invalid UUID format', async () => {
    const res = await request(app).get('/plans/not-a-valid-uuid');

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toBe('Invalid plan ID format');
  });
});

describe('POST /plans/:planId/subscribe', () => {
  let planId: string;

  beforeAll(async () => {
    const plan = await getPrismaClient().plan.create({
      data: { name: 'Subscribable Plan', isActive: true },
    });
    planId = plan.id;
  });

  afterAll(async () => {
    await getPrismaClient().plan.deleteMany({ where: { name: 'Subscribable Plan' } });
  });

  it('returns 422 for an active plan without a Stripe price (not purchasable online)', async () => {
    // The plan above has no stripePriceId, so checkout cannot create a
    // Stripe session for it. The 200 path (real Checkout Session creation)
    // is covered by the mocked unit tests in tests/unit/checkoutService.test.ts.
    const res = await request(app).post(`/plans/${planId}/subscribe`);

    expect(res.status).toBe(422);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toContain('not available for purchase');
  });

  it('returns 404 for an unknown plan', async () => {
    const res = await request(app).post('/plans/00000000-0000-0000-0000-000000000000/subscribe');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ success: false, error: 'Plan not found' });
  });

  it('returns 400 for an invalid plan UUID', async () => {
    const res = await request(app).post('/plans/not-a-valid-uuid/subscribe');

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });
});
