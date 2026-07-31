import { Injectable } from '@nestjs/common';
import { Database } from '@paylane/platform';

export interface OutboxMessage {
  id: number;
  aggregateType: string;
  aggregateId: string;
  type: string;
  /** The event body, as stored (JSONB rendered back to text). */
  payload: string;
}

interface OutboxRow {
  id: number;
  aggregate_type: string;
  aggregate_id: string;
  type: string;
  payload: string;
}

@Injectable()
export class OutboxRepository {
  constructor(private readonly db: Database) {}

  /**
   * Append an event. Deliberately takes no transaction argument: it is called from inside the
   * `@Transactional` service method that made the domain change, and picks up that connection from
   * the async context. That is the whole transactional-outbox pattern in one line — the state change
   * and the intent to publish are the same commit, so there is no dual write to lose or invent
   * events (ADR 001).
   */
  async append(
    aggregateType: string,
    aggregateId: string,
    type: string,
    payload: object,
  ): Promise<void> {
    await this.db.execute(
      `INSERT INTO outbox (aggregate_type, aggregate_id, type, payload)
       VALUES ($1, $2, $3, CAST($4 AS jsonb))`,
      [aggregateType, aggregateId, type, JSON.stringify(payload)],
    );
  }

  /**
   * Claim a batch of unpublished rows for this poller instance.
   *
   * `FOR UPDATE SKIP LOCKED` is the part worth noticing: it means several payment-api replicas can
   * poll the same outbox concurrently and each gets a disjoint batch instead of all of them
   * publishing the same rows. The JVM single-instance version did not need it; a horizontally
   * scaled Node deployment does, and it costs one clause.
   */
  async claimUnpublished(limit: number): Promise<OutboxMessage[]> {
    const rows = await this.db.query<OutboxRow>(
      `SELECT id, aggregate_type, aggregate_id, type, payload::text AS payload
       FROM outbox
       WHERE published_at IS NULL
       ORDER BY id
       LIMIT $1
       FOR UPDATE SKIP LOCKED`,
      [limit],
    );
    return rows.map((row) => ({
      id: row.id,
      aggregateType: row.aggregate_type,
      aggregateId: row.aggregate_id,
      type: row.type,
      payload: row.payload,
    }));
  }

  async markPublished(id: number): Promise<void> {
    await this.db.execute('UPDATE outbox SET published_at = now() WHERE id = $1', [id]);
  }

  /** Backlog depth — a gauge worth alerting on, since a stuck poller stalls settlement. */
  async pendingCount(): Promise<number> {
    const row = await this.db.one<{ count: number }>(
      'SELECT count(*)::BIGINT AS count FROM outbox WHERE published_at IS NULL',
    );
    return row.count;
  }
}
