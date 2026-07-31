import { Injectable, Logger } from '@nestjs/common';
import { EventBus, formatMinor, MetricsService, Transactional } from '@paylane/platform';
import { FeePolicy } from '../domain/fee-policy';
import type { CapturedEvent } from '../events/captured-event';
import { LedgerClient } from '../ledger/ledger.client';
import { ProcessedMessageRepository } from './processed-message.repository';
import type { BatchStatus, SettlementBatchView, SettlementItem } from './settlement.dto';
import { SettlementRepository } from './settlement.repository';

@Injectable()
export class SettlementService {
  private readonly logger = new Logger(SettlementService.name);

  constructor(
    private readonly processed: ProcessedMessageRepository,
    private readonly settlements: SettlementRepository,
    private readonly ledger: LedgerClient,
    private readonly events: EventBus,
    private readonly metrics: MetricsService,
  ) {}

  /**
   * Handle one `payment.captured` event.
   *
   * The dedupe marker, the settlement item and the ledger post all commit together. If the ledger
   * call fails, the whole thing rolls back — including the marker — and SQS redelivers, so a
   * transient ledger outage costs a retry rather than a lost capture. Every step is independently
   * idempotent, which is what makes redelivery a no-op: **effectively-once**.
   *
   * The tradeoff worth naming: an HTTP call inside a database transaction holds a pooled connection
   * for the round trip. At settlement volumes that is fine and the atomicity is worth far more than
   * the connection. At scale the move is an outbox here too — post to the ledger from a second
   * poller rather than inline — which is exactly the shape already proven in payment-api.
   */
  @Transactional()
  async handleCapture(event: CapturedEvent): Promise<void> {
    const key = event.paymentId;
    if (!(await this.processed.markProcessed(key))) {
      this.metrics.countEvent('settlement.duplicate_skipped');
      this.events.emit('worker', `dedupe HIT · ${shortId(key)} already processed · skipped`, {
        paymentId: key,
      });
      this.logger.debug(`skipping already-processed capture ${key}`);
      return;
    }

    const feeMinor = FeePolicy.feeFor(event.amountMinor);
    await this.settlements.insertItem(
      event.paymentId,
      event.merchantId,
      event.amountMinor,
      feeMinor,
    );
    await this.ledger.postCapture(event.paymentId, event.amountMinor, feeMinor);

    this.metrics.countEvent('settlement.capture_recorded');
    this.events.emit(
      'worker',
      `dedupe MISS → recorded ${shortId(key)} ${formatMinor(event.amountMinor)} ` +
        `· fee ${formatMinor(feeMinor)} → journal posted`,
      { paymentId: key, amountMinor: event.amountMinor, feeMinor },
    );
    this.logger.log(
      `recorded capture ${key} for merchant ${event.merchantId} ` +
        `(amount=${String(event.amountMinor)}, fee=${String(feeMinor)})`,
    );
  }

  /**
   * Batch every merchant's pending captures into a settlement.
   *
   * Each merchant settles in its own transaction, so one merchant's reconciliation failure parks
   * only that batch. (In the Spring version this needed a self-injected proxy to make the
   * per-merchant `@Transactional` apply from here; the decorator wraps the prototype method, so a
   * plain `this.settleMerchant(...)` call is transactional and that workaround disappears.)
   */
  async runSettlement(): Promise<SettlementBatchView[]> {
    const merchantIds = await this.settlements.merchantsWithUnbatchedItems();
    const created: SettlementBatchView[] = [];
    for (const merchantId of merchantIds) {
      const batch = await this.settleMerchant(merchantId);
      if (batch) {
        created.push(batch);
      }
    }
    if (created.length > 0) {
      this.events.emit('settle', `settlement run created ${String(created.length)} batch(es)`, {
        batches: created.length,
      });
    }
    return created;
  }

  @Transactional()
  async settleMerchant(merchantId: string): Promise<SettlementBatchView | null> {
    const items = await this.settlements.lockUnbatchedItems(merchantId);
    if (items.length === 0) {
      return null;
    }

    const grossMinor = items.reduce((total, item) => total + item.amountMinor, 0);
    const feeMinor = items.reduce((total, item) => total + item.feeMinor, 0);
    const payoutMinor = grossMinor - feeMinor;

    const balanced = this.reconcile(items, grossMinor, feeMinor, payoutMinor);
    const status: BatchStatus = balanced ? 'SETTLED' : 'SUSPENDED';

    const batchId = await this.settlements.createBatch(
      merchantId,
      grossMinor,
      feeMinor,
      payoutMinor,
      status,
    );
    await this.settlements.assignItemsToBatch(
      items.map((item) => item.id),
      batchId,
    );

    if (balanced) {
      // Only move cash when there is a positive payout — fees can consume a tiny batch entirely.
      if (payoutMinor > 0) {
        await this.ledger.postPayout(batchId, payoutMinor);
      }
      this.metrics.countEvent('settlement.batch_settled');
      this.events.emit(
        'settle',
        `batch #${String(batchId)} ${formatMinor(grossMinor)} − ${formatMinor(feeMinor)} fees = ` +
          `${formatMinor(payoutMinor)} · reconciles · paid out`,
        { batchId, grossMinor, feeMinor, payoutMinor },
      );
      this.logger.log(
        `settled batch ${String(batchId)} for merchant ${merchantId}: ` +
          `gross=${String(grossMinor)} fees=${String(feeMinor)} payout=${String(payoutMinor)}`,
      );
    } else {
      this.metrics.countEvent('settlement.batch_suspended');
      this.events.emit(
        'settle',
        `batch #${String(batchId)} SUSPENDED · failed reconciliation · parked for review`,
        { batchId, grossMinor, feeMinor, payoutMinor },
      );
      this.logger.warn(
        `SUSPENDED batch ${String(batchId)} for merchant ${merchantId}: failed reconciliation`,
      );
    }

    return this.settlements.findBatch(batchId);
  }

  /**
   * Reconciliation: every batch must satisfy `Σpayments − fees = payout`, and each item's recorded
   * fee must match the fee policy.
   *
   * A mismatch parks the batch as SUSPENDED rather than paying out. That is the whole point — the
   * system would rather stop and be asked about A$0.01 than move money it cannot explain. The second
   * check is the one that catches real bugs: the first is arithmetic that cannot fail, the second
   * catches a fee written by a version of the code that computed it differently.
   */
  private reconcile(
    items: readonly SettlementItem[],
    grossMinor: number,
    feeMinor: number,
    payoutMinor: number,
  ): boolean {
    if (grossMinor - feeMinor !== payoutMinor) {
      return false;
    }
    return items.every((item) => item.feeMinor === FeePolicy.feeFor(item.amountMinor));
  }

  async listBatches(): Promise<SettlementBatchView[]> {
    return this.settlements.listBatches();
  }

  async findBatch(id: number): Promise<SettlementBatchView | null> {
    return this.settlements.findBatch(id);
  }

  async pendingItemCount(): Promise<number> {
    return this.settlements.pendingItemCount();
  }
}

function shortId(id: string): string {
  return `pay_${id.replace(/-/g, '').slice(0, 8)}`;
}
