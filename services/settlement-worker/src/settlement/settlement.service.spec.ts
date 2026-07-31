import { Test } from '@nestjs/testing';
import {
  EventBus,
  MetricsService,
  OBSERVABILITY_OPTIONS,
  usePassthroughTransactions,
} from '@paylane/platform';
import { FeePolicy } from '../domain/fee-policy';
import { LedgerClient } from '../ledger/ledger.client';
import { ProcessedMessageRepository } from './processed-message.repository';
import type { SettlementBatchView, SettlementItem } from './settlement.dto';
import { SettlementRepository } from './settlement.repository';
import { SettlementService } from './settlement.service';

const MERCHANT = '9f1c2d3e-4b5a-6c7d-8e9f-0a1b2c3d4e5f';

/**
 * Reconciliation logic, isolated from Postgres and HTTP.
 *
 * The behaviour under test is a *decision*: when the numbers disagree, does the batch pay out or get
 * parked? That is worth testing without a container, so it runs on every commit in milliseconds.
 * The database-backed half (dedupe under real redelivery, batch assignment) is covered by
 * `test/settlement.int-spec.ts`.
 */
describe('SettlementService', () => {
  let service: SettlementService;
  let ledger: { postCapture: jest.Mock; postPayout: jest.Mock };
  let settlements: {
    insertItem: jest.Mock;
    merchantsWithUnbatchedItems: jest.Mock;
    lockUnbatchedItems: jest.Mock;
    createBatch: jest.Mock;
    assignItemsToBatch: jest.Mock;
    findBatch: jest.Mock;
    listBatches: jest.Mock;
    pendingItemCount: jest.Mock;
  };
  let processed: { markProcessed: jest.Mock };

  /** Whatever `createBatch` was called with, echoed back as the stored batch. */
  const echoBatch = (): void => {
    settlements.findBatch.mockImplementation((id: number): SettlementBatchView => {
      const [merchantId, grossMinor, feeMinor, payoutMinor, status] =
        settlements.createBatch.mock.calls.at(-1) as [string, number, number, number, string];
      return {
        id,
        merchantId,
        grossMinor,
        feeMinor,
        payoutMinor,
        status: status as SettlementBatchView['status'],
        createdAt: new Date('2026-07-31T02:00:00.000Z').toISOString(),
      };
    });
  };

  const item = (amountMinor: number, feeMinor = FeePolicy.feeFor(amountMinor)): SettlementItem => ({
    id: Math.floor(amountMinor / 100) + 1,
    paymentId: `payment-${String(amountMinor)}`,
    merchantId: MERCHANT,
    amountMinor,
    feeMinor,
  });

  let restoreTransactions: () => void;

  beforeEach(async () => {
    // `@Transactional` needs a runner bound. Here the repositories are mocked, so transactions have
    // nothing to wrap — the named seam makes that explicit rather than leaving the decorator to
    // silently no-op, which is the failure mode worth keeping loud in production.
    restoreTransactions = usePassthroughTransactions();

    ledger = { postCapture: jest.fn(), postPayout: jest.fn() };
    processed = { markProcessed: jest.fn().mockResolvedValue(true) };
    settlements = {
      insertItem: jest.fn().mockResolvedValue(true),
      merchantsWithUnbatchedItems: jest.fn().mockResolvedValue([MERCHANT]),
      lockUnbatchedItems: jest.fn().mockResolvedValue([]),
      createBatch: jest.fn().mockResolvedValue(1),
      assignItemsToBatch: jest.fn().mockResolvedValue(undefined),
      findBatch: jest.fn(),
      listBatches: jest.fn().mockResolvedValue([]),
      pendingItemCount: jest.fn().mockResolvedValue(0),
    };
    echoBatch();

    const moduleRef = await Test.createTestingModule({
      providers: [
        SettlementService,
        EventBus,
        MetricsService,
        { provide: OBSERVABILITY_OPTIONS, useValue: { serviceName: 'settlement-worker-test' } },
        { provide: LedgerClient, useValue: ledger },
        { provide: SettlementRepository, useValue: settlements },
        { provide: ProcessedMessageRepository, useValue: processed },
      ],
    }).compile();

    service = moduleRef.get(SettlementService);
  });

  afterEach(() => {
    restoreTransactions();
  });

  describe('handleCapture', () => {
    const event = {
      paymentId: '6d2d5a5e-1f4c-4d9e-9a1b-8f0d2e4c6a71',
      merchantId: MERCHANT,
      amountMinor: 10_000,
      currency: 'AUD',
      capturedAt: '2026-07-31T01:00:00.000Z',
    };

    it('records the item and posts the capture to the ledger', async () => {
      await service.handleCapture(event);

      expect(settlements.insertItem).toHaveBeenCalledWith(event.paymentId, MERCHANT, 10_000, 320);
      expect(ledger.postCapture).toHaveBeenCalledWith(event.paymentId, 10_000, 320);
    });

    /** Effectively-once: the dedupe marker turns a redelivery into a no-op. */
    it('does nothing at all when the message was already processed', async () => {
      processed.markProcessed.mockResolvedValueOnce(false);

      await service.handleCapture(event);

      expect(settlements.insertItem).not.toHaveBeenCalled();
      expect(ledger.postCapture).not.toHaveBeenCalled();
    });

    it('propagates a ledger failure so the transaction rolls back and SQS redelivers', async () => {
      ledger.postCapture.mockRejectedValueOnce(new Error('ledger unavailable'));

      await expect(service.handleCapture(event)).rejects.toThrow('ledger unavailable');
    });
  });

  describe('runSettlement', () => {
    it('batches, reconciles and pays out', async () => {
      settlements.lockUnbatchedItems.mockResolvedValue([item(10_000), item(5_000)]);

      const batches = await service.runSettlement();

      expect(batches).toHaveLength(1);
      expect(batches[0]).toMatchObject({
        grossMinor: 15_000,
        feeMinor: 495, // 320 + 175
        payoutMinor: 14_505,
        status: 'SETTLED',
      });
      expect(ledger.postPayout).toHaveBeenCalledWith(1, 14_505);
    });

    /**
     * The edge case the whole fee model has to survive: at 31c the fee consumes the payment exactly,
     * so the batch is legitimately correct with nothing to pay out. Posting a zero payout would put
     * a meaningless entry in the ledger.
     */
    it('settles a batch whose fees consume it entirely, without moving cash', async () => {
      settlements.lockUnbatchedItems.mockResolvedValue([item(31)]);

      const batches = await service.runSettlement();

      expect(batches[0]).toMatchObject({
        grossMinor: 31,
        feeMinor: 31,
        payoutMinor: 0,
        status: 'SETTLED',
      });
      expect(ledger.postPayout).not.toHaveBeenCalled();
    });

    /**
     * The reconciliation that earns its keep: a recorded fee that disagrees with the fee policy means
     * some version of the code computed it differently. The batch is parked, not paid.
     */
    it('parks a batch as SUSPENDED when a recorded fee disagrees with the policy', async () => {
      settlements.lockUnbatchedItems.mockResolvedValue([item(10_000, 999)]);

      const batches = await service.runSettlement();

      expect(batches[0]?.status).toBe('SUSPENDED');
      expect(ledger.postPayout).not.toHaveBeenCalled();
    });

    it('parks the batch rather than paying an amount it cannot explain', async () => {
      // One good item and one with a bad fee: the whole batch is held, not partially paid.
      settlements.lockUnbatchedItems.mockResolvedValue([item(10_000), item(5_000, 1)]);

      const batches = await service.runSettlement();

      expect(batches[0]?.status).toBe('SUSPENDED');
      expect(ledger.postPayout).not.toHaveBeenCalled();
    });

    it('creates no batch when a merchant has nothing pending', async () => {
      settlements.lockUnbatchedItems.mockResolvedValue([]);

      expect(await service.runSettlement()).toEqual([]);
      expect(settlements.createBatch).not.toHaveBeenCalled();
    });

    it('settles each merchant independently', async () => {
      const other = '11111111-2222-3333-4444-555555555555';
      settlements.merchantsWithUnbatchedItems.mockResolvedValue([MERCHANT, other]);
      settlements.lockUnbatchedItems.mockResolvedValue([item(10_000)]);
      settlements.createBatch.mockResolvedValueOnce(1).mockResolvedValueOnce(2);

      const batches = await service.runSettlement();

      expect(batches).toHaveLength(2);
      expect(settlements.lockUnbatchedItems).toHaveBeenCalledWith(MERCHANT);
      expect(settlements.lockUnbatchedItems).toHaveBeenCalledWith(other);
    });

    it('assigns exactly the batched items to the new batch', async () => {
      const items = [item(10_000), item(5_000)];
      settlements.lockUnbatchedItems.mockResolvedValue(items);

      await service.runSettlement();

      expect(settlements.assignItemsToBatch).toHaveBeenCalledWith(
        items.map((entry) => entry.id),
        1,
      );
    });
  });
});
