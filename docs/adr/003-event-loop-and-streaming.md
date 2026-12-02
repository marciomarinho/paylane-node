# ADR 003 — One application, two HTTP adapters; and where streaming actually wins

**Status:** accepted

## Context

These services are IO-bound request/response systems: a request spends almost all its time waiting on
Postgres or an HTTP call to another service, not on CPU.

The usual concurrency question for a service like this — how do we avoid tying up a worker per
in-flight request? — has no interesting answer here, because the answer is structural. There is one
concurrency model: `await` on IO yields the event loop, and a few hundred in-flight requests are a
few hundred pending callbacks. There is no thread-per-request cost to escape.

So the concurrency model is not the variable worth measuring. Something else is.

## Decision

Ask the question that _is_ live on this runtime — **how much does the HTTP layer itself cost?** — and
answer it the same way: by measuring, not asserting.

The HTTP adapter is a runtime switch rather than a second application:

```ts
// HTTP_ADAPTER=express (default) | fastify
const app =
  config.httpAdapter === 'fastify'
    ? await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter())
    : await NestFactory.create(AppModule);
```

Both adapters run _identical_ domain code behind Nest's abstraction, against the same database.
`bench/run.sh` starts two containers from the same image differing only in that variable, and runs
the same k6 workload against both. Results in [`bench/results.md`](../../bench/results.md).

The value of doing it this way is that there is nothing to keep in sync. Comparing two separate
implementations means trusting that they stayed behaviourally identical; here there is one codebase,
so any measured difference is attributable to the HTTP layer and nothing else.

### What the measurement said

> On the pure request path, fastify is **+25% / +34% / +13%** req/s at 50 / 100 / 200 VUs. With a
> 200ms simulated card-scheme call in the path, the two converge to within **1.6%** (1405 vs 1382
> req/s, p50 204ms both). Memory is indistinguishable — ~63 MiB each. 0% errors throughout.

The reading: fastify's edge is real, and it is real _only_ where the HTTP layer is the bottleneck.
Add one realistic downstream dependency and it disappears entirely, because the request is then
almost entirely waiting. Since every write path here talks to Postgres and the settlement path talks
to another service, the production-shaped number is the converged one.

#### Re-measured on Node 24 and NestJS 12 (December 2026)

The same `bench/run.sh` after the platform upgrade: both adapters are roughly 40–55% faster, and
fastify's throughput lead mostly closed: **+2.8% / +19.3% / +0.5%** at 50 / 100 / 200 VUs. It still
has the tighter tail (p99 63 ms vs 102 ms at 100 VUs). With the 200 ms downstream the two are within
**1.2%** again (1422 vs 1404 req/s). The memory reading changed too: one `docker stats` sample after
the run showed 251 MiB for express and 84 MiB for fastify, so "indistinguishable" no longer holds for
this measurement. The decision below stands, and on a narrower margin than before.

### The measurement also found a bug

Running the comparison — rather than reasoning about it — surfaced a genuine behavioural divergence:
Fastify rejects `Content-Type: application/json` with an **empty body** (400), while Express treats it
as `{}`. `POST /payments/:id/capture` takes no body, and k6 (like many HTTP clients) sends the header
anyway, so exactly one request in every three-request iteration failed on fastify and none on express.

Every other test in the repo runs on the default adapter and was blind to it. The fix is a tolerant
content-type parser in `createFastifyAdapter()`; `test/adapter-parity.int-spec.ts` now runs the same
requests against both adapters so the claim in this ADR is checked rather than assumed. This is the
argument for the whole exercise: "the same application on either adapter" was _not_ true until it was
measured.

Two things had to be honoured to make the claim true rather than nominal:

- The RFC 7807 exception filter is written against `HttpAdapterHost`, not an Express `Response`.
- The NDJSON streaming endpoints resolve the raw Node `ServerResponse` (`reply.raw` on Fastify, the
  response itself on Express), so streaming works on both.

Both are asserted: the E2E suite runs against the default adapter, and the payment-api integration
suite covers the adapter-agnostic paths.

## Where streaming genuinely wins — and we show it

Request/response is exactly where runtimes converge. The structural advantage worth demonstrating is
**streaming with backpressure**, so the service ships one:

- `GET /payments/stream` pages the payment table through a **server-side Postgres cursor** and writes
  newline-delimited JSON.
- `GET /payments/firehose?count=N` is the same pipeline over a lazy generator, so the effect can be
  shown at any scale without seeding millions of rows.

Demand propagates end to end: the socket's write buffer backpressures the transform, which
backpressures the cursor, which stops fetching from Postgres. Memory tracks the cursor batch size,
not the result-set size. `scripts/backpressure.sh` reads a 5,000,000-row firehose at 64 KB/s and the
service's memory stays flat while only a few thousand rows have been produced — the client's read rate
governs production.

The notable part is what this cost: `pipeline()` and a `Transform`, inside a service whose other
handlers are ordinary async methods. Streaming with real backpressure did not require a different
programming model, a second application, or colouring any of the surrounding code.

## Consequences

- One codebase to keep honest instead of two, and the benchmark compares what it claims to compare.
- The default stays **express**: it is Nest's default, the middleware ecosystem is broader, and the
  throughput edge measured above evaporates once a realistic downstream is in the path. That is a
  decision made _on_ the evidence rather than despite it — and it is worth revisiting for a service
  whose handlers genuinely are HTTP-bound, which these are not.
- Supporting two adapters has an ongoing cost: anything reaching past Nest's abstraction (body
  parsing, raw streams, the error filter) has to be verified on both. The parity suite is that cost,
  paid explicitly.
- Streaming endpoints must not be wrapped in a transaction that outlives the request, and must never
  be `JSON.stringify`-ed as a whole; both are enforced by construction here.
- The metric to watch in production is **event-loop lag**, exposed on `/metrics`. It is this runtime's
  equivalent of carrier-thread pinning: the direct signal that something is starving the request path.
- A genuinely CPU-bound task (nothing here is one) would need a worker thread rather than an adapter
  swap. That is the tradeoff this runtime actually makes, and it belongs in this decision rather than
  in a footnote.
