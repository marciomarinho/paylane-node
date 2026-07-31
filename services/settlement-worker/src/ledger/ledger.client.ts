import { Inject, Injectable, Logger } from '@nestjs/common';

export const LEDGER_OPTIONS = Symbol('LEDGER_OPTIONS');

export interface LedgerOptions {
  baseUrl: string;
  timeoutMs: number;
}

interface PostingDto {
  account: string;
  amountMinor: number;
}

interface EntryRequest {
  externalRef: string;
  description: string;
  postings: PostingDto[];
}

/**
 * Posts double-entry journal entries to the ledger over HTTP.
 *
 * Every entry carries a stable `externalRef` derived from the payment or batch id, so the ledger's
 * own idempotency makes these calls safe to retry after any redelivery. That is what lets the
 * consumer be crash-safe without distributed transactions: retrying the whole unit of work is a
 * no-op rather than a double posting.
 */
@Injectable()
export class LedgerClient {
  private readonly logger = new Logger(LedgerClient.name);

  constructor(@Inject(LEDGER_OPTIONS) private readonly options: LedgerOptions) {}

  /** Capture: the scheme owes us the gross, we owe the merchant the net, we book the fee. */
  async postCapture(paymentId: string, amountMinor: number, feeMinor: number): Promise<void> {
    const net = amountMinor - feeMinor;
    const postings: PostingDto[] = [{ account: 'scheme_receivable', amountMinor }];
    // A tiny payment can have fee == amount (net == 0). A zero leg is not a posting, so it is
    // omitted rather than sent — the entry still balances on the remaining legs.
    if (net !== 0) {
      postings.push({ account: 'merchant_payable', amountMinor: -net });
    }
    postings.push({ account: 'platform_fees', amountMinor: -feeMinor });

    await this.post({
      externalRef: `capture:${paymentId}`,
      description: `capture ${paymentId}`,
      postings,
    });
  }

  /** Payout: settle what we owe the merchant out of cash. */
  async postPayout(batchId: number, payoutMinor: number): Promise<void> {
    await this.post({
      externalRef: `payout:${String(batchId)}`,
      description: `settlement payout batch ${String(batchId)}`,
      postings: [
        { account: 'merchant_payable', amountMinor: payoutMinor },
        { account: 'cash', amountMinor: -payoutMinor },
      ],
    });
  }

  private async post(entry: EntryRequest): Promise<void> {
    const response = await fetch(`${this.options.baseUrl}/journal-entries`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(entry),
      signal: AbortSignal.timeout(this.options.timeoutMs),
    });

    if (!response.ok) {
      // Throwing is the point: it rolls back the consumer's transaction so SQS redelivers rather
      // than us recording a settlement the ledger never accepted.
      const detail = await response.text().catch(() => '');
      throw new Error(
        `ledger rejected ${entry.externalRef}: HTTP ${String(response.status)} ${detail.slice(0, 300)}`,
      );
    }
    this.logger.debug(`posted ${entry.externalRef} to the ledger`);
  }
}
