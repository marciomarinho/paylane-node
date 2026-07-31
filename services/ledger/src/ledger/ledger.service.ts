import { Injectable, Logger } from '@nestjs/common';
import { EventBus, formatMinor, MetricsService } from '@paylane/platform';
import { JournalEntry } from '../domain/journal-entry';
import { Posting } from '../domain/posting';
import type { AccountBalanceView, JournalEntryView, PostEntryRequest } from './ledger.dto';
import { LedgerRepository } from './ledger.repository';

/** The trial balance: every account balance, and the sum that must be zero. */
export interface TrialBalance {
  accounts: AccountBalanceView[];
  totalMinor: number;
  balanced: boolean;
}

@Injectable()
export class LedgerService {
  private readonly logger = new Logger(LedgerService.name);

  constructor(
    private readonly repository: LedgerRepository,
    private readonly events: EventBus,
    private readonly metrics: MetricsService,
  ) {}

  /**
   * Validate a request into a domain `JournalEntry` and persist it.
   *
   * Building the aggregate is where the balance check happens, so a request whose legs do not sum
   * to zero is rejected before a connection is even checked out. Retry-on-conflict lives in the
   * repository's transaction attributes (ADR 002).
   */
  async postEntry(request: PostEntryRequest): Promise<JournalEntryView> {
    const entry = new JournalEntry(
      request.externalRef,
      request.description,
      request.postings.map((posting) => new Posting(posting.account, posting.amountMinor)),
    );

    const stored = await this.repository.postEntry(entry);
    this.metrics.countEvent('ledger.entry_posted');
    this.events.emit(
      'ledger',
      `posted ${entry.externalRef} · ${formatMinor(entry.debitTotalMinor)} across ` +
        `${String(entry.postings.length)} legs · balanced`,
      { entryId: stored.id, externalRef: entry.externalRef, legs: entry.postings.length },
    );
    this.logger.log(
      `journal entry ${String(stored.id)} (${entry.externalRef}) — ` +
        `${formatMinor(entry.debitTotalMinor)} moved`,
    );
    return stored;
  }

  async findByRef(externalRef: string): Promise<JournalEntryView | null> {
    return this.repository.findByRef(externalRef);
  }

  async recentEntries(limit: number): Promise<JournalEntryView[]> {
    return this.repository.recentEntries(Math.min(Math.max(limit, 1), 100));
  }

  async balances(): Promise<AccountBalanceView[]> {
    return this.repository.balances();
  }

  async balance(code: string): Promise<AccountBalanceView | null> {
    return this.repository.balance(code);
  }

  /**
   * The headline invariant, computed rather than asserted: re-sum every account and check the total
   * is zero. Money is only ever moved between accounts, never created, so any non-zero total means
   * the books have drifted and something is very wrong.
   */
  async trialBalance(): Promise<TrialBalance> {
    const accounts = await this.repository.balances();
    const totalMinor = accounts.reduce((total, account) => total + account.balanceMinor, 0);
    if (totalMinor !== 0) {
      this.logger.error(`TRIAL BALANCE BROKEN: accounts sum to ${String(totalMinor)}, not 0`);
      this.metrics.countEvent('ledger.trial_balance_broken');
    }
    return { accounts, totalMinor, balanced: totalMinor === 0 };
  }
}
