import { Injectable, Logger } from '@nestjs/common';
import {
  ConflictError,
  EventBus,
  formatMinor,
  MetricsService,
  NotFoundError,
  Transactional,
} from '@paylane/platform';
import { Payment } from '../domain/payment';
import { OutboxRepository } from '../outbox/outbox.repository';
import { MerchantRepository } from './merchant.repository';
import { PaymentRepository } from './payment.repository';
import { type CapturedEvent, MerchantView, PaymentView } from './payments.dto';

export const EVENT_PAYMENT_CAPTURED = 'payment.captured';

/**
 * Domain orchestration.
 *
 * These methods run inside the idempotency transaction (propagation REQUIRED), so the payment state
 * change and the outbox event are one atomic unit — the transactional outbox pattern, with the
 * idempotency key committed alongside it.
 */
@Injectable()
export class PaymentService {
  private readonly logger = new Logger(PaymentService.name);

  constructor(
    private readonly merchants: MerchantRepository,
    private readonly payments: PaymentRepository,
    private readonly outbox: OutboxRepository,
    private readonly events: EventBus,
    private readonly metrics: MetricsService,
  ) {}

  @Transactional()
  async createMerchant(name: string, settlementAccount: string): Promise<MerchantView> {
    const merchant = await this.merchants.insert(name, settlementAccount);
    this.metrics.countEvent('merchant.created');
    this.events.emit('api', `onboarded merchant ${merchant.name}`, { merchantId: merchant.id });
    return MerchantView.of(merchant);
  }

  /**
   * Create an intent and authorize it in one step.
   *
   * There is no real card-scheme call here — that is the boundary a production system would put an
   * acquirer behind, which is why authorize is a separate transition rather than folded into
   * creation. Keeping the state machine honest now is what makes inserting that call later a
   * one-place change.
   */
  @Transactional()
  async createAndAuthorize(
    merchantId: string,
    amountMinor: number,
    currency: string,
  ): Promise<PaymentView> {
    if (!(await this.merchants.exists(merchantId))) {
      throw new NotFoundError('merchant', merchantId);
    }

    const intent = Payment.validateIntent(merchantId, amountMinor, currency);
    const payment = await this.payments.insert(intent);
    payment.authorize();
    await this.payments.updateStatus(payment, 'CREATED');

    this.metrics.countEvent('payment.authorized');
    this.events.emit(
      'api',
      `POST /payments · ${shortId(payment.id)} ${formatMinor(payment.amountMinor)} → AUTHORIZED`,
      { paymentId: payment.id, amountMinor: payment.amountMinor },
    );
    return PaymentView.of(payment);
  }

  /**
   * Capture an authorized payment and emit `payment.captured` via the outbox — atomically.
   *
   * Two guards, at two levels. The aggregate refuses CAPTURED→CAPTURED, so a second capture with a
   * *different* idempotency key is a 409 rather than a second charge. The conditional UPDATE then
   * makes that hold under genuine concurrency: if another request captured this payment between our
   * read and our write, our update matches zero rows and we fail instead of emitting a duplicate
   * event.
   */
  @Transactional()
  async capture(paymentId: string): Promise<PaymentView> {
    const payment = await this.payments.find(paymentId);
    if (!payment) {
      throw new NotFoundError('payment', paymentId);
    }

    const previous = payment.status;
    payment.capture();
    const applied = await this.payments.updateStatus(payment, previous);
    if (!applied) {
      throw new ConflictError(
        `payment ${paymentId} changed concurrently; capture was not applied — retry`,
      );
    }

    const event: CapturedEvent = {
      paymentId: payment.id,
      merchantId: payment.merchantId,
      amountMinor: payment.amountMinor,
      currency: payment.currency,
      capturedAt: new Date().toISOString(),
    };
    await this.outbox.append('payment', payment.id, EVENT_PAYMENT_CAPTURED, event);

    this.metrics.countEvent('payment.captured');
    this.events.emit(
      'outbox',
      `tx commit + event row · ${shortId(payment.id)} ${formatMinor(payment.amountMinor)}`,
      { paymentId: payment.id, type: EVENT_PAYMENT_CAPTURED },
    );
    this.logger.log(`captured ${payment.id} (${formatMinor(payment.amountMinor)})`);
    return PaymentView.of(payment);
  }

  async find(id: string): Promise<PaymentView | null> {
    const payment = await this.payments.find(id);
    return payment ? PaymentView.of(payment) : null;
  }

  async listRecent(limit: number): Promise<PaymentView[]> {
    const payments = await this.payments.listRecent(limit);
    return payments.map((payment) => PaymentView.of(payment));
  }

  async listMerchants(): Promise<MerchantView[]> {
    const merchants = await this.merchants.listAll();
    return merchants.map((merchant) => MerchantView.of(merchant));
  }
}

function shortId(id: string): string {
  return `pay_${id.replace(/-/g, '').slice(0, 8)}`;
}
