import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { applyGlobalPipes, Database, migrate } from '@paylane/platform';
import request from 'supertest';
import { LedgerClient } from '../src/ledger/ledger.client';
import type { CapturedEvent } from '../src/events/captured-event';
import type { SettlementService } from '../src/settlement/settlement.service';

/**
 * Integration tests against a real Postgres.
 *
 * The dedupe that turns at-least-once delivery into effectively-once processing is a unique index
 * plus a transaction — a claim only a real database can substantiate. The ledger is stubbed, so these
 * tests are about *this* service's bookkeeping; the cross-service path is covered by the E2E suite.
 */
describe('settlement-worker (integration)', () => {
  jest.setTimeout(180_000);

  let container: StartedPostgreSqlContainer;
  let app: INestApplication;
  let db: Database;
  let service: SettlementService;

  const ledger = {
    postCapture: jest.fn<Promise<void>, [string, number, number]>(),
    postPayout: jest.fn<Promise<void>, [number, number]>(),
  };

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18.7-alpine')
      .withDatabase('ledger')
      .withUsername('paylane')
      .withPassword('paylane')
      .start();

    process.env['SETTLEMENT_DB_URL'] = container.getConnectionUri();
    process.env['SETTLEMENT_DB_SCHEMA'] = 'settlement';
    // No SQS consumer in these tests; the service methods are driven directly.
    process.env['SQS_ENABLED'] = 'false';

    await migrate({
      connectionString: container.getConnectionUri(),
      directory: join(__dirname, '..', 'migrations'),
      schema: 'settlement',
    });

    const { AppModule } = require('../src/app.module') as typeof import('../src/app.module');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(LedgerClient)
      .useValue(ledger)
      .compile();

    app = moduleRef.createNestApplication();
    applyGlobalPipes(app);
    await app.init();

    db = app.get(Database);
    const { SettlementService: ServiceClass } =
      require('../src/settlement/settlement.service') as typeof import('../src/settlement/settlement.service');
    service = app.get(ServiceClass);
  });

  afterAll(async () => {
    await app?.close();
    await container?.stop();
  });

  beforeEach(async () => {
    ledger.postCapture.mockReset().mockResolvedValue(undefined);
    ledger.postPayout.mockReset().mockResolvedValue(undefined);
    await db.execute(
      'TRUNCATE settlement_item, settlement_batch, processed_message RESTART IDENTITY CASCADE',
    );
  });

  const capture = (merchantId: string, amountMinor: number): CapturedEvent => ({
    paymentId: randomUUID(),
    merchantId,
    amountMinor,
    currency: 'AUD',
    capturedAt: new Date().toISOString(),
  });

  const itemCount = async (paymentId: string): Promise<number> => {
    const row = await db.one<{ count: number }>(
      'SELECT count(*)::BIGINT AS count FROM settlement_item WHERE payment_id = $1',
      [paymentId],
    );
    return row.count;
  };

  describe('effectively-once processing', () => {
    it('handles a redelivered capture exactly once', async () => {
      const event = capture(randomUUID(), 10_000);

      await service.handleCapture(event);
      await service.handleCapture(event); // SQS redelivery

      expect(await itemCount(event.paymentId)).toBe(1);
      expect(ledger.postCapture).toHaveBeenCalledTimes(1);
      expect(ledger.postCapture).toHaveBeenCalledWith(event.paymentId, 10_000, 320);
    });

    it('handles concurrent redeliveries exactly once', async () => {
      const event = capture(randomUUID(), 10_000);

      // Two consumers racing on the same message — what actually happens when a visibility timeout
      // expires while the first attempt is still in flight.
      const results = await Promise.allSettled(
        Array.from({ length: 4 }, () => service.handleCapture(event)),
      );

      expect(results.some((result) => result.status === 'fulfilled')).toBe(true);
      expect(await itemCount(event.paymentId)).toBe(1);
      expect(ledger.postCapture).toHaveBeenCalledTimes(1);
    });

    /**
     * The dedupe marker must roll back with the effects it guards. If it survived a failed attempt,
     * the redelivery would be swallowed and the capture lost — money taken and never settled.
     */
    it('rolls the dedupe marker back when the ledger rejects the post', async () => {
      const event = capture(randomUUID(), 10_000);
      ledger.postCapture.mockRejectedValueOnce(new Error('ledger unavailable'));

      await expect(service.handleCapture(event)).rejects.toThrow('ledger unavailable');

      const marker = await db.one<{ count: number }>(
        'SELECT count(*)::BIGINT AS count FROM processed_message WHERE message_key = $1',
        [event.paymentId],
      );
      expect(marker.count).toBe(0);
      expect(await itemCount(event.paymentId)).toBe(0);

      // The redelivery now succeeds, which is the whole point.
      await service.handleCapture(event);
      expect(await itemCount(event.paymentId)).toBe(1);
    });
  });

  describe('batching and reconciliation', () => {
    it('batches a merchant, reconciles, and pays out', async () => {
      const merchant = randomUUID();
      await service.handleCapture(capture(merchant, 10_000)); // fee 320
      await service.handleCapture(capture(merchant, 5_000)); // fee 175

      const batches = await service.runSettlement();

      expect(batches).toHaveLength(1);
      expect(batches[0]).toMatchObject({
        grossMinor: 15_000,
        feeMinor: 495,
        payoutMinor: 14_505,
        status: 'SETTLED',
      });
      expect(ledger.postPayout).toHaveBeenCalledWith(batches[0]!.id, 14_505);
    });

    it('assigns the batched items to the batch, so a second run creates nothing', async () => {
      const merchant = randomUUID();
      await service.handleCapture(capture(merchant, 10_000));
      await service.runSettlement();

      expect(await service.runSettlement()).toEqual([]);
      const unbatched = await service.pendingItemCount();
      expect(unbatched).toBe(0);
    });

    it('keeps merchants in separate batches', async () => {
      const first = randomUUID();
      const second = randomUUID();
      await service.handleCapture(capture(first, 10_000));
      await service.handleCapture(capture(second, 20_000));

      const batches = await service.runSettlement();

      expect(batches).toHaveLength(2);
      expect(new Set(batches.map((batch) => batch.merchantId))).toEqual(new Set([first, second]));
    });

    it('settles a batch the fees consume entirely, without moving cash', async () => {
      const merchant = randomUUID();
      // 31c: fee = round(0.899) + 30 = 31, so net is exactly zero.
      await service.handleCapture(capture(merchant, 31));

      const batches = await service.runSettlement();

      expect(batches[0]).toMatchObject({
        grossMinor: 31,
        feeMinor: 31,
        payoutMinor: 0,
        status: 'SETTLED',
      });
      expect(ledger.postCapture).toHaveBeenCalledWith(expect.any(String), 31, 31);
      expect(ledger.postPayout).not.toHaveBeenCalled();
    });

    /** The reconciliation that stops money it cannot explain. */
    it('parks a batch as SUSPENDED when a recorded fee disagrees with the policy', async () => {
      const merchant = randomUUID();
      const { SettlementRepository } =
        require('../src/settlement/settlement.repository') as typeof import('../src/settlement/settlement.repository');
      // Insert an item whose fee does not match the fee policy — the rounding-bug shape.
      await app.get(SettlementRepository).insertItem(randomUUID(), merchant, 10_000, 999);

      const batches = await service.runSettlement();

      expect(batches).toHaveLength(1);
      expect(batches[0]?.status).toBe('SUSPENDED');
      expect(ledger.postPayout).not.toHaveBeenCalled();
    });

    it('records a suspended batch so it can be found and reviewed', async () => {
      const merchant = randomUUID();
      const { SettlementRepository } =
        require('../src/settlement/settlement.repository') as typeof import('../src/settlement/settlement.repository');
      await app.get(SettlementRepository).insertItem(randomUUID(), merchant, 10_000, 1);
      const [batch] = await service.runSettlement();

      const found = await service.findBatch(batch!.id);
      expect(found?.status).toBe('SUSPENDED');
    });
  });

  describe('HTTP contract', () => {
    const http = () => request(app.getHttpServer());

    it('runs settlement on demand and lists the batches', async () => {
      const merchant = randomUUID();
      await service.handleCapture(capture(merchant, 12_000));

      const run = await http().post('/settlements/run').expect(201);
      expect(run.body).toHaveLength(1);

      const list = await http().get('/settlements').expect(200);
      expect(list.body[0]).toMatchObject({ status: 'SETTLED', grossMinor: 12_000 });
    });

    it('reports the settlement backlog', async () => {
      const merchant = randomUUID();
      await service.handleCapture(capture(merchant, 12_000));

      await http()
        .get('/settlements/pending')
        .expect(200)
        .expect(({ body }) => {
          expect(body).toEqual({ pendingItems: 1 });
        });
    });

    it('404s an unknown batch', async () => {
      await http().get('/settlements/9999').expect(404);
    });

    it('400s a non-numeric batch id', async () => {
      await http().get('/settlements/not-a-number').expect(400);
    });
  });
});
