# ADR 001 — Transactional outbox over direct publish / CDC

**Status:** accepted

## Context

When a payment is captured, two things must happen: the payment row moves to `CAPTURED`, and a
`payment.captured` event reaches the settlement worker. If we publish to SNS directly from the
request handler, we have a dual write — a database commit and a broker publish with no shared
transaction. Any crash between them either loses the event (settlement never happens, a merchant is
never paid) or emits an event for a capture that rolled back (settlement for money we never took).

Neither failure is acceptable, and neither is detectable after the fact without reconciliation
against the card scheme.

## Decision

Write the event to an `outbox` table **in the same transaction** as the state change. A separate
poller reads unpublished rows, publishes them to SNS, and stamps `published_at`. The domain change
and the intent-to-publish commit atomically; publication is decoupled and retryable.

In this codebase that atomicity is expressed with one decorator:

```ts
@Transactional()
async capture(paymentId: string): Promise<PaymentView> {
  // ... state transition ...
  await this.payments.updateStatus(payment, previous);
  await this.outbox.append('payment', payment.id, EVENT_PAYMENT_CAPTURED, event);
}
```

Both writes join the same transaction because the connection travels with the async execution
context (see the `Database` service). There is no way to write one without the other.

We chose the application-level outbox over log-based CDC (e.g. Debezium) because:

- It is self-contained — no Kafka Connect, no Postgres logical replication slot to operate.
- The event payload is shaped by the domain, not reverse-engineered from a row diff.
- It shows the _pattern_ clearly; the CDC variant is an ops upgrade, not a different idea.

## Consequences

- Delivery is **at-least-once**. The poller publishes _then_ marks, so a crash between the two
  republishes on the next tick. That ordering is deliberate: mark-then-publish would make delivery
  at-most-once and silently drop the event that pays a merchant. Consumers must therefore be
  idempotent — see the settlement worker's `processed_message` dedupe.
- "Exactly-once delivery" is not available and is not attempted. Effectively-once _processing_ is,
  and it comes from the consumer's idempotency rather than from the transport.
- A poll loop adds latency (1s by default) between capture and publish. Acceptable here; tunable,
  and replaceable with `LISTEN/NOTIFY` if sub-second matters.
- The poller claims rows with `FOR UPDATE SKIP LOCKED`, so several payment-api replicas can poll the
  same table and each gets a disjoint batch instead of all of them publishing the same rows. This is
  the one place the Node port is deliberately stricter than the original single-instance JVM build.
- The `outbox` table needs periodic pruning of published rows in production.
