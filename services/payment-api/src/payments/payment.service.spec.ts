import { Test } from '@nestjs/testing';
import {
  EventBus,
  MetricsService,
  OBSERVABILITY_OPTIONS,
  usePassthroughTransactions,
} from '@paylane/platform';
import { Payment, type PaymentState } from '../domain/payment';
import type { PaymentStatus } from '../domain/payment-status';
import { OutboxRepository } from '../outbox/outbox.repository';
import { MerchantRepository } from './merchant.repository';
import { PaymentRepository } from './payment.repository';
import { EVENT_PAYMENT_CAPTURED, PaymentService } from './payment.service';

const MERCHANT = '9f1c2d3e-4b5a-6c7d-8e9f-0a1b2c3d4e5f';
const PAYMENT = '6d2d5a5e-1f4c-4d9e-9a1b-8f0d2e4c6a71';

const state = (status: PaymentStatus, amountMinor = 12_000): PaymentState => ({
  id: PAYMENT,
  merchantId: MERCHANT,
  amountMinor,
  currency: 'AUD',
  status,
  createdAt: new Date('2026-07-31T00:00:00.000Z'),
  updatedAt: new Date('2026-07-31T00:00:00.000Z'),
});

describe('PaymentService', () => {
  let service: PaymentService;
  let merchants: { insert: jest.Mock; exists: jest.Mock; listAll: jest.Mock };
  let payments: {
    insert: jest.Mock;
    updateStatus: jest.Mock;
    find: jest.Mock;
    listRecent: jest.Mock;
  };
  let outbox: { append: jest.Mock };
  let restoreTransactions: () => void;

  beforeEach(async () => {
    restoreTransactions = usePassthroughTransactions();

    merchants = {
      insert: jest.fn().mockResolvedValue({
        id: MERCHANT,
        name: 'Acme',
        settlementAccount: 'BSB-1',
        status: 'ACTIVE',
        createdAt: new Date('2026-07-31T00:00:00.000Z'),
      }),
      exists: jest.fn().mockResolvedValue(true),
      listAll: jest.fn().mockResolvedValue([]),
    };
    payments = {
      insert: jest.fn().mockImplementation(async () => new Payment(state('CREATED'))),
      updateStatus: jest.fn().mockResolvedValue(true),
      find: jest.fn().mockResolvedValue(null),
      listRecent: jest.fn().mockResolvedValue([]),
    };
    outbox = { append: jest.fn().mockResolvedValue(undefined) };

    const moduleRef = await Test.createTestingModule({
      providers: [
        PaymentService,
        EventBus,
        MetricsService,
        { provide: OBSERVABILITY_OPTIONS, useValue: { serviceName: 'payment-api-test' } },
        { provide: MerchantRepository, useValue: merchants },
        { provide: PaymentRepository, useValue: payments },
        { provide: OutboxRepository, useValue: outbox },
      ],
    }).compile();

    service = moduleRef.get(PaymentService);
  });

  afterEach(() => {
    restoreTransactions();
  });

  describe('createMerchant', () => {
    it('returns the persisted merchant as a view', async () => {
      const merchant = await service.createMerchant('Acme', 'BSB-1');
      expect(merchant).toMatchObject({ id: MERCHANT, name: 'Acme', status: 'ACTIVE' });
      expect(typeof merchant.createdAt).toBe('string');
    });
  });

  describe('createAndAuthorize', () => {
    it('inserts the intent then authorizes it', async () => {
      const view = await service.createAndAuthorize(MERCHANT, 12_000, 'AUD');

      expect(payments.insert).toHaveBeenCalledWith({
        merchantId: MERCHANT,
        amountMinor: 12_000,
        currency: 'AUD',
        status: 'CREATED',
      });
      // The transition is applied to the aggregate and persisted with a CREATED precondition.
      expect(payments.updateStatus).toHaveBeenCalledWith(expect.anything(), 'CREATED');
      expect(view.status).toBe('AUTHORIZED');
    });

    it('rejects an unknown merchant with a 404 before inserting anything', async () => {
      merchants.exists.mockResolvedValue(false);

      await expect(service.createAndAuthorize(MERCHANT, 12_000, 'AUD')).rejects.toThrow(
        /unknown merchant/,
      );
      expect(payments.insert).not.toHaveBeenCalled();
    });

    it('rejects an invalid amount before inserting anything', async () => {
      await expect(service.createAndAuthorize(MERCHANT, 0, 'AUD')).rejects.toThrow(
        /positive integer/,
      );
      expect(payments.insert).not.toHaveBeenCalled();
    });

    it('does not emit an event on the authorize path — only capture publishes', async () => {
      await service.createAndAuthorize(MERCHANT, 12_000, 'AUD');
      expect(outbox.append).not.toHaveBeenCalled();
    });
  });

  describe('capture', () => {
    beforeEach(() => {
      payments.find.mockResolvedValue(new Payment(state('AUTHORIZED')));
    });

    it('captures and appends exactly one outbox event', async () => {
      const view = await service.capture(PAYMENT);

      expect(view.status).toBe('CAPTURED');
      expect(payments.updateStatus).toHaveBeenCalledWith(expect.anything(), 'AUTHORIZED');
      expect(outbox.append).toHaveBeenCalledTimes(1);

      const [aggregateType, aggregateId, type, payload] = outbox.append.mock.calls[0] as [
        string,
        string,
        string,
        { paymentId: string; merchantId: string; amountMinor: number; currency: string },
      ];
      expect(aggregateType).toBe('payment');
      expect(aggregateId).toBe(PAYMENT);
      expect(type).toBe(EVENT_PAYMENT_CAPTURED);
      expect(payload).toMatchObject({
        paymentId: PAYMENT,
        merchantId: MERCHANT,
        amountMinor: 12_000,
        currency: 'AUD',
      });
    });

    it('rejects an unknown payment with a 404', async () => {
      payments.find.mockResolvedValue(null);
      await expect(service.capture(PAYMENT)).rejects.toThrow(/unknown payment/);
    });

    /** The state machine, not the idempotency key, is what makes a double capture impossible. */
    it('refuses to capture an already-captured payment, and appends nothing', async () => {
      payments.find.mockResolvedValue(new Payment(state('CAPTURED')));

      await expect(service.capture(PAYMENT)).rejects.toThrow(/illegal payment transition/);
      expect(outbox.append).not.toHaveBeenCalled();
      expect(payments.updateStatus).not.toHaveBeenCalled();
    });

    /**
     * The compare-and-set guard. If another request captured this payment between our read and our
     * write, the UPDATE matches no rows — and we must fail rather than emit a duplicate event.
     */
    it('fails without emitting when the row changed concurrently', async () => {
      payments.updateStatus.mockResolvedValue(false);

      await expect(service.capture(PAYMENT)).rejects.toThrow(/changed concurrently/);
      expect(outbox.append).not.toHaveBeenCalled();
    });

    it('refuses to capture a payment that is still CREATED', async () => {
      payments.find.mockResolvedValue(new Payment(state('CREATED')));
      await expect(service.capture(PAYMENT)).rejects.toThrow(/CREATED -> CAPTURED/);
    });

    it('refuses to capture a failed payment', async () => {
      payments.find.mockResolvedValue(new Payment(state('FAILED')));
      await expect(service.capture(PAYMENT)).rejects.toThrow(/illegal payment transition/);
    });
  });

  describe('reads', () => {
    it('returns null for an unknown payment', async () => {
      payments.find.mockResolvedValue(null);
      expect(await service.find(PAYMENT)).toBeNull();
    });

    it('maps a found payment to a view', async () => {
      payments.find.mockResolvedValue(new Payment(state('CAPTURED', 4_242)));
      expect(await service.find(PAYMENT)).toMatchObject({ amountMinor: 4_242, status: 'CAPTURED' });
    });

    it('maps recent payments and merchants to views', async () => {
      payments.listRecent.mockResolvedValue([new Payment(state('AUTHORIZED'))]);
      merchants.listAll.mockResolvedValue([
        {
          id: MERCHANT,
          name: 'Acme',
          settlementAccount: 'BSB-1',
          status: 'ACTIVE',
          createdAt: new Date('2026-07-31T00:00:00.000Z'),
        },
      ]);

      expect(await service.listRecent(10)).toHaveLength(1);
      expect(await service.listMerchants()).toMatchObject([{ name: 'Acme' }]);
    });
  });
});
