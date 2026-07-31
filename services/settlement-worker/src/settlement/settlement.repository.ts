import { Injectable } from '@nestjs/common';
import { Database } from '@paylane/platform';
import { type BatchStatus, type SettlementBatchView, type SettlementItem } from './settlement.dto';

interface ItemRow {
  id: number;
  payment_id: string;
  merchant_id: string;
  amount_minor: number;
  fee_minor: number;
}

interface BatchRow {
  id: number;
  merchant_id: string;
  gross_minor: number;
  fee_minor: number;
  payout_minor: number;
  status: string;
  created_at: Date;
}

@Injectable()
export class SettlementRepository {
  constructor(private readonly db: Database) {}

  /** Insert a captured payment as a pending item. Idempotent on `payment_id`. */
  async insertItem(
    paymentId: string,
    merchantId: string,
    amountMinor: number,
    feeMinor: number,
  ): Promise<boolean> {
    const inserted = await this.db.execute(
      `INSERT INTO settlement_item (payment_id, merchant_id, amount_minor, fee_minor)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (payment_id) DO NOTHING`,
      [paymentId, merchantId, amountMinor, feeMinor],
    );
    return inserted === 1;
  }

  async merchantsWithUnbatchedItems(): Promise<string[]> {
    const rows = await this.db.query<{ merchant_id: string }>(
      'SELECT DISTINCT merchant_id FROM settlement_item WHERE batch_id IS NULL',
    );
    return rows.map((row) => row.merchant_id);
  }

  /**
   * The items about to be batched for one merchant.
   *
   * `FOR UPDATE` locks them for the duration of the settling transaction, so two concurrent
   * settlement runs (the nightly cron and someone hitting the endpoint) cannot both batch the same
   * items into different payouts.
   */
  async lockUnbatchedItems(merchantId: string): Promise<SettlementItem[]> {
    const rows = await this.db.query<ItemRow>(
      `SELECT id, payment_id, merchant_id, amount_minor, fee_minor
       FROM settlement_item WHERE merchant_id = $1 AND batch_id IS NULL
       ORDER BY id
       FOR UPDATE`,
      [merchantId],
    );
    return rows.map(toItem);
  }

  async createBatch(
    merchantId: string,
    grossMinor: number,
    feeMinor: number,
    payoutMinor: number,
    status: BatchStatus,
  ): Promise<number> {
    const row = await this.db.one<{ id: number }>(
      `INSERT INTO settlement_batch (merchant_id, gross_minor, fee_minor, payout_minor, status)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [merchantId, grossMinor, feeMinor, payoutMinor, status],
    );
    return row.id;
  }

  async assignItemsToBatch(itemIds: readonly number[], batchId: number): Promise<void> {
    await this.db.execute('UPDATE settlement_item SET batch_id = $1 WHERE id = ANY($2::BIGINT[])', [
      batchId,
      itemIds,
    ]);
  }

  async listBatches(): Promise<SettlementBatchView[]> {
    const rows = await this.db.query<BatchRow>(
      `SELECT id, merchant_id, gross_minor, fee_minor, payout_minor, status, created_at
       FROM settlement_batch ORDER BY id DESC`,
    );
    return rows.map(toBatch);
  }

  async findBatch(id: number): Promise<SettlementBatchView | null> {
    const row = await this.db.maybeOne<BatchRow>(
      `SELECT id, merchant_id, gross_minor, fee_minor, payout_minor, status, created_at
       FROM settlement_batch WHERE id = $1`,
      [id],
    );
    return row ? toBatch(row) : null;
  }

  /** Items captured but not yet assigned to a payout — the settlement backlog. */
  async pendingItemCount(): Promise<number> {
    const row = await this.db.one<{ count: number }>(
      'SELECT count(*)::BIGINT AS count FROM settlement_item WHERE batch_id IS NULL',
    );
    return row.count;
  }
}

function toItem(row: ItemRow): SettlementItem {
  return {
    id: row.id,
    paymentId: row.payment_id,
    merchantId: row.merchant_id,
    amountMinor: row.amount_minor,
    feeMinor: row.fee_minor,
  };
}

function toBatch(row: BatchRow): SettlementBatchView {
  return {
    id: row.id,
    merchantId: row.merchant_id,
    grossMinor: row.gross_minor,
    feeMinor: row.fee_minor,
    payoutMinor: row.payout_minor,
    // Guaranteed by the CHECK constraint on settlement_batch.status.
    status: row.status as BatchStatus,
    createdAt: row.created_at.toISOString(),
  };
}
