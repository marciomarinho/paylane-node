import { Injectable, Logger } from '@nestjs/common';
import {
  Database,
  isUniqueViolation,
  ReadOnly,
  Transactional,
  UnprocessableError,
} from '@paylane/platform';
import type { JournalEntry } from '../domain/journal-entry';
import type { AccountBalanceView, JournalEntryView, PostingView } from './ledger.dto';

interface EntryRow {
  id: number;
  external_ref: string;
  description: string;
  created_at: Date;
}

interface PostingRow {
  code: string;
  amount: number;
}

interface BalanceRow {
  code: string;
  name: string;
  type: string;
  currency: string;
  balance_minor: number;
  posting_count: number;
}

export class UnknownAccountError extends UnprocessableError {
  constructor(code: string) {
    super(`unknown account code: ${code}`);
  }
}

@Injectable()
export class LedgerRepository {
  private readonly logger = new Logger(LedgerRepository.name);

  constructor(private readonly db: Database) {}

  /**
   * Persist a balanced entry.
   *
   * Runs SERIALIZABLE so concurrent postings that read the same balances cannot interleave into an
   * inconsistent state, and asks the transaction manager to retry on SQLSTATE 40001 — Postgres SSI
   * tells us when to retry instead of us hand-maintaining a lock order across a growing chart of
   * accounts (ADR 002). Retrying is only safe because this method is idempotent on `externalRef`:
   * a replayed post returns the entry recorded the first time rather than doubling it.
   *
   * The retry budget is deliberately generous. Every posting touches the same handful of accounts, so
   * a settlement burst produces genuine SSI conflicts rather than exceptional ones — and a conflict
   * here is a *transient* condition with a correct resolution, not an error to surface to a caller.
   * The backoff is jittered (see `Database`), without which the conflicting transactions retry in
   * lockstep and exhaust the budget together.
   */
  @Transactional({ isolation: 'SERIALIZABLE', retryOnConflict: 8 })
  async postEntry(entry: JournalEntry): Promise<JournalEntryView> {
    const existing = await this.findByRef(entry.externalRef);
    if (existing) {
      this.logger.debug(`replaying journal entry ${entry.externalRef}`);
      return existing;
    }

    let entryId: number;
    try {
      const inserted = await this.db.one<{ id: number }>(
        `INSERT INTO journal_entry (external_ref, description)
         VALUES ($1, $2)
         RETURNING id`,
        [entry.externalRef, entry.description],
      );
      entryId = inserted.id;
    } catch (error) {
      // Lost a race with a concurrent post of the same ref. The winner's entry is the answer.
      if (isUniqueViolation(error)) {
        const winner = await this.findByRef(entry.externalRef);
        if (winner) {
          return winner;
        }
      }
      throw error;
    }

    for (const posting of entry.postings) {
      const accountId = await this.accountIdByCode(posting.accountCode);
      await this.db.execute(
        `INSERT INTO posting (journal_entry_id, account_id, amount_minor)
         VALUES ($1, $2, $3)`,
        [entryId, accountId, posting.amountMinor],
      );
    }

    const stored = await this.findById(entryId);
    if (!stored) {
      throw new Error(`journal entry ${entryId} vanished immediately after insert`);
    }
    return stored;
  }

  private async accountIdByCode(code: string): Promise<number> {
    const row = await this.db.maybeOne<{ id: number }>('SELECT id FROM account WHERE code = $1', [
      code,
    ]);
    if (!row) {
      throw new UnknownAccountError(code);
    }
    return row.id;
  }

  @ReadOnly()
  async findByRef(externalRef: string): Promise<JournalEntryView | null> {
    const row = await this.db.maybeOne<{ id: number }>(
      'SELECT id FROM journal_entry WHERE external_ref = $1',
      [externalRef],
    );
    return row ? this.findById(row.id) : null;
  }

  @ReadOnly()
  async findById(id: number): Promise<JournalEntryView | null> {
    const header = await this.db.maybeOne<EntryRow>(
      `SELECT id, external_ref, description, created_at
       FROM journal_entry WHERE id = $1`,
      [id],
    );
    if (!header) {
      return null;
    }

    const postings = await this.db.query<PostingRow>(
      `SELECT a.code AS code, p.amount_minor AS amount
       FROM posting p JOIN account a ON a.id = p.account_id
       WHERE p.journal_entry_id = $1
       ORDER BY p.id`,
      [id],
    );

    return {
      id: header.id,
      externalRef: header.external_ref,
      description: header.description,
      createdAt: header.created_at.toISOString(),
      postings: postings.map(toPostingView),
    };
  }

  /**
   * The tail of the journal, newest first — what an operator reads to see what just moved.
   *
   * One query with an aggregated `json_agg` for the legs rather than N+1 round trips, ordered inside
   * the aggregate so a leg's position in the entry is preserved.
   */
  @ReadOnly()
  async recentEntries(limit: number): Promise<JournalEntryView[]> {
    const rows = await this.db.query<EntryRow & { postings: PostingRow[] }>(
      `SELECT e.id,
              e.external_ref,
              e.description,
              e.created_at,
              COALESCE(
                json_agg(json_build_object('code', a.code, 'amount', p.amount_minor)
                         ORDER BY p.id) FILTER (WHERE p.id IS NOT NULL),
                '[]'
              ) AS postings
       FROM journal_entry e
       LEFT JOIN posting p ON p.journal_entry_id = e.id
       LEFT JOIN account a ON a.id = p.account_id
       GROUP BY e.id, e.external_ref, e.description, e.created_at
       ORDER BY e.id DESC
       LIMIT $1`,
      [limit],
    );

    return rows.map((row) => ({
      id: row.id,
      externalRef: row.external_ref,
      description: row.description,
      createdAt: row.created_at.toISOString(),
      postings: row.postings.map(toPostingView),
    }));
  }

  @ReadOnly()
  async balances(): Promise<AccountBalanceView[]> {
    const rows = await this.db.query<BalanceRow>(
      `SELECT code, name, type, currency, balance_minor, posting_count
       FROM account_balance ORDER BY code`,
    );
    return rows.map(toBalanceView);
  }

  @ReadOnly()
  async balance(code: string): Promise<AccountBalanceView | null> {
    const row = await this.db.maybeOne<BalanceRow>(
      `SELECT code, name, type, currency, balance_minor, posting_count
       FROM account_balance WHERE code = $1`,
      [code],
    );
    return row ? toBalanceView(row) : null;
  }
}

function toPostingView(row: PostingRow): PostingView {
  return { accountCode: row.code, amountMinor: row.amount };
}

function toBalanceView(row: BalanceRow): AccountBalanceView {
  return {
    code: row.code,
    name: row.name,
    // The CHECK constraint on `account.type` is what makes this cast safe.
    type: row.type as AccountBalanceView['type'],
    currency: row.currency,
    balanceMinor: row.balance_minor,
    postingCount: row.posting_count,
  };
}
