import { BadRequestError } from '@paylane/platform';
import { type Posting } from './posting';

/**
 * A balanced, atomic set of postings — the only thing this ledger will persist.
 *
 * The balance invariant (Σ postings = 0) is enforced *here*, in the constructor, so an unbalanced
 * `JournalEntry` value cannot exist in the process at all: there is no window between building one
 * and validating it. It is then enforced again independently by a deferred constraint trigger in
 * Postgres, so no code path — not even raw SQL run by a future maintainer — can persist an
 * unbalanced entry. Two boundaries, one rule. See ADR 002.
 *
 * `externalRef` is the caller's idempotency key: re-posting the same ref is a no-op that returns
 * the entry recorded the first time, which is what makes the whole event path safe to redeliver.
 */
export class JournalEntry {
  readonly externalRef: string;
  readonly description: string;
  readonly postings: readonly Posting[];

  constructor(externalRef: string, description: string, postings: readonly Posting[]) {
    if (externalRef.trim() === '') {
      throw new BadRequestError('journalEntry.externalRef is required');
    }
    if (description.trim() === '') {
      throw new BadRequestError('journalEntry.description is required');
    }
    if (postings.length < 2) {
      throw new BadRequestError('a journal entry needs at least two postings');
    }

    const sum = postings.reduce((total, posting) => total + posting.amountMinor, 0);
    if (sum !== 0) {
      throw new BadRequestError(
        `journal entry does not balance: sum(postings) = ${sum} (must be 0)`,
      );
    }

    this.externalRef = externalRef;
    this.description = description;
    this.postings = Object.freeze([...postings]);
    Object.freeze(this);
  }

  /** Total value moved by this entry — the sum of the debit legs. */
  get debitTotalMinor(): number {
    return this.postings
      .filter((posting) => posting.isDebit)
      .reduce((total, posting) => total + posting.amountMinor, 0);
  }
}
