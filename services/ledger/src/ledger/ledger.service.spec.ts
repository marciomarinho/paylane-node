import { Test } from '@nestjs/testing';
import {
  EventBus,
  MetricsService,
  OBSERVABILITY_OPTIONS,
  usePassthroughTransactions,
} from '@paylane/platform';
import type { AccountBalanceView, JournalEntryView } from './ledger.dto';
import { LedgerRepository } from './ledger.repository';
import { LedgerService } from './ledger.service';

const entry = (id = 1): JournalEntryView => ({
  id,
  externalRef: 'capture:abc',
  description: 'capture abc',
  createdAt: '2026-07-31T02:00:00.000Z',
  postings: [
    { accountCode: 'scheme_receivable', amountMinor: 12_000 },
    { accountCode: 'merchant_payable', amountMinor: -11_622 },
    { accountCode: 'platform_fees', amountMinor: -378 },
  ],
});

const account = (
  code: string,
  balanceMinor: number,
  type: AccountBalanceView['type'] = 'ASSET',
): AccountBalanceView => ({
  code,
  name: code,
  type,
  currency: 'AUD',
  balanceMinor,
  postingCount: 1,
});

describe('LedgerService', () => {
  let service: LedgerService;
  let repository: {
    postEntry: jest.Mock;
    findByRef: jest.Mock;
    recentEntries: jest.Mock;
    balances: jest.Mock;
    balance: jest.Mock;
  };
  let restoreTransactions: () => void;

  beforeEach(async () => {
    restoreTransactions = usePassthroughTransactions();
    repository = {
      postEntry: jest.fn().mockResolvedValue(entry()),
      findByRef: jest.fn().mockResolvedValue(null),
      recentEntries: jest.fn().mockResolvedValue([entry()]),
      balances: jest.fn().mockResolvedValue([]),
      balance: jest.fn().mockResolvedValue(null),
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        LedgerService,
        EventBus,
        MetricsService,
        { provide: OBSERVABILITY_OPTIONS, useValue: { serviceName: 'ledger-test' } },
        { provide: LedgerRepository, useValue: repository },
      ],
    }).compile();

    service = moduleRef.get(LedgerService);
  });

  afterEach(() => {
    restoreTransactions();
  });

  describe('postEntry', () => {
    const balanced = {
      externalRef: 'capture:abc',
      description: 'capture abc',
      postings: [
        { account: 'scheme_receivable', amountMinor: 12_000 },
        { account: 'merchant_payable', amountMinor: -11_622 },
        { account: 'platform_fees', amountMinor: -378 },
      ],
    };

    it('builds the aggregate and persists it', async () => {
      const stored = await service.postEntry(balanced);

      expect(stored.id).toBe(1);
      const [built] = repository.postEntry.mock.calls[0] as [
        { externalRef: string; postings: { accountCode: string }[] },
      ];
      expect(built.externalRef).toBe('capture:abc');
      expect(built.postings.map((posting) => posting.accountCode)).toEqual([
        'scheme_receivable',
        'merchant_payable',
        'platform_fees',
      ]);
    });

    /**
     * The balance check happens while building the aggregate, so an unbalanced request never reaches
     * the repository — and therefore never checks out a connection.
     */
    it('rejects an unbalanced request before touching the repository', async () => {
      await expect(
        service.postEntry({
          externalRef: 'bad',
          description: 'unbalanced',
          postings: [
            { account: 'cash', amountMinor: 100 },
            { account: 'platform_fees', amountMinor: -99 },
          ],
        }),
      ).rejects.toThrow(/does not balance/);

      expect(repository.postEntry).not.toHaveBeenCalled();
    });

    it('rejects a single-leg request', async () => {
      await expect(
        service.postEntry({
          externalRef: 'bad',
          description: 'one leg',
          postings: [{ account: 'cash', amountMinor: 100 }],
        }),
      ).rejects.toThrow(/at least two postings/);
    });

    it('rejects a zero-amount leg', async () => {
      await expect(
        service.postEntry({
          externalRef: 'bad',
          description: 'zero leg',
          postings: [
            { account: 'cash', amountMinor: 0 },
            { account: 'platform_fees', amountMinor: 0 },
          ],
        }),
      ).rejects.toThrow(/non-zero/);
    });

    it('publishes an operational event describing the posting', async () => {
      const events: string[] = [];
      const bus = (service as unknown as { events: EventBus }).events;
      bus.stream.subscribe((event) => events.push(`${event.source}:${event.message}`));

      await service.postEntry(balanced);

      expect(events.some((line) => line.startsWith('ledger:posted capture:abc'))).toBe(true);
    });
  });

  describe('trialBalance', () => {
    it('sums every account and reports balanced when the total is zero', async () => {
      repository.balances.mockResolvedValue([
        account('scheme_receivable', 12_000),
        account('merchant_payable', -11_622, 'LIABILITY'),
        account('platform_fees', -378, 'REVENUE'),
      ]);

      const trial = await service.trialBalance();

      expect(trial.totalMinor).toBe(0);
      expect(trial.balanced).toBe(true);
      expect(trial.accounts).toHaveLength(3);
    });

    /** If this ever reports true when the books have drifted, the invariant is worthless. */
    it('reports NOT balanced when the accounts do not net to zero', async () => {
      repository.balances.mockResolvedValue([
        account('scheme_receivable', 12_000),
        account('cash', -11_999),
      ]);

      const trial = await service.trialBalance();

      expect(trial.totalMinor).toBe(1);
      expect(trial.balanced).toBe(false);
    });

    it('is balanced when there are no accounts at all', async () => {
      repository.balances.mockResolvedValue([]);
      expect(await service.trialBalance()).toMatchObject({ totalMinor: 0, balanced: true });
    });
  });

  describe('reads', () => {
    it('passes a ref lookup through', async () => {
      repository.findByRef.mockResolvedValue(entry(7));
      expect(await service.findByRef('capture:abc')).toMatchObject({ id: 7 });
      expect(repository.findByRef).toHaveBeenCalledWith('capture:abc');
    });

    it('clamps the recent-entries limit to a sane range', async () => {
      await service.recentEntries(0);
      await service.recentEntries(1_000);
      await service.recentEntries(10);
      const limits = (repository.recentEntries.mock.calls as [number][]).map(([limit]) => limit);
      expect(limits).toEqual([1, 100, 10]);
    });

    it('returns a single balance, or null for an unknown code', async () => {
      repository.balance.mockResolvedValueOnce(account('cash', -500));
      expect(await service.balance('cash')).toMatchObject({ balanceMinor: -500 });
      expect(await service.balance('nope')).toBeNull();
    });
  });
});
