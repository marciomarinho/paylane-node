import 'reflect-metadata';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { applyGlobalPipes, Database, migrate } from '@paylane/platform';
import request from 'supertest';
import { SnsPublisher } from '../src/messaging/sns.publisher';

/**
 * Integration tests against a real Postgres.
 *
 * Idempotency is the guarantee under test, and it is *only* real because the key row and the effect
 * share a transaction — a property that cannot be verified against a mocked repository. SNS is stubbed
 * (there is nothing to learn from LocalStack here); the outbox table is asserted directly, which is
 * the actual contract between this service and the worker.
 */
describe('payment-api (integration)', () => {
  jest.setTimeout(180_000);

  let container: StartedPostgreSqlContainer;
  let app: INestApplication;
  let db: Database;
  const publish = jest.fn<Promise<string | undefined>, [string, string, string]>();

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18.7-alpine')
      .withDatabase('payment')
      .withUsername('paylane')
      .withPassword('paylane')
      .start();

    process.env['PAYMENT_DB_URL'] = container.getConnectionUri();
    // Keep the outbox poller idle so it never races the assertions on the outbox table.
    process.env['OUTBOX_ENABLED'] = 'false';

    await migrate({
      connectionString: container.getConnectionUri(),
      directory: join(__dirname, '..', 'migrations'),
    });

    const { AppModule } = require('../src/app.module') as typeof import('../src/app.module');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SnsPublisher)
      .useValue({ publish, onApplicationShutdown: (): void => undefined })
      .compile();

    app = moduleRef.createNestApplication();
    applyGlobalPipes(app);
    await app.init();
    db = app.get(Database);
  });

  afterAll(async () => {
    await app?.close();
    await container?.stop();
  });

  beforeEach(async () => {
    publish.mockReset();
    publish.mockResolvedValue('message-id');
    await db.execute('TRUNCATE outbox, idempotency_key RESTART IDENTITY');
    await db.execute('DELETE FROM payment');
    await db.execute('DELETE FROM merchant');
  });

  const http = () => request(app.getHttpServer());

  const newMerchant = async (): Promise<string> => {
    const response = await http()
      .post('/merchants')
      .set('Idempotency-Key', `m-${String(Date.now())}-${String(Math.trunc(performance.now()))}`)
      .send({ name: 'Acme', settlementAccount: 'BSB-123-456' })
      .expect(201);
    return response.body.id as string;
  };

  const createPayment = async (
    merchantId: string,
    key: string,
    amountMinor = 10_000,
  ): Promise<{ id: string; status: string }> => {
    const response = await http()
      .post('/payments')
      .set('Idempotency-Key', key)
      .send({ merchantId, amountMinor, currency: 'AUD' })
      .expect(201);
    return response.body as { id: string; status: string };
  };

  const outboxCount = async (paymentId: string): Promise<number> => {
    const row = await db.one<{ count: number }>(
      `SELECT count(*)::BIGINT AS count FROM outbox
       WHERE type = 'payment.captured' AND aggregate_id = $1`,
      [paymentId],
    );
    return row.count;
  };

  it('creates, authorizes, captures, and emits exactly one outbox event', async () => {
    const merchant = await newMerchant();
    const created = await createPayment(merchant, 'pay-happy');
    expect(created.status).toBe('AUTHORIZED');

    await http()
      .post(`/payments/${created.id}/capture`)
      .set('Idempotency-Key', 'cap-happy')
      .expect(200)
      .expect(({ body }) => {
        expect(body.status).toBe('CAPTURED');
      });

    await http()
      .get(`/payments/${created.id}`)
      .expect(200)
      .expect(({ body }) => {
        expect(body.status).toBe('CAPTURED');
      });

    expect(await outboxCount(created.id)).toBe(1);
  });

  it('writes the payment state change and the outbox row in one transaction', async () => {
    const merchant = await newMerchant();
    const created = await createPayment(merchant, 'pay-atomic');
    await http()
      .post(`/payments/${created.id}/capture`)
      .set('Idempotency-Key', 'cap-atomic')
      .expect(200);

    // Both sides of the dual write that isn't: neither can exist without the other.
    const row = await db.one<{ status: string; events: number }>(
      `SELECT p.status,
              (SELECT count(*)::BIGINT FROM outbox o WHERE o.aggregate_id = p.id::text) AS events
       FROM payment p WHERE p.id = $1`,
      [created.id],
    );
    expect(row.status).toBe('CAPTURED');
    expect(row.events).toBe(1);
  });

  it('replays an idempotent request without creating a second payment', async () => {
    const merchant = await newMerchant();
    const first = await createPayment(merchant, 'pay-idem');
    const second = await createPayment(merchant, 'pay-idem');

    expect(second.id).toBe(first.id);
    const row = await db.one<{ count: number }>(
      'SELECT count(*)::BIGINT AS count FROM payment WHERE id = $1',
      [first.id],
    );
    expect(row.count).toBe(1);
  });

  it('returns the stored response verbatim on replay, not a recomputed one', async () => {
    const merchant = await newMerchant();
    const first = await http()
      .post('/payments')
      .set('Idempotency-Key', 'pay-verbatim')
      .send({ merchantId: merchant, amountMinor: 4_242, currency: 'AUD' })
      .expect(201);

    const replay = await http()
      .post('/payments')
      .set('Idempotency-Key', 'pay-verbatim')
      .send({ merchantId: merchant, amountMinor: 4_242, currency: 'AUD' })
      .expect(201);

    // Including the timestamps: nothing re-ran, so nothing moved on.
    expect(replay.body).toEqual(first.body);
  });

  /** A client that thinks it is retrying but is not deserves to hear about it. */
  it('rejects a key reused with a different body as 409', async () => {
    const merchant = await newMerchant();
    await createPayment(merchant, 'pay-reuse');

    const response = await http()
      .post('/payments')
      .set('Idempotency-Key', 'pay-reuse')
      .send({ merchantId: merchant, amountMinor: 99_999, currency: 'AUD' })
      .expect(409);

    expect(response.headers['content-type']).toContain('application/problem+json');
    expect(response.body.detail).toContain('already used with a different request');
  });

  it('requires an Idempotency-Key on every write', async () => {
    const merchant = await newMerchant();
    await http()
      .post('/payments')
      .send({ merchantId: merchant, amountMinor: 10_000, currency: 'AUD' })
      .expect(400);
    await http().post('/payments/00000000-0000-4000-8000-000000000000/capture').expect(400);
  });

  /** The state machine, not the key, is what stops a second capture. */
  it('refuses a second capture made with a different key', async () => {
    const merchant = await newMerchant();
    const payment = await createPayment(merchant, 'pay-dc');

    await http()
      .post(`/payments/${payment.id}/capture`)
      .set('Idempotency-Key', 'cap-1')
      .expect(200);
    const conflict = await http()
      .post(`/payments/${payment.id}/capture`)
      .set('Idempotency-Key', 'cap-2')
      .expect(409);

    expect(conflict.body.detail).toContain('illegal payment transition');
    expect(await outboxCount(payment.id)).toBe(1);
  });

  it('emits one event even when the same capture is retried concurrently', async () => {
    const merchant = await newMerchant();
    const payment = await createPayment(merchant, 'pay-conc');

    // Same key, in parallel: the classic double-submit. One 200, and one event, whatever the losers do.
    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        http().post(`/payments/${payment.id}/capture`).set('Idempotency-Key', 'cap-conc'),
      ),
    );

    expect(responses.filter((response) => response.status === 200).length).toBeGreaterThanOrEqual(
      1,
    );
    expect(responses.every((response) => response.status === 200 || response.status === 409)).toBe(
      true,
    );
    expect(await outboxCount(payment.id)).toBe(1);
  });

  it('rejects an unknown merchant as 404', async () => {
    await http()
      .post('/payments')
      .set('Idempotency-Key', 'pay-nomerchant')
      .send({ merchantId: '00000000-0000-4000-8000-000000000000', amountMinor: 100 })
      .expect(404);
  });

  it('rejects a non-positive amount before it reaches the database', async () => {
    const merchant = await newMerchant();
    await http()
      .post('/payments')
      .set('Idempotency-Key', 'pay-zero')
      .send({ merchantId: merchant, amountMinor: 0 })
      .expect(400);
    await http()
      .post('/payments')
      .set('Idempotency-Key', 'pay-neg')
      .send({ merchantId: merchant, amountMinor: -100 })
      .expect(400);
  });

  it('normalises a lowercase currency', async () => {
    const merchant = await newMerchant();
    const response = await http()
      .post('/payments')
      .set('Idempotency-Key', 'pay-currency')
      .send({ merchantId: merchant, amountMinor: 100, currency: 'aud' })
      .expect(201);
    expect(response.body.currency).toBe('AUD');
  });

  describe('outbox publisher', () => {
    it('publishes pending rows to SNS and stamps them published', async () => {
      const merchant = await newMerchant();
      const payment = await createPayment(merchant, 'pay-publish');
      await http()
        .post(`/payments/${payment.id}/capture`)
        .set('Idempotency-Key', 'cap-publish')
        .expect(200);

      const { OutboxPublisher } =
        require('../src/outbox/outbox.publisher') as typeof import('../src/outbox/outbox.publisher');
      const published = await app.get(OutboxPublisher).publishPending();

      expect(published).toBe(1);
      expect(publish).toHaveBeenCalledWith('payment.captured', payment.id, expect.any(String));
      const pending = await db.one<{ count: number }>(
        'SELECT count(*)::BIGINT AS count FROM outbox WHERE published_at IS NULL',
      );
      expect(pending.count).toBe(0);
    });

    /**
     * Publish-then-mark makes delivery at-least-once. A failure must leave the row *unpublished* so
     * the next tick retries — losing the event would mean a merchant never gets paid.
     */
    it('leaves a row unpublished when SNS fails, so the next tick retries it', async () => {
      const merchant = await newMerchant();
      const payment = await createPayment(merchant, 'pay-snsfail');
      await http()
        .post(`/payments/${payment.id}/capture`)
        .set('Idempotency-Key', 'cap-snsfail')
        .expect(200);

      publish.mockRejectedValueOnce(new Error('SNS unavailable'));
      const { OutboxPublisher } =
        require('../src/outbox/outbox.publisher') as typeof import('../src/outbox/outbox.publisher');
      const publisher = app.get(OutboxPublisher);

      expect(await publisher.publishPending()).toBe(0);
      const stillPending = await db.one<{ count: number }>(
        'SELECT count(*)::BIGINT AS count FROM outbox WHERE published_at IS NULL',
      );
      expect(stillPending.count).toBe(1);

      // Next tick succeeds.
      expect(await publisher.publishPending()).toBe(1);
    });
  });

  describe('streaming', () => {
    it('streams payments as newline-delimited JSON', async () => {
      const merchant = await newMerchant();
      await createPayment(merchant, 'pay-stream-1', 1_000);
      await createPayment(merchant, 'pay-stream-2', 2_000);

      const response = await http().get('/payments/stream').expect(200);
      expect(response.headers['content-type']).toContain('application/x-ndjson');

      const lines = response.text.trim().split('\n');
      expect(lines).toHaveLength(2);
      expect(JSON.parse(lines[0]!)).toMatchObject({ amountMinor: 1_000, currency: 'AUD' });
    });

    it('generates the firehose lazily, without materialising the whole set', async () => {
      const response = await http().get('/payments/firehose?count=5000').expect(200);
      expect(response.text.trim().split('\n')).toHaveLength(5000);
    });

    it('is not shadowed by the /payments/:id route', async () => {
      // Registration order matters on Express; this pins the behaviour rather than trusting it.
      await http().get('/payments/stream').expect(200);
      await http().get('/payments/not-a-uuid').expect(400);
    });
  });

  describe('operational endpoints', () => {
    it('reports readiness with the database check', async () => {
      const response = await http().get('/health/ready').expect(200);
      expect(response.body).toMatchObject({ status: 'UP', checks: { database: 'UP' } });
    });

    it('exposes domain-event counters for Prometheus', async () => {
      const merchant = await newMerchant();
      await createPayment(merchant, 'pay-metrics');

      const response = await http().get('/metrics').expect(200);
      expect(response.text).toContain('paylane_domain_events_total');
      expect(response.text).toContain('payment.authorized');
    });
  });
});
