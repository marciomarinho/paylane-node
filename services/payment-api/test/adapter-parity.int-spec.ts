import 'reflect-metadata';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { applyGlobalPipes, Database, migrate } from '@paylane/platform';
import request from 'supertest';
import { createFastifyAdapter, FASTIFY_APP_OPTIONS } from '../src/http-adapter';
import { SnsPublisher } from '../src/messaging/sns.publisher';

/**
 * ADR 003 claims this is one application on two HTTP adapters. This suite is what makes that claim
 * checkable rather than aspirational: the *same requests* run against both, and the responses must
 * agree.
 *
 * It exists because they did not agree. Fastify rejected `Content-Type: application/json` with an
 * empty body — which is exactly how a bodyless `POST .../capture` is sent by k6 and by plenty of real
 * clients — while Express accepted it. Every other test in this repo runs on the default adapter and
 * was blind to it; the benchmark found it, and this test keeps it found.
 */
describe('HTTP adapter parity', () => {
  jest.setTimeout(240_000);

  let container: StartedPostgreSqlContainer;
  const apps: { name: string; app: INestApplication }[] = [];

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18.7-alpine')
      .withDatabase('payment')
      .withUsername('paylane')
      .withPassword('paylane')
      .start();

    process.env['PAYMENT_DB_URL'] = container.getConnectionUri();
    process.env['OUTBOX_ENABLED'] = 'false';

    await migrate({
      connectionString: container.getConnectionUri(),
      directory: join(__dirname, '..', 'migrations'),
    });

    const { AppModule } = require('../src/app.module') as typeof import('../src/app.module');

    // A separate module instance per adapter: each builds its own Nest app, and they share only the
    // database — which is the point, since it is the same application either way.
    const compile = () =>
      Test.createTestingModule({ imports: [AppModule] })
        .overrideProvider(SnsPublisher)
        .useValue({ publish: async () => 'message-id', onApplicationShutdown: () => undefined })
        .compile();

    const expressApp = (await compile()).createNestApplication();
    applyGlobalPipes(expressApp);
    await expressApp.init();
    apps.push({ name: 'express', app: expressApp });

    const fastifyApp = (await compile()).createNestApplication<NestFastifyApplication>(
      createFastifyAdapter(),
      FASTIFY_APP_OPTIONS,
    );
    applyGlobalPipes(fastifyApp);
    await fastifyApp.init();
    // Fastify wires its router lazily; supertest needs the instance ready before it binds.
    await fastifyApp.getHttpAdapter().getInstance().ready();
    apps.push({ name: 'fastify', app: fastifyApp });
  });

  afterAll(async () => {
    for (const { app } of apps) {
      await app.close();
    }
    await container?.stop();
  });

  const key = (label: string): string =>
    `parity-${label}-${String(Date.now())}-${Math.random().toString(36).slice(2, 8)}`;

  /** Run one scenario against both adapters and return each status. */
  const onBoth = async <T = number>(
    scenario: (http: ReturnType<typeof request>, adapter: string) => Promise<T>,
  ): Promise<Record<string, T>> => {
    const statuses: Record<string, T> = {};
    for (const { name, app } of apps) {
      statuses[name] = await scenario(request(app.getHttpServer()), name);
    }
    return statuses;
  };

  const newPayment = async (http: ReturnType<typeof request>, adapter: string): Promise<string> => {
    const merchant = await http
      .post('/merchants')
      .set('Idempotency-Key', key(`m-${adapter}`))
      .send({ name: 'Parity', settlementAccount: 'BSB-1' })
      .expect(201);
    const payment = await http
      .post('/payments')
      .set('Idempotency-Key', key(`p-${adapter}`))
      .send({ merchantId: (merchant.body as { id: string }).id, amountMinor: 1_200 })
      .expect(201);
    return (payment.body as { id: string }).id;
  };

  it('both adapters run the same application', () => {
    expect(apps.map(({ name }) => name)).toEqual(['express', 'fastify']);
  });

  /** The divergence that started this file. */
  it('accepts a bodyless capture sent with Content-Type: application/json', async () => {
    const statuses = await onBoth(async (http, adapter) => {
      const paymentId = await newPayment(http, adapter);
      const response = await http
        .post(`/payments/${paymentId}/capture`)
        .set('Idempotency-Key', key(`c-${adapter}`))
        .set('Content-Type', 'application/json')
        .send(''); // JSON content type, empty body
      return response.status;
    });

    expect(statuses).toEqual({ express: 200, fastify: 200 });
  });

  it('accepts a bodyless capture with no Content-Type at all', async () => {
    const statuses = await onBoth(async (http, adapter) => {
      const paymentId = await newPayment(http, adapter);
      const response = await http
        .post(`/payments/${paymentId}/capture`)
        .set('Idempotency-Key', key(`cn-${adapter}`));
      return response.status;
    });

    expect(statuses).toEqual({ express: 200, fastify: 200 });
  });

  /** Tolerating an empty body must not mean tolerating garbage. */
  it('rejects malformed JSON with 400 on both', async () => {
    const statuses = await onBoth(async (http) => {
      const response = await http
        .post('/merchants')
        .set('Idempotency-Key', key('bad'))
        .set('Content-Type', 'application/json')
        .send('{not json');
      return {
        status: response.status,
        contentType: String(response.headers['content-type']).split(';')[0],
        title: (response.body as { title?: unknown }).title,
      };
    });

    // Same status *and* the same problem+json contract: a parse failure is raised by each
    // adapter's own HTTP layer, so it is exactly where the two could quietly drift apart.
    const expected = { status: 400, contentType: 'application/problem+json', title: 'Bad Request' };
    expect(statuses).toEqual({ express: expected, fastify: expected });
  });

  it('returns the same problem+json contract on both', async () => {
    for (const { name, app } of apps) {
      const response = await request(app.getHttpServer())
        .post('/payments')
        .set('Idempotency-Key', key(`v-${name}`))
        .send({ merchantId: 'not-a-uuid', amountMinor: -5 })
        .expect(400);

      expect(response.headers['content-type']).toContain('application/problem+json');
      expect(response.body).toMatchObject({ status: 400, title: 'Bad Request' });
      expect(response.body.errors).toEqual(
        expect.arrayContaining([expect.stringContaining('merchantId')]),
      );
    }
  });

  it('rejects a missing Idempotency-Key with 400 on both', async () => {
    const statuses = await onBoth(async (http, adapter) => {
      const merchant = await http
        .post('/merchants')
        .set('Idempotency-Key', key(`nk-${adapter}`))
        .send({ name: 'Parity', settlementAccount: 'BSB-1' })
        .expect(201);
      const response = await http
        .post('/payments')
        .send({ merchantId: (merchant.body as { id: string }).id, amountMinor: 100 });
      return response.status;
    });

    expect(statuses).toEqual({ express: 400, fastify: 400 });
  });

  it('streams NDJSON on both, resolving the raw response either way', async () => {
    for (const { name, app } of apps) {
      const response = await request(app.getHttpServer())
        .get('/payments/firehose?count=25')
        .expect(200);
      expect(response.headers['content-type']).toContain('application/x-ndjson');
      expect(response.text.trim().split('\n')).toHaveLength(25);
      expect(name).toBeTruthy();
    }
  });

  it('serves health and metrics on both', async () => {
    for (const { app } of apps) {
      await request(app.getHttpServer()).get('/health/ready').expect(200);
      await request(app.getHttpServer()).get('/metrics').expect(200);
    }
  });

  it('shares one database, so a payment created on one is readable on the other', async () => {
    const [express, fastify] = apps;
    if (!express || !fastify) {
      throw new Error('both adapters must be built');
    }
    const paymentId = await newPayment(request(express.app.getHttpServer()), 'cross');

    await request(fastify.app.getHttpServer())
      .get(`/payments/${paymentId}`)
      .expect(200)
      .expect(({ body }) => {
        expect(body.id).toBe(paymentId);
      });
  });

  it('uses one pool per app and both stay healthy', async () => {
    for (const { app } of apps) {
      await app.get(Database).ping();
    }
  });
});
