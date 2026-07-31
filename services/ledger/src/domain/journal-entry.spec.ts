import { JournalEntry } from './journal-entry';
import { Posting } from './posting';

describe('Posting', () => {
  it('accepts a signed non-zero amount', () => {
    expect(new Posting('cash', 100).amountMinor).toBe(100);
    expect(new Posting('cash', -100).isDebit).toBe(false);
    expect(new Posting('cash', 100).isDebit).toBe(true);
  });

  it('rejects a zero amount, which would let an entry balance vacuously', () => {
    expect(() => new Posting('cash', 0)).toThrow(/non-zero/);
  });

  it('rejects a fractional amount', () => {
    expect(() => new Posting('cash', 10.5)).toThrow(/exact integer/);
  });

  it('rejects a blank account code', () => {
    expect(() => new Posting('   ', 100)).toThrow(/accountCode is required/);
  });

  it('is immutable once constructed', () => {
    const posting = new Posting('cash', 100);
    expect(() => {
      (posting as { amountMinor: number }).amountMinor = 999;
    }).toThrow();
  });
});

describe('JournalEntry', () => {
  const legs = (...amounts: number[]): Posting[] =>
    amounts.map((amount, index) => new Posting(`account_${String(index)}`, amount));

  it('constructs when the postings sum to zero', () => {
    const entry = new JournalEntry('capture:1', 'capture', legs(12_000, -11_622, -378));
    expect(entry.postings).toHaveLength(3);
    expect(entry.externalRef).toBe('capture:1');
  });

  /**
   * The core invariant. An unbalanced `JournalEntry` cannot exist as a value in the process — there
   * is no window between building one and validating it.
   */
  it('refuses to exist when the postings do not sum to zero', () => {
    expect(() => new JournalEntry('bad:1', 'unbalanced', legs(100, -99))).toThrow(
      /does not balance: sum\(postings\) = 1/,
    );
  });

  it('refuses a single-leg entry', () => {
    expect(() => new JournalEntry('bad:2', 'one leg', legs(0))).toThrow();
    expect(() => new JournalEntry('bad:3', 'one leg', [new Posting('cash', 100)])).toThrow(
      /at least two postings/,
    );
  });

  it('requires an external ref, because that is the idempotency key', () => {
    expect(() => new JournalEntry('', 'capture', legs(100, -100))).toThrow(
      /externalRef is required/,
    );
    expect(() => new JournalEntry('  ', 'capture', legs(100, -100))).toThrow(
      /externalRef is required/,
    );
  });

  it('requires a description', () => {
    expect(() => new JournalEntry('ref:1', '', legs(100, -100))).toThrow(/description is required/);
  });

  it('reports the value moved as the sum of the debit legs', () => {
    const entry = new JournalEntry('capture:2', 'capture', legs(12_000, -11_622, -378));
    expect(entry.debitTotalMinor).toBe(12_000);
  });

  it('copies its postings, so a caller cannot unbalance it afterwards', () => {
    const postings = legs(100, -100);
    const entry = new JournalEntry('ref:2', 'capture', postings);
    postings.push(new Posting('cash', 500));
    expect(entry.postings).toHaveLength(2);
  });

  it('balances a large entry exactly, with no floating-point drift', () => {
    const entry = new JournalEntry('big:1', 'big', [
      new Posting('a', 999_999_999),
      new Posting('b', -999_999_998),
      new Posting('c', -1),
    ]);
    expect(entry.postings.reduce((sum, posting) => sum + posting.amountMinor, 0)).toBe(0);
  });
});
