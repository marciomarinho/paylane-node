import { AsyncLocalStorage } from 'node:async_hooks';
import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import { configureMoneyTypeParsers } from '../money';
import { isSerializationFailure } from './postgres-errors';
import {
  bindTransactionRunner,
  type TransactionRunner,
  unbindTransactionRunner,
} from './transaction-runner';

export const DATABASE_OPTIONS = Symbol('DATABASE_OPTIONS');

export interface DatabaseOptions {
  connectionString: string;
  /** Resolved on every new connection, so unqualified table names land in the right schema. */
  searchPath?: string;
  maxPoolSize?: number;
  applicationName?: string;
  statementTimeoutMs?: number;
}

export type IsolationLevel = 'READ COMMITTED' | 'REPEATABLE READ' | 'SERIALIZABLE';

export interface TxOptions {
  isolation?: IsolationLevel;
  readOnly?: boolean;
  /**
   * Retry the whole transaction this many times when Postgres reports a serialization failure
   * (SQLSTATE 40001). Only safe because paylane's transactions are idempotent — see ADR 002.
   */
  retryOnConflict?: number;
}

/** What one in-flight transaction binds into the async context. */
interface TransactionContext {
  client: PoolClient;
  isolation: IsolationLevel;
}

/** Anything we can send a query to: the pool (autocommit) or a pinned transaction client. */
interface Queryable {
  query<R extends QueryResultRow>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<{ rows: R[]; rowCount: number | null }>;
}

/**
 * Pooled Postgres access with **declarative transactions**.
 *
 * The interesting part is `AsyncLocalStorage`. Spring propagates a transaction through a
 * thread-local; Node has no threads to bind to, so we bind to the async execution context
 * instead. `transaction()` pins one pooled client into that context, and every `query()` on the
 * same async stack — however deep, across as many awaits and repositories as it likes — picks that
 * client up automatically. Repositories therefore take no `client` parameter and know nothing
 * about transactions, which is what makes {@link Transactional} possible at all.
 *
 * Nesting joins the outer transaction (Spring's `PROPAGATION_REQUIRED`): a service method that is
 * itself `@Transactional` and calls two `@Transactional` repository methods still produces exactly
 * one BEGIN/COMMIT, so "the payment state change and the outbox row commit atomically" is true by
 * construction rather than by convention.
 */
@Injectable()
export class Database implements OnApplicationShutdown, TransactionRunner {
  private readonly logger = new Logger(Database.name);
  private readonly storage = new AsyncLocalStorage<TransactionContext>();
  private readonly pool: Pool;

  constructor(@Inject(DATABASE_OPTIONS) options: DatabaseOptions) {
    configureMoneyTypeParsers();
    this.pool = new Pool({
      connectionString: options.connectionString,
      max: options.maxPoolSize ?? 20,
      application_name: options.applicationName,
      options: options.searchPath ? `-c search_path=${options.searchPath}` : undefined,
      statement_timeout: options.statementTimeoutMs,
    });
    this.pool.on('error', (error) => this.logger.error(`idle client error: ${error.message}`));
    // The @Transactional decorator has no DI container to ask, so the instance registers itself.
    bindTransactionRunner(this);
  }

  /** True when the caller is already inside a transaction on this async stack. */
  get inTransaction(): boolean {
    return this.storage.getStore() !== undefined;
  }

  private get queryable(): Queryable {
    return this.storage.getStore()?.client ?? this.pool;
  }

