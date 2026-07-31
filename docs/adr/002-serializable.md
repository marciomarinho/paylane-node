# ADR 002 — SERIALIZABLE + retry over explicit row locks (ledger)

**Status:** accepted

## Context

The ledger must never let the books drift: every journal entry balances to zero, and concurrent
postings must not interleave into an inconsistent balance. The classic approaches are pessimistic
(`SELECT ... FOR UPDATE` on the accounts involved) or optimistic (version columns, compare-and-set).

## Decision

Run ledger write transactions at `SERIALIZABLE` isolation and **retry on serialization failure**
(Postgres SQLSTATE 40001). Postgres' SSI gives us a simple mental model — transactions behave as if
they ran one at a time — without hand-maintained lock ordering across a growing set of accounts.

The declaration sits on the repository method, next to the code it governs:

```ts
@Transactional({ isolation: 'SERIALIZABLE', retryOnConflict: 4 })
async postEntry(entry: JournalEntry): Promise<JournalEntryView> { ... }
```

The balance invariant is enforced in two independent places:

1. **Domain** — `JournalEntry`'s constructor refuses to build unless Σ postings = 0, so an
   unbalanced entry cannot exist as a value in the process at all.
2. **Database** — a deferred constraint trigger re-checks the sum at commit, so no code path (not
   even a raw SQL bug written by a future maintainer) can persist an unbalanced entry.

The ledger is also append-only: `UPDATE`/`DELETE` on journal tables are rejected by trigger;
corrections are reversing entries. Balances are a view over the journal, rebuildable at any time.

## Consequences

- Under contention some transactions abort and retry (bounded loop, small backoff). Throughput is
  fine for settlement-scale write rates; a hot single account would be the thing to watch.
- No lock-ordering discipline to get wrong as the chart of accounts grows.
- Retries must be **safe**, which they are: entries are idempotent on `external_ref`, so a retried
  post cannot double-apply. That is what makes the retry loop a correctness-preserving optimisation
  rather than a source of duplicate money.
- Row locks (`FOR UPDATE`) remain the better tool if we ever need a single, provably hot account to
  serialize with minimal aborts. We would revisit then, with numbers.

## The hazard worth designing around: money is a double

Every number in this runtime is an IEEE-754 double, exact only below 2^53 — and the `pg` driver
returns `BIGINT` as a **string** for exactly that reason. A ledger that stores cents in a `BIGINT`
therefore has a precision cliff sitting directly on its read path.

Two consequences are baked into this implementation:

- A `BIGINT` type parser converts to `number` and **throws** if the value is outside the safe integer
  range, rather than silently rounding. A wrong balance is far worse than a failed request.
- `SUM(bigint)` in Postgres returns `NUMERIC`, which also arrives as a string — so
  `account_balance` casts the sum back to `BIGINT`. Without that cast, summing balances in JavaScript
  is _string concatenation_, and the trial balance reports nonsense while every individual account
  looks right. This was a real bug during the port, caught by asserting on the response type.
