import { BadRequestError, ConflictError } from '@paylane/platform';
import { canTransition, type PaymentStatus } from './payment-status';

export class IllegalStateTransitionError extends ConflictError {
  constructor(from: PaymentStatus, to: PaymentStatus) {
    super(`illegal payment transition: ${from} -> ${to}`);
  }
}

/** The persisted shape of a payment, as loaded from or written to the database. */
export interface PaymentState {
  id: string;
  merchantId: string;
  amountMinor: number;
  currency: string;
  status: PaymentStatus;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Payment aggregate.
 *
 * Every state change goes through {@link transitionTo}, which refuses illegal moves — controllers
 * and repositories never assign `status` directly. That is the DDD point: behaviour lives on the
 * aggregate, not spread across an anemic service, so "you cannot capture a payment twice" is a
 * property of the type rather than a rule someone remembered to check.
 *
 * `status` is the only mutable field. Amount, currency, merchant and id are set at creation and
 * `readonly` thereafter, because a payment whose amount can change is not a payment.
 */
export class Payment {
  readonly id: string;
  readonly merchantId: string;
  readonly amountMinor: number;
  readonly currency: string;
  readonly createdAt: Date;

  private currentStatus: PaymentStatus;
  private lastUpdatedAt: Date;

  constructor(state: PaymentState) {
    this.id = state.id;
    this.merchantId = state.merchantId;
    this.amountMinor = state.amountMinor;
    this.currency = state.currency;
    this.currentStatus = state.status;
    this.createdAt = state.createdAt;
    this.lastUpdatedAt = state.updatedAt;
  }

  /**
   * Validate a brand-new intent before it is persisted. Returns the values to insert rather than a
   * `Payment`, because a `Payment` without an id is a half-built object and this codebase would
   * rather not have one to reason about.
   */
  static validateIntent(
    merchantId: string,
    amountMinor: number,
    currency: string,
  ): { merchantId: string; amountMinor: number; currency: string; status: PaymentStatus } {
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
      throw new BadRequestError('amountMinor must be a positive integer in minor units');
    }
    if (!/^[A-Z]{3}$/.test(currency)) {
      throw new BadRequestError(`currency must be a 3-letter ISO code, got '${currency}'`);
    }
    return { merchantId, amountMinor, currency, status: 'CREATED' };
  }

  get status(): PaymentStatus {
    return this.currentStatus;
  }

  get updatedAt(): Date {
    return this.lastUpdatedAt;
  }

  authorize(): void {
    this.transitionTo('AUTHORIZED');
  }

  capture(): void {
    this.transitionTo('CAPTURED');
  }

  fail(): void {
    this.transitionTo('FAILED');
  }

  settle(): void {
    this.transitionTo('SETTLED');
  }

  transitionTo(target: PaymentStatus): void {
    if (!canTransition(this.currentStatus, target)) {
      throw new IllegalStateTransitionError(this.currentStatus, target);
    }
    this.currentStatus = target;
    this.lastUpdatedAt = new Date();
  }

  toState(): PaymentState {
    return {
      id: this.id,
      merchantId: this.merchantId,
      amountMinor: this.amountMinor,
      currency: this.currency,
      status: this.currentStatus,
      createdAt: this.createdAt,
      updatedAt: this.lastUpdatedAt,
    };
  }
}
