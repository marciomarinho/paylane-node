import { Inject, Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { Database, EventBus, MetricsService } from '@paylane/platform';
import { SnsPublisher } from '../messaging/sns.publisher';
import { OutboxRepository } from './outbox.repository';

export const OUTBOX_OPTIONS = Symbol('OUTBOX_OPTIONS');

export interface OutboxOptions {
  batchSize: number;
  /** Set false in tests so the poller never races the assertions. */
  enabled: boolean;
}

/**
 * Polls the outbox and publishes committed events to SNS, then stamps them published.
 *
 * Publish-then-mark makes delivery **at-least-once**: a crash between the two republishes on the
 * next tick, and the settlement worker dedupes. That ordering is chosen, not accidental — the
 * reverse (mark-then-publish) would make delivery at-most-once and silently drop the event that
 * pays a merchant. "Exactly-once delivery" is not on the menu; effectively-once *processing* is,
 * and it is the consumer's idempotency that provides it.
 *
 * Each tick runs in one transaction so `FOR UPDATE SKIP LOCKED` in `claimUnpublished` holds its
 * locks for the duration, letting multiple replicas poll the same table without duplicating work.
 */
@Injectable()
export class OutboxPublisher {
  private readonly logger = new Logger(OutboxPublisher.name);
  private running = false;

  constructor(
    @Inject(OUTBOX_OPTIONS) private readonly options: OutboxOptions,
    private readonly db: Database,
    private readonly outbox: OutboxRepository,
    private readonly sns: SnsPublisher,
    private readonly events: EventBus,
    private readonly metrics: MetricsService,
  ) {}

  /**
   * `POLL_MS` is read at class-definition time by the decorator, so it is a constant here rather
   * than config. One second is the latency the settlement path tolerates; ADR 001 covers when to
   * reach for LISTEN/NOTIFY instead.
   */
  @Interval('outbox-poll', 1000)
  async tick(): Promise<void> {
    // Overlap guard: a slow SNS call must not have two ticks publishing the same batch.
    if (!this.options.enabled || this.running) {
      return;
    }
    this.running = true;
    try {
      await this.publishPending();
    } catch (error) {
      this.logger.warn(`outbox poll failed: ${describe(error)}`);
    } finally {
      this.running = false;
    }
  }

  /** Exposed so tests and the demo can force a drain instead of waiting for the timer. */
  async publishPending(): Promise<number> {
    return this.db.transaction(async () => {
      const pending = await this.outbox.claimUnpublished(this.options.batchSize);
      if (pending.length === 0) {
        return 0;
      }
      this.events.emit('outbox', `scan → ${String(pending.length)} pending event row(s)`, {
        pending: pending.length,
      });

      let published = 0;
      for (const message of pending) {
        try {
          const messageId = await this.sns.publish(
            message.type,
            message.aggregateId,
            message.payload,
          );
          await this.outbox.markPublished(message.id);
          published++;
          this.metrics.countEvent('outbox.published');
          this.events.emit(
            'sns',
            `publish ${message.type} ${shortId(message.aggregateId)} · msg ${shortId(messageId ?? '')}`,
            { type: message.type, aggregateId: message.aggregateId },
          );
        } catch (error) {
          // Leave the row unpublished; the next tick retries it. Rethrow nothing: one bad
          // destination must not block the rest of the batch.
          this.metrics.countEvent('outbox.publish_failed');
          this.logger.warn(
            `failed to publish outbox row ${String(message.id)}: ${describe(error)}`,
          );
        }
      }
      return published;
    });
  }
}

function shortId(value: string): string {
  return value.replace(/-/g, '').slice(0, 8);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
