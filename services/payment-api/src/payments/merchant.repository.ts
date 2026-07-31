import { Injectable } from '@nestjs/common';
import { Database } from '@paylane/platform';
import type { Merchant, MerchantStatus } from '../domain/merchant';

interface MerchantRow {
  id: string;
  name: string;
  settlement_account: string;
  status: string;
  created_at: Date;
}

@Injectable()
export class MerchantRepository {
  constructor(private readonly db: Database) {}

  async insert(name: string, settlementAccount: string): Promise<Merchant> {
    const row = await this.db.one<MerchantRow>(
      `INSERT INTO merchant (name, settlement_account)
       VALUES ($1, $2)
       RETURNING id, name, settlement_account, status, created_at`,
      [name, settlementAccount],
    );
    return toMerchant(row);
  }

  async find(id: string): Promise<Merchant | null> {
    const row = await this.db.maybeOne<MerchantRow>(
      `SELECT id, name, settlement_account, status, created_at FROM merchant WHERE id = $1`,
      [id],
    );
    return row ? toMerchant(row) : null;
  }

  async exists(id: string): Promise<boolean> {
    const row = await this.db.maybeOne<{ one: number }>(
      'SELECT 1 AS one FROM merchant WHERE id = $1',
      [id],
    );
    return row !== null;
  }

  async listAll(): Promise<Merchant[]> {
    const rows = await this.db.query<MerchantRow>(
      `SELECT id, name, settlement_account, status, created_at FROM merchant ORDER BY created_at`,
    );
    return rows.map(toMerchant);
  }
}

function toMerchant(row: MerchantRow): Merchant {
  return {
    id: row.id,
    name: row.name,
    settlementAccount: row.settlement_account,
    // Guaranteed by the CHECK constraint on merchant.status.
    status: row.status as MerchantStatus,
    createdAt: row.created_at,
  };
}
