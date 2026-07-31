import { Injectable } from '@nestjs/common';
import { Database } from '@paylane/platform';
import { Payment, type PaymentState } from '../domain/payment';
import { isPaymentStatus, type PaymentStatus } from '../domain/payment-status';

interface PaymentRow {
  id: string;
  merchant_id: string;
  amount_minor: number;
  currency: string;
  status: string;
  created_at: Date;
  updated_at: Date;
}

@Injectable()
export class PaymentRepository {
  constructor(private readonly db: Database) {}

  /** Insert a validated intent and return it hydrated with its generated id and timestamps. */
  async insert(intent: {
    merchantId: string;
    amountMinor: number;
    currency: string;
    status: PaymentStatus;
  }): Promise<Payment> {
    const row = await this.db.one<PaymentRow>(
      `INSERT INTO payment (merchant_id, amount_minor, currency, status)
       VALUES ($1, $2, $3, $4)
       RETURNING id, merchant_id, amount_minor, currency, status, created_at, updated_at`,
      [intent.merchantId, intent.amountMinor, intent.currency, intent.status],
    );
    return new Payment(toState(row));
  }

  /**
   * Persist a state transition.
   *
   * The `AND status = $3` guard is a compare-and-set on the *previous* status, so two concurrent
   * captures cannot both write CAPTURED even if both loaded the row before either committed. The
   * aggregate rejects illegal transitions in memory; this makes the same rule hold under
   * concurrency, at the row, without taking a lock.
   */
  async updateStatus(payment: Payment, expectedPrevious: PaymentStatus): Promise<boolean> {
    const updated = await this.db.execute(
      `UPDATE payment SET status = $1, updated_at = now() WHERE id = $2 AND status = $3`,
      [payment.status, payment.id, expectedPrevious],
    );
    return updated === 1;
  }

  async find(id: string): Promise<Payment | null> {
    const row = await this.db.maybeOne<PaymentRow>(
      `SELECT id, merchant_id, amount_minor, currency, status, created_at, updated_at
       FROM payment WHERE id = $1`,
      [id],
    );
    return row ? new Payment(toState(row)) : null;
  }

  async listRecent(limit: number): Promise<Payment[]> {
    const rows = await this.db.query<PaymentRow>(
      `SELECT id, merchant_id, amount_minor, currency, status, created_at, updated_at
       FROM payment ORDER BY created_at DESC LIMIT $1`,
      [limit],
    );
    return rows.map((row) => new Payment(toState(row)));
  }
}

export function toState(row: PaymentRow): PaymentState {
  if (!isPaymentStatus(row.status)) {
    throw new Error(`payment ${row.id} has an unrecognised status '${row.status}'`);
  }
  return {
    id: row.id,
    merchantId: row.merchant_id,
    amountMinor: row.amount_minor,
    currency: row.currency,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
