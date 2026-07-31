import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import {
  DeleteMessageCommand,
  type Message,
  ReceiveMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import { type Carrier, EventBus, MetricsService, withExtractedContext } from '@paylane/platform';
import { parseCapturedEvent } from '../events/captured-event';
import { SettlementService } from '../settlement/settlement.service';

export const SQS_OPTIONS = Symbol('SQS_OPTIONS');

export interface SqsOptions {
  region: string;
  queueUrl: string;
  endpoint?: string;
  /** Long-poll wait, in seconds. 20 is the SQS maximum and the cheapest way to poll. */
  waitTimeSeconds: number;
  maxMessages: number;
  enabled: boolean;
}

const TRACER = 'paylane.settlement-worker';

/**
 * Long-polls the settlement queue and hands each `payment.captured` event to the service.
 *
 * The single most important line in this file is the one that is *missing* from the failure path: a
 * message is deleted **only** after it has been processed. Anything that throws is left on the
 * queue, so SQS redelivers it and, past `maxReceiveCount`, redrives it to the DLQ. That is what
 * makes the pipeline lose nothing — and it is only safe because the service is idempotent, so a
 * redelivered message is a no-op rather than a second payout. `scripts/poison.sh` walks a malformed
 * message down exactly this path.
 */
@Injectable()
export class SqsConsumer implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(SqsConsumer.name);
  private readonly client: SQSClient;
  private running = false;
  private loop: Promise<void> = Promise.resolve();

  constructor(
    @Inject(SQS_OPTIONS) private readonly options: SqsOptions,
    private readonly settlement: SettlementService,
    private readonly events: EventBus,
    private readonly metrics: MetricsService,
  ) {
    this.client = new SQSClient({
      region: options.region,
      ...(options.endpoint !== undefined
        ? {
            endpoint: options.endpoint,
            credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
          }
        : {}),
    });
  }

  onApplicationBootstrap(): void {
    if (!this.options.enabled) {
      this.logger.warn('SQS consumer disabled by configuration');
      return;
    }
    this.running = true;
    this.loop = this.pollLoop();
    this.logger.log(`SQS consumer started on ${this.options.queueUrl}`);
  }

  private async pollLoop(): Promise<void> {
    while (this.running) {
      try {
        const result = await this.client.send(
          new ReceiveMessageCommand({
            QueueUrl: this.options.queueUrl,
            MaxNumberOfMessages: this.options.maxMessages,
            WaitTimeSeconds: this.options.waitTimeSeconds,
            // 'All' includes the traceparent the publisher injected.
            MessageAttributeNames: ['All'],
          }),
        );
        for (const message of result.Messages ?? []) {
          if (!this.running) {
            break;
          }
          await this.handle(message);
        }
      } catch (error) {
        if (this.running) {
          this.logger.warn(`poll loop error: ${describe(error)}`);
          await sleep(1000);
        }
      }
    }
  }

  /**
   * Process one message inside a span parented to the producer's trace.
   *
   * Extracting the W3C context from the message attributes is what keeps one payment as one trace
   * across the async boundary: payment-api → SNS → SQS → here → ledger, all linked.
   */
  private async handle(message: Message): Promise<void> {
    const carrier = toCarrier(message);
    const body = message.Body ?? '';

    await withExtractedContext(
      TRACER,
      'settlement process payment.captured',
      carrier,
      async (span) => {
        this.events.emit('sqs', `deliver → settlement-worker · ${shortMessageId(message)}`, {
          messageId: message.MessageId ?? null,
        });
        try {
          const event = parseCapturedEvent(body);
          span.setAttribute('paylane.payment_id', event.paymentId);
          span.setAttribute('paylane.amount_minor', event.amountMinor);

          await this.settlement.handleCapture(event);
          await this.client.send(
            new DeleteMessageCommand({
              QueueUrl: this.options.queueUrl,
              ReceiptHandle: message.ReceiptHandle,
            }),
          );
          this.metrics.countEvent('sqs.processed');
        } catch (error) {
          // Deliberately not deleted: redelivery, then the DLQ. Swallowed here so one bad message
          // does not tear down the poll loop.
          this.metrics.countEvent('sqs.failed');
          this.events.emit(
            'dlq',
            `failed ${shortMessageId(message)} · left on queue for redelivery → DLQ · ${describe(error)}`,
            { messageId: message.MessageId ?? null },
          );
          this.logger.warn(
            `failed to process message ${message.MessageId ?? '?'}: ${describe(error)}`,
          );
        }
      },
    );
  }

  async onApplicationShutdown(): Promise<void> {
    this.running = false;
    // Let the in-flight receive settle so we do not abandon a message mid-processing, but do not
    // wait forever — and cancel the deadline timer, or the process lingers holding it.
    await settleWithin(this.loop, 2000);
    this.client.destroy();
  }
}

function toCarrier(message: Message): Carrier {
  const carrier: Carrier = {};
  for (const [name, attribute] of Object.entries(message.MessageAttributes ?? {})) {
    if (attribute.StringValue !== undefined) {
      carrier[name] = attribute.StringValue;
    }
  }
  return carrier;
}

function shortMessageId(message: Message): string {
  const id = message.MessageId ?? '';
  return `msg ${id.replace(/-/g, '').slice(0, 8)}`;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Await `work`, giving up after `ms` — and always clear the deadline timer.
 *
 * A bare `Promise.race([work, sleep(ms)])` leaks: the loser's timer keeps running and holds the
 * event loop open for its full duration, which turns a clean shutdown into a multi-second hang.
 */
async function settleWithin(work: Promise<void>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      work,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}
