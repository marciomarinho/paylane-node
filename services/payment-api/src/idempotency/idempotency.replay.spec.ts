import { Test } from '@nestjs/testing';
import {
  Database,
  EventBus,
  MetricsService,
  OBSERVABILITY_OPTIONS,
  usePassthroughTransactions,
} from '@paylane/platform';
import {
  IdempotencyConflictError,
  IdempotencyInProgressError,
  MissingIdempotencyKeyError,
} from './idempotency.errors';
import { IdempotencyService } from './idempotency.service';

/**
 * The three outcomes of an idempotent write, with the database stubbed so each branch can be driven
 * deliberately. The *atomicity* of the key and the effect needs a real transaction and is proven in
 * `test/payment-api.int-spec.ts`; what is tested here is the decision logic on top of it.
 */
describe('IdempotencyService', () => {
  const KEY = 'pay-12000';
  const FINGERPRINT = IdempotencyService.fingerprint('POST /payments', 'm1', 12_000, 'AUD');

  let service: IdempotencyService;
  let db: { execute: jest.Mock; one: jest.Mock };
  let restoreTransactions: () => void;

  beforeEach(async () => {
    restoreTransactions = usePassthroughTransactions();
    db = { execute: jest.fn(), one: jest.fn() };

    const moduleRef = await Test.createTestingModule({
      providers: [
        IdempotencyService,
        EventBus,
        MetricsService,
        { provide: OBSERVABILITY_OPTIONS, useValue: { serviceName: 'payment-api-test' } },
        { provide: Database, useValue: db },
      ],
    }).compile();

    service = moduleRef.get(IdempotencyService);
  });

  afterEach(() => {
    restoreTransactions();
  });

  /** The key was free: claim it, run the work, record the response. */
  describe('a fresh key', () => {
    beforeEach(() => {
      db.execute.mockResolvedValue(1); // the claim inserted a row
    });

    it('runs the work and stores its response', async () => {
      const work = jest.fn().mockResolvedValue({ id: 'p1', status: 'AUTHORIZED' });

      const result = await service.runIdempotent(KEY, FINGERPRINT, 201, work);

      expect(result).toEqual({ id: 'p1', status: 'AUTHORIZED' });
      expect(work).toHaveBeenCalledTimes(1);

      // The stored body is the serialized response, alongside its status.
      const update = db.execute.mock.calls.at(-1) as [string, [number, string, string]];
      expect(update[0]).toContain('UPDATE idempotency_key');
      expect(update[1][0]).toBe(201);
      expect(JSON.parse(update[1][1])).toEqual({ id: 'p1', status: 'AUTHORIZED' });
      expect(update[1][2]).toBe(KEY);
    });

    it('claims the key with ON CONFLICT DO NOTHING, so a duplicate cannot double-run', async () => {
      await service.runIdempotent(KEY, FINGERPRINT, 201, async () => ({ id: 'p1' }));
      const claim = db.execute.mock.calls[0] as [string, unknown[]];
      expect(claim[0]).toContain('ON CONFLICT (key) DO NOTHING');
      expect(claim[1]).toEqual([KEY, FINGERPRINT]);
    });

    /** If the work throws, the transaction rolls back — including the claim. */
    it('propagates a failure from the work and stores nothing', async () => {
      const work = jest.fn().mockRejectedValue(new Error('merchant not found'));

      await expect(service.runIdempotent(KEY, FINGERPRINT, 201, work)).rejects.toThrow(
        'merchant not found',
      );
      expect(db.execute).toHaveBeenCalledTimes(1); // the claim only; no response recorded
    });
  });

  /** The key was taken: replay, without re-running anything. */
  describe('a replayed key', () => {
    beforeEach(() => {
      db.execute.mockResolvedValue(0); // the claim inserted nothing
    });

    it('returns the stored response and does not run the work again', async () => {
      db.one.mockResolvedValue({
        fingerprint: FINGERPRINT,
        response_status: 201,
        response_body: JSON.stringify({ id: 'p1', status: 'AUTHORIZED' }),
      });
      const work = jest.fn();

      const result = await service.runIdempotent(KEY, FINGERPRINT, 201, work);

      expect(result).toEqual({ id: 'p1', status: 'AUTHORIZED' });
      expect(work).not.toHaveBeenCalled();
    });

    it('rejects the same key with a different body as 409', async () => {
      db.one.mockResolvedValue({
        fingerprint: 'a-different-fingerprint',
        response_status: 201,
        response_body: '{"id":"p1"}',
      });
      const work = jest.fn();

      const error = await service
        .runIdempotent(KEY, FINGERPRINT, 201, work)
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(IdempotencyConflictError);
      expect((error as IdempotencyConflictError).status).toBe(409);
      expect(work).not.toHaveBeenCalled();
    });

    /**
     * The key is claimed but the original response has not committed. We genuinely do not know the
     * outcome yet, so saying so is the only honest answer.
     */
    it('reports in-progress as 409 when the response has not committed yet', async () => {
      db.one.mockResolvedValue({
        fingerprint: FINGERPRINT,
        response_status: null,
        response_body: null,
      });

      const error = await service
        .runIdempotent(KEY, FINGERPRINT, 201, jest.fn())
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(IdempotencyInProgressError);
      expect((error as IdempotencyInProgressError).status).toBe(409);
    });

    it('publishes an idem event so the replay is visible in the live feed', async () => {
      db.one.mockResolvedValue({
        fingerprint: FINGERPRINT,
        response_status: 201,
        response_body: '{"id":"p1"}',
      });
      const bus = (service as unknown as { events: EventBus }).events;
      const seen: string[] = [];
      bus.stream.subscribe((event) => seen.push(`${event.source}:${event.message}`));

      await service.runIdempotent(KEY, FINGERPRINT, 201, jest.fn());

      expect(seen.some((line) => line.startsWith('idem:') && line.includes('REPLAY'))).toBe(true);
    });
  });

  describe('a missing key', () => {
    it('is a 400, not a defaulted key', async () => {
      const work = jest.fn();
      for (const key of [undefined, '', '   ']) {
        const error = await service
          .runIdempotent(key, FINGERPRINT, 201, work)
          .catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(MissingIdempotencyKeyError);
        expect((error as MissingIdempotencyKeyError).status).toBe(400);
      }
      expect(work).not.toHaveBeenCalled();
      expect(db.execute).not.toHaveBeenCalled();
    });
  });
});