  async query<R extends QueryResultRow>(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<R[]> {
    const result = await this.queryable.query<R>(sql, params);
    return result.rows;
  }

  /** Exactly one row expected; anything else is a programming error, not a runtime condition. */
  async one<R extends QueryResultRow>(sql: string, params: readonly unknown[] = []): Promise<R> {
    const rows = await this.query<R>(sql, params);
    const [row] = rows;
    if (row === undefined || rows.length !== 1) {
      throw new Error(`expected exactly one row, got ${rows.length}: ${sql.trim().split('\n')[0]}`);
    }
    return row;
  }

  async maybeOne<R extends QueryResultRow>(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<R | null> {
    const rows = await this.query<R>(sql, params);
    return rows[0] ?? null;
  }

  /** Run a statement for its effect; returns the number of rows it touched. */
  async execute(sql: string, params: readonly unknown[] = []): Promise<number> {
    const result = await this.queryable.query(sql, params);
    return result.rowCount ?? 0;
  }

  /**
   * Run `work` in a transaction. Joins an in-flight transaction if there is one; otherwise checks
   * out a client, BEGINs at the requested isolation, and COMMITs or ROLLBACKs around the callback.
   */
  async transaction<T>(work: () => Promise<T>, options: TxOptions = {}): Promise<T> {
    const active = this.storage.getStore();
    if (active) {
      this.assertCompatible(active, options);
      return work();
    }

    const attempts = (options.retryOnConflict ?? 0) + 1;
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.runIsolated(work, options);
      } catch (error) {
        if (attempt >= attempts || !isSerializationFailure(error)) {
          throw error;
        }
        this.logger.warn(
          `serialization conflict, retrying transaction (attempt ${attempt}/${attempts - 1})`,
        );
        await backoff(attempt);
      }
    }
  }

  private async runIsolated<T>(work: () => Promise<T>, options: TxOptions): Promise<T> {
    const isolation = options.isolation ?? 'READ COMMITTED';
    const client = await this.pool.connect();
    try {
      await client.query(
        `BEGIN ISOLATION LEVEL ${isolation}${options.readOnly === true ? ' READ ONLY' : ''}`,
      );
      const result = await this.storage.run({ client, isolation }, work);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch((rollbackError: unknown) => {
        this.logger.error(`rollback failed: ${String(rollbackError)}`);
      });
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Refuse to silently downgrade isolation. If an outer READ COMMITTED transaction calls into
   * something that demands SERIALIZABLE, the inner method does *not* get what it asked for — a
   * bug worth failing on rather than joining quietly.
   */
  private assertCompatible(active: TransactionContext, options: TxOptions): void {
    const wanted = options.isolation;
    if (wanted !== undefined && wanted !== active.isolation && wanted === 'SERIALIZABLE') {
      throw new Error(
        `cannot join a ${active.isolation} transaction from code requiring ${wanted} isolation`,
      );
    }
  }

  /**
   * Check out a raw pooled client for the duration of `work`.
   *
   * The escape hatch for things the query helpers cannot express — notably server-side cursors,
   * which the NDJSON streaming endpoints use to page through a large result set without loading it
   * into memory. Joins the current transaction's client if there is one, so a cursor opened inside a
   * transaction sees that transaction's snapshot.
   */
  async withClient<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const active = this.storage.getStore();
    if (active) {
      return work(active.client);
    }
    const client = await this.pool.connect();
    try {
      return await work(client);
    } finally {
      client.release();
    }
  }

  /** Liveness probe for the health endpoint. */
  async ping(): Promise<void> {
    await this.pool.query('SELECT 1');
  }

  async onApplicationShutdown(): Promise<void> {
    unbindTransactionRunner(this);
    await this.pool.end();
  }
}

/**
 * Exponential backoff with **full jitter**.
 *
 * The jitter is load-bearing, not decoration. Without it, N transactions that just conflicted with
 * each other all sleep for the same interval and retry in lockstep — so they conflict again, and
 * again, and exhaust the retry budget together. A ledger under a settlement burst is exactly that
 * scenario, and it is how an integration test with ten concurrent postings failed before this line
 * existed. Randomising the delay spreads the herd so each retry has a clear window.
 */
async function backoff(attempt: number): Promise<void> {
  const ceiling = Math.min(BASE_BACKOFF_MS * 2 ** (attempt - 1), MAX_BACKOFF_MS);
  const delay = Math.random() * ceiling;
  await new Promise((resolve) => setTimeout(resolve, delay));
}

const BASE_BACKOFF_MS = 20;
const MAX_BACKOFF_MS = 400;
