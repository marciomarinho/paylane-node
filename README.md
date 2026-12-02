<div align="center">

# paylane‑node

**A payments platform you can run end‑to‑end on a laptop.**

Idempotent writes · transactional outbox · effectively‑once consumption · double‑entry ledger · settlement reconciliation

[![repo](https://img.shields.io/badge/GitHub-marciomarinho%2Fpaylane--node-181717?style=flat-square&logo=github&logoColor=white)](https://github.com/marciomarinho/paylane-node)
[![last commit](https://img.shields.io/github/last-commit/marciomarinho/paylane-node?style=flat-square&logo=git&logoColor=white&color=6e5494)](https://github.com/marciomarinho/paylane-node/commits/main)
[![top language](https://img.shields.io/github/languages/top/marciomarinho/paylane-node?style=flat-square&logo=typescript&logoColor=white&color=3178c6)](https://github.com/marciomarinho/paylane-node)
[![code size](https://img.shields.io/github/languages/code-size/marciomarinho/paylane-node?style=flat-square&color=555555)](https://github.com/marciomarinho/paylane-node)

[![CI](https://img.shields.io/badge/CI-GitLab%20·%206%20stages-fc6d26?style=flat-square&logo=gitlab&logoColor=white)](https://github.com/marciomarinho/paylane-node/blob/main/.gitlab-ci.yml)
[![coverage](https://img.shields.io/badge/domain%20%2B%20service%20coverage-92.8%25-3ddc97?style=flat-square)](https://github.com/marciomarinho/paylane-node#-testing)
[![tests](https://img.shields.io/badge/tests-156%20unit%20·%2055%20integration%20·%2015%20e2e-4cc9e0?style=flat-square)](https://github.com/marciomarinho/paylane-node#-testing)
[![node](https://img.shields.io/badge/Node-24%20LTS-339933?style=flat-square&logo=node.js&logoColor=white)](https://github.com/marciomarinho/paylane-node/blob/main/package.json)
[![nestjs](https://img.shields.io/badge/NestJS-12-e0234e?style=flat-square&logo=nestjs&logoColor=white)](https://github.com/marciomarinho/paylane-node/blob/main/package.json)
[![typescript](https://img.shields.io/badge/TypeScript-strict%20·%20zero%20any-3178c6?style=flat-square&logo=typescript&logoColor=white)](https://github.com/marciomarinho/paylane-node/blob/main/tsconfig.base.json)
[![playwright](https://img.shields.io/badge/Playwright-E2E-2ead33?style=flat-square&logo=playwright&logoColor=white)](https://github.com/marciomarinho/paylane-node/tree/main/e2e)
[![otel](https://img.shields.io/badge/OpenTelemetry-Tempo-425cc7?style=flat-square&logo=opentelemetry&logoColor=white)](https://github.com/marciomarinho/paylane-node#-observability)

</div>

A card payment is taken, an event flows over SNS/SQS to a back‑office worker, the worker batches it
into a merchant settlement, and a strict double‑entry ledger records every cent — **with the books
always netting to zero.**

Everything below is real and running. The screenshots are of this system, the benchmark numbers came
out of `bench/run.sh`, and `./scripts/demo.sh` **exits non‑zero if the ledger does not balance**.

![The paylane merchant-ops dashboard: a money-flow rail showing money in, platform fees and paid out; per-payment state-machine tracks; a live outbox to SNS to SQS to worker event feed streamed over Server-Sent Events; settlement batches with their reconciliation equation; the double-entry trial balance; and live guarantee counters read from Prometheus](docs/dashboard.png)

<div align="center"><sub><b>The dashboard is live and nothing on it is fabricated.</b> The event feed is a real SSE stream from two services; the counters are scraped from the same <code>/metrics</code> Prometheus reads.</sub></div>

---

## Contents

|                                                                                                           |                                                                                                                               |
| --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| [Why this exists](#-why-this-exists) · [The system](#-the-system) · [Run it](#-run-it-in-90-seconds)      | [The five guarantees](#-the-five-guarantees) · [Dashboard](#-the-dashboard) · [API‑first](#-api-first-by-construction)        |
| [Testing](#-testing) · [Bugs it caught](#six-bugs-these-suites-caught) · [Observability](#-observability) | [Benchmark](#-benchmark-one-application-two-http-adapters) · [CI/CD](#-cicd) · [Implementation notes](#-implementation-notes) |
| [Repo layout](#-repo-layout) · [Data model](#-data-model) · [Decisions (ADRs)](#-design-decisions)        | [What's next](#-what-id-do-next-at-production-scale)                                                                          |

---

## 🎯 Why this exists

Payments systems fail in specific, expensive ways: a retried request charges twice, a lost event
means a merchant is never paid, a rounding error means the books do not balance and nobody can say
why. Those failure modes are well understood, and so are the patterns that prevent them.

**This repository implements them for real, and proves each one with a test that fails if it stops
holding.** Not a tutorial and not a skeleton — a system where you can take a payment, watch the event
cross a real queue, settle it, and check that the ledger nets to zero.

<table>
<tr><th align="left">The guarantees it holds</th><th align="left">The engineering that earns them</th></tr>
<tr valign="top"><td>

- A retry never charges twice, whatever the network did
- An event is never lost, and never invented
- A redelivered message is a no‑op, not a second payout
- Every journal entry balances, at two independent boundaries
- A batch that cannot be explained is parked, not paid
- Money is exact — integer minor units, everywhere

</td><td>

- `@Transactional` on `AsyncLocalStorage`, so the key and the effect share one COMMIT
- A transactional outbox, publishing before it marks
- A dedupe that rolls back with the writes it guards
- A domain invariant plus a deferred Postgres trigger
- Reconciliation that re‑derives every fee it was given
- A `BIGINT` parser that throws rather than lose a cent

</td></tr>
</table>

<sub>The reasoning behind each is in the <a href="#-design-decisions">ADRs</a>; the implementation
details worth reading are in <a href="#-implementation-notes">Implementation notes</a>.</sub>

**At a glance**

|               |                                                                                                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Backend**   | NestJS 12 on Node 24 LTS — modules, constructor DI, decorators; one shared platform workspace                                                           |
| **Language**  | TypeScript strict, plus `noUncheckedIndexedAccess` / `noImplicitReturns`; **zero `any`** in ~5,500 lines of hand‑written service code, enforced by lint |
| **Frontend**  | Next.js 16 + React 19; typed client generated from the services' OpenAPI specs; real‑time SSE dashboard                                                 |
| **Data**      | Postgres ×2 · SQL migrations · SERIALIZABLE + jittered retry · deferred constraint triggers                                                             |
| **Messaging** | SNS → SQS → DLQ on LocalStack, W3C trace context across the async hop                                                                                   |
| **Tests**     | Jest (unit + Testcontainers) · fast‑check property tests · Playwright E2E · k6 benchmark                                                                |
| **Ops**       | GitLab CI (6 stages) · OpenTelemetry → Tempo · Prometheus → Grafana · one‑command Docker stack                                                          |

---

## 🏗 The system

```mermaid
flowchart TB
    client(["client / merchant app"]):::ext

    pa["<b>payment-api</b><br/>NestJS · express or fastify<br/>Idempotency-Key on every write<br/>CREATED → AUTHORIZED → CAPTURED"]:::svc
    pgp[("<b>Postgres · payment</b><br/>merchant · payment<br/>idempotency_key · outbox")]:::infra
    sns(["<b>SNS</b><br/>payment-events"]):::bus
    sqs(["<b>SQS</b><br/>settlement-queue"]):::bus
    dlq(["<b>DLQ</b><br/>poison messages"]):::bad
    sw["<b>settlement-worker</b><br/>NestJS · SQS long-poll<br/>dedupe · batch per merchant<br/>reconcile Σpayments − fees = payout"]:::svc
    pgs[("<b>Postgres · settlement</b><br/>processed_message<br/>settlement_item · settlement_batch")]:::infra
    lg["<b>ledger</b><br/>NestJS · SERIALIZABLE<br/>double-entry · append-only<br/>balances derived from the journal"]:::svc
    pgl[("<b>Postgres · ledger</b><br/>account · journal_entry · posting")]:::infra
    dash["<b>merchant-dashboard</b><br/>Next.js · React<br/>typed OpenAPI client · live SSE"]:::ui

    client -->|"POST /payments · /capture"| pa
    pa ==>|"payment row + outbox row<br/><b>ONE transaction</b>"| pgp
    pgp -.->|"outbox poller · 1s<br/>FOR UPDATE SKIP LOCKED"| sns
    sns -->|"raw delivery<br/>keeps traceparent"| sqs
    sqs ==>|"at-least-once"| sw
    sqs -.->|"after 3 receives"| dlq
    sw ==> pgs
    sw ==>|"HTTP · idempotent on externalRef"| lg
    lg ==> pgl
    pa -.->|"SSE /events"| dash
    sw -.->|"SSE /events"| dash
    lg -.->|"typed reads"| dash

    classDef ext fill:#e8eef7,stroke:#4a6fa5,color:#1a2a3a;
    classDef svc fill:#eef4ec,stroke:#4a8a5a,color:#16301f;
    classDef infra fill:#f2ecdc,stroke:#a5894a,color:#3a2f1a;
    classDef bus fill:#e6f3f7,stroke:#3f8ea8,color:#12303a;
    classDef bad fill:#fbeaec,stroke:#b3555f,color:#3a1a1e;
    classDef ui fill:#f0e8f7,stroke:#8a5aa5,color:#2a1a3a;
```

Three services, an event backbone and a UI. Everything runs locally: two Postgres instances and
LocalStack in Docker, no cloud account required.

| Service                | Owns                                           | Interesting because                                                                                                       |
| ---------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| **payment-api**        | Merchants, the payment lifecycle, the outbox   | Idempotency is atomic with the effect; the state machine lives in the aggregate; also serves the NDJSON streaming exhibit |
| **settlement-worker**  | Dedupe, batching, reconciliation, payouts      | Turns at‑least‑once delivery into effectively‑once processing; parks a batch it cannot explain                            |
| **ledger**             | The double‑entry journal and chart of accounts | Balance invariant enforced in the domain **and** by a deferred DB trigger; append‑only; balances are derived              |
| **merchant-dashboard** | The read‑only ops view                         | Typed client generated from the OpenAPI specs; the event feed is a real SSE stream                                        |

### A request, layer by layer

`@paylane/platform` is a workspace package carrying the cross‑cutting concerns, so a service module
contains domain code and almost nothing else.

```mermaid
flowchart LR
    req(["HTTP request"]) --> pipe["<b>ValidationPipe</b><br/>whitelist · forbidNonWhitelisted<br/>DTO decorators = the OpenAPI spec"]:::plat
    pipe --> mw["<b>SchemeDelayMiddleware</b><br/>simulates a slow acquirer"]:::plat
    mw --> ctl["<b>Controller</b><br/>fingerprints the request"]:::app
    ctl --> idem["<b>IdempotencyService</b><br/>@Transactional"]:::app
    idem --> svc["<b>Domain service</b><br/>joins the same transaction"]:::app
    svc --> agg["<b>Aggregate</b><br/>refuses illegal transitions"]:::dom
    svc --> repo["<b>Repositories</b><br/>no client parameter —<br/>AsyncLocalStorage carries it"]:::app
    repo --> pg[("Postgres<br/>one COMMIT")]:::infra
    svc -. "throws" .-> filt["<b>ProblemDetailsFilter</b><br/>RFC 7807 problem+json"]:::plat
    svc -. "emits" .-> bus["<b>EventBus</b> → SSE"]:::plat
    ctl -. "timed by" .-> met["<b>MetricsInterceptor</b><br/>→ /metrics"]:::plat

    classDef plat fill:#eef0fb,stroke:#5a63d8,color:#1b1f4a;
    classDef app fill:#eef4ec,stroke:#4a8a5a,color:#16301f;
    classDef dom fill:#f7f0e8,stroke:#a5764a,color:#3a2a1a;
    classDef infra fill:#f2ecdc,stroke:#a5894a,color:#3a2f1a;
```

---

## 🚀 Run it in 90 seconds

Requires Docker (with Compose), plus `curl` and `node` for the scripts.

```bash
docker compose up --build     # Postgres ×2, LocalStack, 3 services, dashboard, Tempo/Prometheus/Grafana
./scripts/demo.sh             # onboard a merchant, take 3 payments, settle, prove the books balance
open http://localhost:3000    # the merchant-ops dashboard
```

<details>
<summary><b>What <code>demo.sh</code> actually does</b> — click to expand</summary>

```
1. Onboard a merchant
2. Take three payments (create → authorize → capture)     12000 + 5000 + 8000 = 25000 minor units
3. Idempotency: replay 'pay-12000' with the same key      → same payment id, no new charge
3b. Same key, a different amount                          → HTTP 409 (expected 409)
4. Wait for the worker to consume payment.captured        → scheme_receivable = 25000
5. Run settlement (batch per merchant, reconcile, pay out)
     gross 25000 − fees 815 = payout 24185 · SETTLED
6. Ledger trial balance
     scheme_receivable   25000
     merchant_payable        0    ← liability discharged by the payout
     platform_fees        -815
     cash               -24185
   sum of all account balances = 0  (must be 0) · balanced=true
```

It **exits non‑zero if the total is not zero**, which is why CI runs it as a gate rather than a demo.

</details>

Then the two failure‑path exhibits:

```bash
./scripts/poison.sh        # a malformed message → redriven to the DLQ after 3 receives
./scripts/backpressure.sh  # stream 5,000,000 rows slowly → memory stays flat
```

| Service           | URL                        |     | Observability | URL                   |
| ----------------- | -------------------------- | --- | ------------- | --------------------- |
| Dashboard         | http://localhost:3000      |     | Grafana       | http://localhost:3300 |
| payment-api       | http://localhost:8081/docs |     | Tempo         | http://localhost:3200 |
| ledger            | http://localhost:8082/docs |     | Prometheus    | http://localhost:9090 |
| settlement-worker | http://localhost:8083/docs |     | LocalStack    | http://localhost:4566 |

<sub>Set <code>DASHBOARD_PORT</code> if <code>:3000</code> is taken. Every service exposes
<code>/health</code>, <code>/health/live</code>, <code>/health/ready</code>, <code>/metrics</code>,
<code>/events</code> (SSE), <code>/docs</code> and <code>/openapi.json</code>.</sub>

### Local development

Requires Node 24 (pinned in `.nvmrc`, so `nvm use` picks it up). The unit tests need Node ≥ 24.9:
NestJS 12 ships ESM-only, and Jest loads it through Node's `require(esm)`.

```bash
npm install
npm run build        # @paylane/platform first, then the services
npm test             # 156 unit tests — no Docker required
npm run test:int     # 55 Testcontainers integration tests — needs a Docker daemon
npm run test:e2e     # 15 Playwright tests — needs `docker compose up -d`
npm run lint         # type-checked ESLint, no-explicit-any
npm run openapi      # regenerate openapi/*.json from the controllers' decorators
npm run test:cov     # coverage, aggregated across workspaces
```

---

## 🔐 The five guarantees

This is the part that carries the domain weight. Each guarantee is a property of the design rather
than a check someone remembered to write — and each has tests that fail if it stops holding.

### 1 · Idempotency is atomic with the effect

The `Idempotency-Key` row and the payment state change **commit in one transaction**. That is the
whole guarantee: a committed key always carries the exact response the caller first received, because
there is no instant at which the effect exists without its recorded response, or the reverse.

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant A as payment-api
    participant DB as Postgres

    rect rgb(238, 244, 236)
    Note over C,DB: 1. Fresh key — do the work
    C->>A: POST /payments · Idempotency-Key p1
    A->>DB: BEGIN
    A->>DB: INSERT idempotency_key ON CONFLICT DO NOTHING
    DB-->>A: 1 row claimed
    A->>DB: INSERT payment · UPDATE status to AUTHORIZED
    A->>DB: UPDATE idempotency_key SET response_body
    A->>DB: COMMIT
    A-->>C: 201 Created
    end

    rect rgb(240, 232, 247)
    Note over C,DB: 2. Same key, same body — replay, never re-run
    C->>A: POST /payments · Idempotency-Key p1
    A->>DB: INSERT ON CONFLICT DO NOTHING
    DB-->>A: 0 rows — already claimed
    A->>DB: SELECT fingerprint, response_body
    A-->>C: 201 Created (the stored response)
    end

    rect rgb(251, 234, 236)
    Note over C,DB: 3. Same key, different body — refuse
    C->>A: POST /payments · Idempotency-Key p1 · amountMinor 999999
    A->>DB: SELECT fingerprint
    Note right of A: mismatch — the client thinks<br/>it is retrying, but is not
    A-->>C: 409 Conflict · problem+json
    end
```

A key reused with a _different_ body is a `409`, never a silent overwrite — silently accepting it
could move a different amount of money. The fingerprint is length‑delimited SHA‑256, so `('a','bc')`
and `('ab','c')` cannot collide into the same digest.

### 2 · Transactional outbox — no dual write

Publishing to SNS from the request handler would be a dual write: a database commit and a broker
publish with no shared transaction. A crash between them either loses the event (a merchant is never
paid) or emits an event for a capture that rolled back (settlement for money never taken).

```ts
@Transactional()                     // ← the payment row and the outbox row are one COMMIT
async capture(paymentId: string): Promise<PaymentView> {
  const payment = await this.payments.find(paymentId);
  payment.capture();                                                    // aggregate refuses illegal moves
  const applied = await this.payments.updateStatus(payment, previous);  // compare-and-set
  if (!applied) throw new ConflictError('changed concurrently');
  await this.outbox.append('payment', payment.id, EVENT_PAYMENT_CAPTURED, event);
}
```

The poller **publishes then marks**, which makes delivery at‑least‑once. That ordering is chosen, not
accidental: mark‑then‑publish would make it at‑most‑once and silently drop the event that pays a
merchant. See [ADR 001](docs/adr/001-outbox.md).

### 3 · Effectively‑once processing

"Exactly‑once delivery" is a myth. Effectively‑once _processing_ is achievable, and it comes from the
consumer's idempotency rather than from the transport.

```mermaid
sequenceDiagram
    autonumber
    participant P as outbox poller
    participant SNS
    participant SQS
    participant W as settlement-worker
    participant L as ledger

    P->>SNS: publish payment.captured + traceparent
    P->>P: UPDATE outbox SET published_at
    SNS->>SQS: raw delivery (attributes preserved)
    SQS->>W: receive (long poll 20s)

    rect rgb(238, 244, 236)
    Note over W,L: One transaction, every step idempotent
    W->>W: BEGIN
    W->>W: INSERT processed_message ON CONFLICT DO NOTHING
    W->>W: INSERT settlement_item ON CONFLICT (payment_id) DO NOTHING
    W->>L: POST /journal-entries · externalRef capture:id
    L-->>W: 201
    W->>W: COMMIT
    end
    W->>SQS: DeleteMessage — only now

    rect rgb(240, 232, 247)
    Note over SQS,W: Redelivery — visibility timeout expired
    SQS->>W: receive (same message)
    W->>W: INSERT processed_message returns 0 rows
    Note right of W: dedupe HIT — no item, no ledger post
    W->>SQS: DeleteMessage
    end

    rect rgb(251, 234, 236)
    Note over SQS,L: Ledger unavailable
    SQS->>W: receive
    W->>L: POST /journal-entries
    L--xW: 503
    Note right of W: ROLLBACK — including the dedupe marker,<br/>so the retry is not swallowed.<br/>NOT deleted, so redelivery then DLQ
    end
```

The message is deleted **only** after it is processed. Anything that throws is left on the queue, so
SQS redelivers and — past `maxReceiveCount` — redrives to the DLQ. `scripts/poison.sh` walks a
malformed message down exactly this path and fails if it does not land there.

### 4 · Double‑entry, enforced twice

Every journal entry balances to zero, checked in the domain **and** again by a deferred Postgres
constraint trigger. An unbalanced `JournalEntry` cannot exist as a value in the process, and no code
path — not even raw SQL written by a future maintainer — can persist one.

```mermaid
flowchart LR
    subgraph cap["Capture · A$120.00, fee A$3.78"]
      direction LR
      c1["<b>scheme_receivable</b><br/>ASSET<br/>+12000 debit"]:::dr
      c2["<b>merchant_payable</b><br/>LIABILITY<br/>−11622 credit"]:::cr
      c3["<b>platform_fees</b><br/>REVENUE<br/>−378 credit"]:::cr
      c1 -.->|"Σ = 0"| c2 -.-> c3
    end

    subgraph pay["Payout · settlement batch"]
      direction LR
      p1["<b>merchant_payable</b><br/>+11622 debit<br/>liability discharged"]:::dr
      p2["<b>cash</b><br/>ASSET<br/>−11622 credit"]:::cr
      p1 -.->|"Σ = 0"| p2
    end

    cap ==> pay ==> tb
    tb["<b>Trial balance</b><br/>Σ all account balances = 0<br/><i>money is only moved, never created</i>"]:::ok

    classDef dr fill:#e6f3f7,stroke:#3f8ea8,color:#12303a;
    classDef cr fill:#f7f2e0,stroke:#a5894a,color:#3a2f1a;
    classDef ok fill:#e8f7ee,stroke:#3a8a5a,color:#12301f;
```

Balances are a **view** over the journal, rebuildable at any time — never stored mutable state. The
journal is append‑only: `UPDATE` / `DELETE` are rejected by trigger, and corrections are reversing
entries. `GET /trial-balance` exposes the invariant so it can be checked from outside at any time.

> A `fast-check` property test asserts that for **any** random sequence of captures and payouts, every
> entry balances and the accounts net to zero — including the awkward tail, like a 31c payment whose
> fee consumes it exactly.

### 5 · Reconciliation stops money it cannot explain

```mermaid
flowchart TB
    start(["settlement run"]) --> lock["lock this merchant's unbatched items<br/>FOR UPDATE"]
    lock --> sums["gross = Σ amounts<br/>fees = Σ recorded fees<br/>payout = gross − fees"]
    sums --> c1{"gross − fees = payout?"}
    c1 -->|no| susp
    c1 -->|yes| c2{"every recorded fee =<br/>FeePolicy.feeFor(amount)?"}
    c2 -->|no| susp["<b>SUSPENDED</b><br/>parked for review<br/>no cash moves"]:::bad
    c2 -->|yes| c3{"payout > 0?"}
    c3 -->|no| settled["<b>SETTLED</b><br/>fees consumed the batch —<br/>correct, nothing to pay"]:::ok
    c3 -->|yes| pay["post payout to the ledger"]:::ok
    pay --> settled2["<b>SETTLED</b> · paid out"]:::ok

    classDef ok fill:#e8f7ee,stroke:#3a8a5a,color:#12301f;
    classDef bad fill:#fdf3e0,stroke:#a5804a,color:#3a2c1a;
```

The second check is the one that earns its keep: the first is arithmetic that cannot fail, the second
catches a fee written by a version of the code that computed it differently. The system would rather
stop and be asked about **A$0.01** than move an amount nobody can account for.

### The state machine that makes a double charge impossible

```mermaid
stateDiagram-v2
    direction LR
    [*] --> CREATED
    CREATED --> AUTHORIZED: authorize()
    CREATED --> FAILED: fail()
    AUTHORIZED --> CAPTURED: capture()
    AUTHORIZED --> FAILED: fail()
    CAPTURED --> SETTLED: settle()
    SETTLED --> [*]
    FAILED --> [*]
```

The table above is the whole rule, and `CAPTURED → CAPTURED` is not in it — so a second capture with a
_different_ idempotency key is a `409` from the aggregate rather than a check someone remembered to
write. `SETTLED` and `FAILED` are terminal: money does not un‑move.

Two guards, two levels. The aggregate owns its transitions, and a conditional
`UPDATE … WHERE status = $previous` makes the same rule hold under genuine concurrency without taking a
lock. The integration suite fires five concurrent captures at one payment and asserts exactly one
outbox event exists afterwards.

---

## 📊 The dashboard

The original's event feed was simulated in the browser. Node makes the real thing cheap, so this one
is not.

```mermaid
flowchart LR
    pa["payment-api<br/><b>EventBus</b> → GET /events"]:::svc
    sw["settlement-worker<br/><b>EventBus</b> → GET /events"]:::svc
    proxy["<b>/api/events/[service]</b><br/>streams the upstream body through;<br/>cancel() → AbortController"]:::plat
    snap["<b>/api/snapshot</b><br/>typed OpenAPI reads +<br/>/metrics counters"]:::plat
    browser["<b>Browser</b><br/>2× EventSource, merged into<br/>one chronological feed"]:::ui

    pa -->|"text/event-stream"| proxy
    sw -->|"text/event-stream"| proxy
    proxy -->|"one origin · no CORS"| browser
    browser -.->|"an event arrived —<br/>re-read, debounced and floored"| snap
    snap --> browser

    classDef svc fill:#eef4ec,stroke:#4a8a5a,color:#16301f;
    classDef plat fill:#eef0fb,stroke:#5a63d8,color:#1b1f4a;
    classDef ui fill:#f0e8f7,stroke:#8a5aa5,color:#2a1a3a;
```

Three things worth noting:

- **The feed is the system.** You watch the real `idem → outbox → sns → sqs → worker → settle` path as
  it happens, with two services' streams merged. SSE rather than WebSockets because the traffic is
  strictly one‑way and `EventSource` reconnects on its own.
- **Pushed, not polled.** The aggregate panels are pulled, but _triggered by_ those events (debounced
  400ms, floored at 1.5s), so the view updates within a few hundred milliseconds of money moving and is
  idle when the system is.
- **No seeded data.** An empty stack renders an empty dashboard with a hint to run `demo.sh`. A demo
  that invents plausible numbers is indistinguishable from one that is broken.

The **"Guarantees, live"** panel reads `paylane_domain_events_total` from the same `/metrics` endpoint
Prometheus scrapes — replays served, redeliveries deduped, batches parked — so the dashboard and the
alerting cannot disagree about whether a guarantee held.

---

## 📜 API-first by construction

The DTO decorators **are** the specification. One declaration drives runtime validation, the published
contract, and the frontend's types.

```mermaid
flowchart LR
    dto["<b>DTO class</b><br/>@ApiProperty + class-validator"]:::app
    dto --> val["runtime validation<br/><i>whitelist · forbidNonWhitelisted</i>"]:::plat
    dto --> gen["<b>npm run openapi</b><br/>→ openapi/*.json"]:::plat
    gen --> ui2["/docs + /openapi.json"]:::plat
    gen --> tc["<b>npm run gen:api</b><br/>→ dashboard typed client"]:::ui
    gen --> ci{"CI: committed specs<br/>still current?"}:::gate
    ci -->|"stale"| fail["pipeline fails"]:::bad
    ci -->|"current"| pass["pass"]:::ok

    classDef app fill:#eef4ec,stroke:#4a8a5a,color:#16301f;
    classDef plat fill:#eef0fb,stroke:#5a63d8,color:#1b1f4a;
    classDef ui fill:#f0e8f7,stroke:#8a5aa5,color:#2a1a3a;
    classDef gate fill:#f7f2e0,stroke:#a5894a,color:#3a2f1a;
    classDef ok fill:#e8f7ee,stroke:#3a8a5a,color:#12301f;
    classDef bad fill:#fbeaec,stroke:#b3555f,color:#3a1a1e;
```

![Swagger UI for the payment-api, generated from the NestJS controller decorators: the payments tag listing POST /merchants, GET /merchants, POST /payments, GET /payments and POST /payments/{id}/capture, with the capture endpoint expanded to show the required Idempotency-Key header documented inline](docs/openapi.png)

A contract change that skips `npm run openapi` **fails the pipeline** rather than surfacing later as a
broken frontend — the `openapi-current` job regenerates both the specs and the generated client and
fails on any diff.

---

## 🧪 Testing

```mermaid
flowchart TB
    e2e["<b>Playwright · 15 tests</b><br/>the whole stack: money moves through SNS/SQS,<br/>the books balance, the dashboard reflects it<br/><i>including the live SSE feed</i>"]:::e2e
    int["<b>Jest + Testcontainers · 55 tests</b><br/>real Postgres: atomic idempotency, the deferred balance trigger,<br/>append-only enforcement, dedupe under concurrent redelivery,<br/>HTTP adapter parity"]:::int
    unit["<b>Jest · 156 tests · 92.8% statements</b><br/>state machine · fee arithmetic · balance invariant · reconciliation decisions<br/>three idempotency outcomes · error classification · fast-check property tests"]:::unit
    e2e --- int --- unit

    classDef e2e fill:#f0e8f7,stroke:#8a5aa5,color:#2a1a3a;
    classDef int fill:#e6f3f7,stroke:#3f8ea8,color:#12303a;
    classDef unit fill:#e8f7ee,stroke:#3a8a5a,color:#12301f;
```

| Layer                       | Runs in                | Proves                                                                                                                                                                                                                                |
| --------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Unit** — 156 tests, 92.8% | ~4s, no Docker         | Domain and service decisions in isolation: illegal transitions, fee rounding at the boundaries, an unbalanced entry refusing to construct, the three idempotency branches, a batch parked for a bad fee                               |
| **Property** — `fast-check` | ~1s                    | For _any_ random sequence of captures and payouts, every entry balances and the books net to zero                                                                                                                                     |
| **Integration** — 55 tests  | Testcontainers         | The half of the design that lives in Postgres: idempotency committing atomically with its effect, the deferred balance trigger, append‑only triggers, dedupe rolling back with its effects, SERIALIZABLE under 10 concurrent postings |
| **Adapter parity**          | Testcontainers         | The same requests against **both** HTTP adapters return the same responses — the claim ADR 003 makes                                                                                                                                  |
| **E2E** — 15 tests          | Playwright, real stack | The money path across three services and the real SNS/SQS backbone, and the dashboard including the live feed                                                                                                                         |
| **Benchmark** — k6          | `bench/run.sh`         | Throughput and latency under load, written to `bench/results.md` from the run itself                                                                                                                                                  |

![The Playwright HTML report: 15 tests, 15 passed, 0 failed, 0 flaky, total time 6.4 seconds — eight api money-path tests covering the outbox to SNS to SQS to worker to ledger flow, idempotent replay, key reuse conflict, double-capture refusal and NDJSON streaming, plus seven ui dashboard tests including the live SSE pipeline](docs/e2e-report.png)

### Coverage statistics

`npm run test:cov` runs every workspace's unit suite with coverage and then aggregates
(`scripts/coverage-summary.mjs`) into one weighted total — so the badge cannot report whichever
workspace happened to print last. The same numbers land on a GitLab merge request as Cobertura.

| workspace                    |          statements |            branches |          functions |               lines |
| ---------------------------- | ------------------: | ------------------: | -----------------: | ------------------: |
| `packages/platform`          | **94.8%** (165/174) |     92.9% (105/113) |      92.3% (36/39) |     95.2% (160/168) |
| `services/ledger`            |   **93.8%** (60/64) |      100.0% (16/16) |      88.2% (15/17) |       93.3% (56/60) |
| `services/payment-api`       | **88.5%** (138/156) |       70.5% (31/44) |      88.2% (30/34) |     89.2% (132/148) |
| `services/settlement-worker` |   **95.7%** (89/93) |       97.6% (40/41) |      82.4% (14/17) |       95.5% (84/88) |
| **total**                    | **92.8%** (452/487) | **89.7%** (192/214) | **88.8%** (95/107) | **93.1%** (432/464) |

And where the tests themselves live:

| workspace                    | unit tests | suites | integration tests |
| ---------------------------- | ---------: | -----: | ----------------: |
| `packages/platform`          |         57 |      6 |                 — |
| `services/ledger`            |         26 |      3 |                14 |
| `services/payment-api`       |         45 |      4 |                28 |
| `services/settlement-worker` |         28 |      3 |                13 |
| `e2e`                        |          — |      — |   15 (Playwright) |
| **total**                    |    **156** | **16** |       **55 + 15** |

**What the percentage is measured over, and why.** Coverage is scoped to the **domain and service
layer** — the layer unit tests are meant to cover. Repositories, controllers, the SQS consumer, the
outbox poller and the streaming endpoints are excluded from the _unit_ numbers and covered by the
Testcontainers and Playwright suites instead. Counting them here would inflate the figure with code no
unit test actually exercises; the scoping is declared per workspace in `jest.config.js` with the reason
written next to it.

**The one number worth reading twice** is `payment-api`'s 70.5% branch coverage — the lowest cell in the
table. Almost all of that drag is a single file:

| file                                 | statements | branches | what is uncovered                                                                                             |
| ------------------------------------ | ---------: | -------: | ------------------------------------------------------------------------------------------------------------- |
| `common/scheme-delay.middleware.ts`  |         0% |       0% | The benchmark-only middleware that simulates a slow acquirer. Exercised by `bench/run.sh`, not by a unit test |
| `domain/payment.ts`                  |      96.4% |     100% | `toState()`, a plain projection used by no current caller                                                     |
| `domain/payment-status.ts`           |      87.5% |     100% | `isPaymentStatus()`, the type guard the repository uses — covered by the integration suite                    |
| `idempotency/idempotency.service.ts` |   **100%** |    93.8% | One ternary in a log-formatting helper                                                                        |
| `payments/payment.service.ts`        |   **100%** | **100%** | —                                                                                                             |

So the paths that actually move money — the idempotency branches and the payment orchestration — are at
**100% statements and 100% branches**. That is the number this table exists to make checkable.

### Six bugs these suites caught

Every one of these is now a regression test. They are listed because they are the argument for the
suites existing at all.

| #   | Bug                                                                                         | Why it mattered                                                                                                                                                                             | Caught by                                                          |
| --- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| 1   | `SUM(bigint)` returns `NUMERIC`, which the driver hands back as a **string**                | Summing account balances in JavaScript was _string concatenation_. Every individual account looked correct while the trial balance reported nonsense                                        | Asserting the response **type**, not just the value                |
| 2   | Named SSE frames never reach `EventSource.onmessage`                                        | Nest emits `event: <name>` when a message has a `type`, which dispatches only to named listeners — the live feed was silently empty                                                         | Playwright test that moves money with the page already open        |
| 3   | The SSE proxy leaked an upstream connection per page load                                   | It saturated the origin's connection pool, so _snapshot_ requests queued behind abandoned streams. Turned an 8‑second E2E suite into a 2‑minute one                                         | E2E wall‑clock, then a socket count before and after               |
| 4   | Retry backoff had **no jitter**                                                             | Conflicting SERIALIZABLE transactions retried in lockstep, collided again, and exhausted the budget together                                                                                | Integration test with 10 concurrent postings                       |
| 5   | Fastify rejects `Content-Type: application/json` with an **empty body**; Express accepts it | A bodyless `POST …/capture` succeeded on one adapter and 400'd on the other. Every test ran on the default adapter and was blind to it                                                      | The k6 benchmark — exactly one failure per three‑request iteration |
| 6   | After the NestJS 12 upgrade, Fastify answered **malformed JSON with a 500**                 | A client's bad request would have paged someone, and the adapters disagreed again: Express still said 400. Nest 12 now hands a parser error with no status straight to the exception filter | The adapter‑parity integration test, during the upgrade            |

---

## 🔭 Observability

Every service loads the OpenTelemetry Node SDK via `node -r ./dist/tracing.js`, so instrumentation is
in place before the application requires `http`, `pg` or the AWS SDK. It is inert unless
`OTEL_EXPORTER_OTLP_ENDPOINT` is set, so tests and plain `node dist/main.js` are unaffected.

The interesting part is the async hop. `traceparent` rides the SNS message attributes, survives into SQS
via raw message delivery, and is extracted by the consumer — so one payment's journey through three
services is **one trace**.

```mermaid
flowchart LR
    op["payment-api<br/>outbox poller"]:::svc -->|"inject traceparent"| sns["SNS"]:::bus
    sns -. "message attributes survive<br/>raw delivery" .-> sqs["SQS"]:::bus
    sqs -->|"extract → CONSUMER span"| sw["settlement-worker"]:::svc
    sw -->|"HTTP · context propagated"| lg["ledger"]:::svc
    lg --> pg[("Postgres<br/>pg instrumentation")]:::infra

    classDef svc fill:#eef4ec,stroke:#4a8a5a,color:#16301f;
    classDef bus fill:#e6f3f7,stroke:#3f8ea8,color:#12303a;
    classDef infra fill:#f2ecdc,stroke:#a5894a,color:#3a2f1a;
```

![Grafana Tempo showing one trace with 15 spans across three services: payment-api's payment-events send at the root, then settlement-worker's settlement process payment.captured as a child, then ledger's POST /journal-entries — the SNS/SQS boundary crossed with the trace intact](docs/trace.png)

<sub><b>Read this honestly:</b> the capture <i>request</i> is a separate trace from the publish. The
outbox decouples them on purpose (ADR 001), so the connected trace begins at the poller. Claiming
otherwise would misrepresent the design.</sub>

Prometheus scrapes each service's `/metrics` — prom‑client defaults plus a request histogram and
`paylane_domain_events_total`, the counter the dashboard's guarantee panel reads:

![Grafana Explore querying paylane_domain_events_total from Prometheus, showing ten live series across all three services: payment-api merchant.created, payment.authorized, payment.captured, outbox.published, idempotency.replay and idempotency.conflict, ledger.entry_posted, and settlement-worker settlement.capture_recorded, settlement.batch_settled and sqs.processed](docs/metrics.png)

> The metric to watch on this runtime is **event‑loop lag** — the direct signal that something is
> starving the request path. A rising lag means callbacks are queueing behind synchronous work, and it
> will show up here before latency does.

---

## ⚡ Benchmark: one application, two HTTP adapters

The usual concurrency question — how do we avoid tying up a worker per in‑flight request? — has no
interesting answer on this runtime, because the answer is structural: `await` on IO yields the event
loop. So the question actually worth measuring is a different one: _how much does the HTTP layer
itself cost?_

`HTTP_ADAPTER=express|fastify` switches the adapter over **identical** domain code. `bench/run.sh` starts
two containers from the same image differing only in that variable, against their own database, and runs
the same k6 workload against both — adapters interleaved within each tier, with a cooldown, because a
laptop's ephemeral port range runs out before the service does.

| scenario                           |                      express |                      fastify |      delta |
| ---------------------------------- | ---------------------------: | ---------------------------: | ---------: |
| baseline, 50 VUs                   |      3283 req/s · p99 37.8ms |      3375 req/s · p99 33.7ms |  **+2.8%** |
| baseline, 100 VUs                  |     3020 req/s · p99 101.5ms |      3602 req/s · p99 63.0ms | **+19.3%** |
| baseline, 200 VUs                  |     3497 req/s · p99 195.0ms |     3513 req/s · p99 124.5ms |  **+0.5%** |
| **slow downstream 200ms, 200 VUs** | **1422 req/s · p50 202.4ms** | **1404 req/s · p50 202.7ms** |  **−1.2%** |

<sub>Node 24 · NestJS 12. 0% errors across all eight runs · RSS after the run: 251 MiB express, 84 MiB
fastify (one <code>docker stats</code> sample) · laptop and Docker Desktop, so directional. Full output in
<a href="bench/results.md"><code>bench/results.md</code></a>, generated from the run.</sub>

**The read:** on Node 24 and NestJS 12, both adapters got roughly half as fast again, and fastify's
throughput lead mostly closed: +19% at 100 VUs, within 3% at 50 and 200. What it keeps is a tighter
tail under load (p99 63 ms vs 102 ms at 100 VUs, 125 ms vs 195 ms at 200). Add one realistic downstream
call and even that vanishes, because the request is then almost entirely waiting. Every write path here
talks to Postgres and the settlement path talks to another service, so the production‑shaped number is
the converged one. **The default stays express**; the switch stays available, and is a decision made
_on_ the evidence rather than despite it.

Running the comparison also **found a bug that reasoning about it would not have** — bug #5 above. That
is the argument for measuring: _"the same application on either adapter"_ was not true until it was
tested.

### Where streaming genuinely wins

`GET /payments/stream` pages the payment table through a **server‑side Postgres cursor** and writes
NDJSON; `GET /payments/firehose?count=N` does the same over a lazy generator.

```mermaid
flowchart RL
    sock["slow client<br/>reading at 64 KB/s"]:::ui -->|"backpressure"| tr["Transform<br/>→ NDJSON"]:::plat
    tr -->|"backpressure"| cur["pg cursor / generator"]:::app
    cur -->|"stops fetching"| pg[("Postgres")]:::infra

    classDef ui fill:#f0e8f7,stroke:#8a5aa5,color:#2a1a3a;
    classDef plat fill:#eef0fb,stroke:#5a63d8,color:#1b1f4a;
    classDef app fill:#eef4ec,stroke:#4a8a5a,color:#16301f;
    classDef infra fill:#f2ecdc,stroke:#a5894a,color:#3a2f1a;
```

Demand propagates end to end, so memory tracks the cursor batch size rather than the result‑set size.
Actual output of `./scripts/backpressure.sh`, asking for 5,000,000 rows and reading at 64 KB/s:

```
  time    payment-api mem         rows received
  2s      84.27MiB / 7.748GiB     2286
  10s     85.06MiB / 7.748GiB     11455
  20s     83.79MiB / 7.748GiB     21767
  30s     84.44MiB / 7.748GiB     32766      ← 0.66% of the requested rows exist
```

Memory **flat** while the client's read rate governs production. The notable part is the cost:
`pipeline()` and a `Transform`, in a service whose other handlers are ordinary async methods.
Streaming with real backpressure needed no separate programming model and no colouring of the
surrounding code.

---

## 🔄 CI/CD

[`.gitlab-ci.yml`](.gitlab-ci.yml) — six stages, ordered so the cheapest feedback comes first. A broken
build should not wait for Docker to find out.

```mermaid
flowchart LR
    v["<b>verify</b><br/>build · lint · typecheck<br/>OpenAPI specs current?"]:::s1
    t["<b>test</b><br/>156 unit tests + coverage<br/>dashboard build"]:::s2
    i["<b>integration</b><br/>Testcontainers<br/><i>matrix ×3 services</i>"]:::s3
    e["<b>e2e</b><br/>compose up → demo.sh<br/>→ poison.sh → Playwright"]:::s4
    s["<b>scan</b><br/>npm audit · Trivy ×3<br/><i>non-blocking, always reported</i>"]:::s5
    p["<b>publish</b><br/>images → registry<br/><i>default branch only</i>"]:::s6
    v --> t --> i --> e --> s --> p

    classDef s1 fill:#eef0fb,stroke:#5a63d8,color:#1b1f4a;
    classDef s2 fill:#e8f7ee,stroke:#3a8a5a,color:#12301f;
    classDef s3 fill:#e6f3f7,stroke:#3f8ea8,color:#12303a;
    classDef s4 fill:#f0e8f7,stroke:#8a5aa5,color:#2a1a3a;
    classDef s5 fill:#f7f2e0,stroke:#a5894a,color:#3a2f1a;
    classDef s6 fill:#f2ecdc,stroke:#a5894a,color:#3a2f1a;
```

Details worth calling out:

- **`demo.sh` and `poison.sh` are gates, not demos.** The first fails if the books do not balance; the
  second fails if the poison message is not redriven to the DLQ. CI proves the money moves _and_ that
  the failure path works.
- **The spec check.** `openapi-current` regenerates the specs and the dashboard's typed client, and fails
  on any diff — API‑first enforced rather than encouraged.
- **Retries for infrastructure only.** `runner_system_failure`, `stuck_or_timeout_failure`,
  `scheduler_failure` — never a test failure. A pipeline that retries real failures is worse than no
  pipeline.
- **JUnit + Cobertura reports** so failures and coverage land on the merge request, with a weighted
  coverage total across workspaces (`scripts/coverage-summary.mjs`) so the badge cannot report whichever
  workspace happened to print last.
- **Scanning is non‑blocking but always reported.** A new CVE in a transitive dependency should surface; a
  human decides whether it stops a release.

Runtime images are ~560–615 MB, built in three stages with production dependencies resolved **scoped to one
workspace**. Without `npm ci -w`, npm installs the union of every workspace's dependencies and the ledger
image ships Next.js, React and the AWS SDK it never loads — 1.07 GB → 564 MB.

---

## 📁 Repo layout

```
paylane-node/
├── docker-compose.yml              one-command stack: Postgres ×2, LocalStack, 3 services,
│                                   dashboard, Tempo, Prometheus, Grafana
├── .gitlab-ci.yml                  six-stage pipeline
│
├── packages/platform/              @paylane/platform — the cross-cutting concerns
│   └── src/
│       ├── db/                     Database (pooled pg + AsyncLocalStorage), @Transactional,
│       │                           transaction-runner (+ its test seam), SQL migrator,
│       │                           SQLSTATE classification
│       ├── errors/                 domain errors → RFC 7807 problem+json filter
│       ├── events/                 EventBus + SSE controller
│       ├── observability/          OTel bootstrap, W3C propagation, metrics, health probes
│       ├── http/                   ValidationPipe posture, OpenAPI wiring
│       └── money.ts                minor units, the BIGINT parser that refuses to lose cents
│
├── services/
│   ├── payment-api/                idempotency · state machine · outbox · NDJSON streaming
│   │   ├── src/domain/             Payment aggregate + transition table
│   │   ├── src/idempotency/        the three outcomes
│   │   ├── src/outbox/             repository + publisher (FOR UPDATE SKIP LOCKED)
│   │   ├── src/http-adapter.ts     the Fastify parity fix
│   │   └── migrations/
│   ├── settlement-worker/          SQS consumer · dedupe · batch · reconcile · DLQ
│   └── ledger/                     double-entry core (SERIALIZABLE, append-only)
│
├── dashboard/                      Next.js + React · typed OpenAPI client · live SSE feed
├── e2e/                            Playwright — api/ money path, ui/ dashboard
├── bench/                          k6 workload · run.sh · generated results.md
├── openapi/                        generated specs (staleness-checked in CI)
├── infra/                          LocalStack bootstrap · Tempo · Prometheus · Grafana
├── scripts/                        demo.sh · poison.sh · backpressure.sh · wait-for-stack.sh
└── docs/adr/                       the three decisions
```

---

## 🗄 Data model

```mermaid
erDiagram
    MERCHANT ||--o{ PAYMENT : "takes"
    PAYMENT ||--o| OUTBOX : "emits payment.captured"
    PAYMENT ||--o| SETTLEMENT_ITEM : "becomes"
    SETTLEMENT_BATCH ||--o{ SETTLEMENT_ITEM : "batches"
    JOURNAL_ENTRY ||--|{ POSTING : "balances to zero"
    ACCOUNT ||--o{ POSTING : "is debited or credited"

    MERCHANT {
        uuid id PK
        text name
        text settlement_account
        text status "ACTIVE or SUSPENDED"
    }
    PAYMENT {
        uuid id PK
        uuid merchant_id FK
        bigint amount_minor "CHECK gt 0"
        char currency
        text status "CREATED to SETTLED or FAILED"
    }
    IDEMPOTENCY_KEY {
        text key PK
        text fingerprint "pins a key to one request shape"
        int response_status
        text response_body "written in the same tx as the effect"
    }
    OUTBOX {
        bigint id PK
        text type
        jsonb payload
        timestamptz published_at "NULL until published"
    }
    PROCESSED_MESSAGE {
        text message_key PK "the payment id — the dedupe"
    }
    SETTLEMENT_ITEM {
        bigint id PK
        uuid payment_id UK "natural idempotency key"
        bigint amount_minor
        bigint fee_minor
        bigint batch_id FK
    }
    SETTLEMENT_BATCH {
        bigint id PK
        bigint gross_minor
        bigint fee_minor
        bigint payout_minor
        text status "SETTLED or SUSPENDED"
    }
    ACCOUNT {
        bigint id PK
        text code UK
        text type "ASSET LIABILITY REVENUE EQUITY"
    }
    JOURNAL_ENTRY {
        bigint id PK
        text external_ref UK "caller idempotency key"
    }
    POSTING {
        bigint id PK
        bigint amount_minor "signed, plus debit minus credit"
    }
```

<sub><code>IDEMPOTENCY_KEY</code> and <code>PROCESSED_MESSAGE</code> stand alone by design — they are
keyed on a client‑supplied key and a message key respectively, not by a foreign key, because they must be
writable before the thing they guard exists.</sub>

---

## 📐 Design decisions

| ADR                                                 | Decision                                                     | The interesting part                                                                                                          |
| --------------------------------------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| [**001**](docs/adr/001-outbox.md)                   | Transactional outbox over direct publish / CDC               | Publish‑then‑mark makes delivery at‑least‑once _on purpose_; `FOR UPDATE SKIP LOCKED` lets replicas poll the same table       |
| [**002**](docs/adr/002-serializable.md)             | SERIALIZABLE + retry over explicit row locks                 | Retrying is only safe because entries are idempotent on `external_ref` — plus the Node‑specific hazard that money is a double |
| [**003**](docs/adr/003-event-loop-and-streaming.md) | One application, two HTTP adapters; and where streaming wins | The measurement changed the conclusion, and found a bug                                                                       |

---

## 🔧 Implementation notes

The parts of the build where the runtime shaped the answer, and the reasoning is worth having written
down.

### Declarative transactions, without a thread to bind to

The guarantee this whole design rests on is _"the key row and the effect commit together"_, which
means transaction propagation has to be invisible and reliable. There is no thread to hang a
transaction off, so it binds to the **async execution context** instead: `AsyncLocalStorage` pins one
pooled client for the duration of a callback, and every query on that async stack picks it up
automatically. Repositories therefore take no `client` parameter and know nothing about transactions.

```ts
@Transactional()                                            // propagation REQUIRED — nested calls
async capture(paymentId: string): Promise<PaymentView> {}   // join, producing one COMMIT

@Transactional({ isolation: 'SERIALIZABLE', retryOnConflict: 8 })
async postEntry(entry: JournalEntry): Promise<JournalEntryView> {}
```

Three details that are easy to get wrong:

- **Self-calls are transactional.** The decorator wraps the prototype method rather than routing
  through a proxy object, so `this.settleMerchant(...)` called from `runSettlement()` really does open
  its own transaction. Proxy-based implementations of this pattern typically do not, and need the class
  to inject a reference to itself to work around it.
- **The decorator is `async` on purpose.** A missing runner surfaces as a _rejection_ rather than a
  synchronous throw that would escape a caller's `.catch()` and become an unhandled exception.
- **Nothing bound is an error, not a no-op.** It resolves through a named `transaction-runner` registry
  with an explicit test seam (`usePassthroughTransactions()`). Letting `@Transactional` quietly do
  nothing when unbound would let a production misconfiguration ship as a silently non-transactional
  write — the exact failure this is meant to prevent.

### Money needed defending

| Hazard                                                   | Defence                                                                                                                                      |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Every `number` is a double, exact only below 2^53        | The `BIGINT` type parser converts and **throws** outside the safe integer range. A wrong balance is far worse than a failed request          |
| `SUM(bigint)` returns `NUMERIC`, handed back as a string | `account_balance` casts the sum back to `BIGINT`. Without it, summing balances is string concatenation — the bug that shipped and got caught |
| Float creeping into fee arithmetic                       | One multiplication, immediately rounded to an integer; asserted at the rounding boundaries and by a property test                            |

### Smaller decisions, and why

| Choice                                                                 | Why not the obvious alternative                                                                                                                                                                                             |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A ~120-line SQL migrator with checksums                                | An ORM's migration tooling would pull in the ORM. Editing an already-applied migration is a hard error here, because a schema that silently differs between environments is not a class of bug worth tolerating in a ledger |
| `node -r ./dist/tracing.js` rather than importing the SDK in `main.ts` | Instrumentation patches modules as they load, so it has to be in place _before_ the app requires `http` or `pg`. An import inside `main.ts` is already too late                                                             |
| Explicit `injectTraceContext()` / `withExtractedContext()`             | Auto-instrumenting the messaging hop works until a dependency bump changes it. Four readable lines cannot silently stop working                                                                                             |
| `ProblemDetailsFilter` written against `HttpAdapterHost`               | Reaching for an Express `Response` would tie the error contract to one adapter and quietly falsify ADR 003                                                                                                                  |
| Jest run with `--experimental-vm-modules`                              | NestJS 12 ships ESM-only. Node 24 `require()`s it natively, but Jest only takes that path with VM modules on. Converting every workspace to ESM, or swapping test runners, would be a far larger change for the same result |
| LocalStack pinned to 4.14.0                                            | It is the last release that starts without an auth token. Later images refuse to start without `LOCALSTACK_AUTH_TOKEN`, which would turn `docker compose up` into an account sign-up for anyone cloning the repo            |
| A real SSE feed instead of a simulated one                             | Simulating it in the browser is _more_ code than streaming the real events, and it cannot catch a broken pipeline                                                                                                           |

## 🚧 What I'd do next at production scale

- **Ledger posting at capture time, not settlement time.** Today the worker posts both the capture and
  payout legs. At scale the capture leg belongs on the capture path — still via the outbox — so the
  ledger reflects reality the moment money moves.
- **An outbox in the settlement worker too.** It currently calls the ledger over HTTP _inside_ its
  transaction: atomic, but it holds a pooled connection for the round trip. The fix is the pattern
  already proven in payment-api, applied a second time.
- **Per‑merchant payable sub‑accounts** and a real chart of accounts, so a single `merchant_payable` is
  not a contention and reporting bottleneck.
- **Scheme integration and PCI scope.** A real acquirer call behind the authorize/capture boundary, with
  the PCI‑sensitive surface isolated to a tokenization edge the rest of the system never sees card data
  through. The boundary already exists, which is why `authorize` is a separate transition.
- **Multi‑region and DR.** Active‑passive Postgres with a defined RPO/RTO. The outbox and the
  effectively‑once consumer already make the event path safe to replay after failover.
- **Poller → `LISTEN/NOTIFY` or CDC** if outbox latency ever needs to be sub‑second.
- **Terraform (plan‑only) for the AWS shape** — SNS, SQS + DLQ, RDS — so the LocalStack topology is
  reviewable as infrastructure rather than as a shell script.

---

<div align="center">
<sub>

Built as a demonstration of payments‑domain engineering on Node.<br/>
Every number, screenshot and benchmark figure in this document came out of the running system.

<code>docker compose up --build</code> · <code>./scripts/demo.sh</code> · http://localhost:3000

</sub>
</div>
