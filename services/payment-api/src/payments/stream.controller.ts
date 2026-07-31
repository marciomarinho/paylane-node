import type { ServerResponse } from 'node:http';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Controller, Get, Query, Res } from '@nestjs/common';
import { ApiExcludeEndpoint, ApiOperation, ApiProduces, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Database } from '@paylane/platform';
import QueryStream from 'pg-query-stream';

const MAX_FIREHOSE_ROWS = 50_000_000;
const CURSOR_BATCH = 200;

/**
 * Streaming endpoints — the exhibit for where an event-loop runtime structurally wins, and the
 * counterpart to the JVM build's WebFlux twin (ADR 003).
 *
 * `GET /payments/stream` pages the whole payment table through a **server-side Postgres cursor**
 * and writes newline-delimited JSON. Demand propagates end to end: the socket's write buffer
 * backpressures the transform, which backpressures the cursor, which stops fetching from Postgres.
 * Memory therefore tracks the batch size, not the result-set size — a slow client throttles the
 * *source* instead of causing the service to buffer.
 *
 * `GET /payments/firehose?count=N` is the same plumbing with a synthetic generator, so the effect
 * can be demonstrated at any scale without seeding millions of rows.
 *
 * Node reaches this shape with `pipeline()` and no colouring of the rest of the codebase — the
 * request/response handlers in this same service are ordinary async methods. That is the actual
 * difference from the Java version, where the streaming story required a second application built
 * on a different stack.
 */
@ApiTags('streaming')
@Controller('payments')
export class StreamController {
  constructor(private readonly db: Database) {}

  @Get('stream')
  @ApiOperation({
    summary: 'Stream every payment as newline-delimited JSON',
    description:
      'Backed by a server-side cursor. Demand propagates from the socket back to Postgres, so ' +
      'memory is bounded by the cursor batch size regardless of how many rows exist.',
  })
  @ApiProduces('application/x-ndjson')
  async stream(@Res() response: unknown): Promise<void> {
    const out = rawResponse(response);
    writeNdjsonHeaders(out);

    await this.db.withClient(async (client) => {
      // Quoted aliases so the streamed rows match the camelCase shape of `PaymentView` — a client
      // consuming this stream should not have to know the column names.
      const cursor = new QueryStream(
        `SELECT id,
                merchant_id  AS "merchantId",
                amount_minor AS "amountMinor",
                currency,
                status,
                created_at   AS "createdAt"
         FROM payment ORDER BY created_at`,
        [],
        { batchSize: CURSOR_BATCH },
      );
      await pipeline(client.query(cursor), toNdjson(), out);
    });
  }

  @Get('firehose')
  @ApiExcludeEndpoint()
  @ApiQuery({ name: 'count', required: false, example: 5_000_000 })
  async firehose(@Res() response: unknown, @Query('count') count?: string): Promise<void> {
    const rows = clampCount(count);
    const out = rawResponse(response);
    writeNdjsonHeaders(out);
    await pipeline(Readable.from(synthesize(rows)), toNdjson(), out);
  }
}

/**
 * Lazily generate synthetic rows.
 *
 * A generator, not an array: this is the whole point of the demo. `Readable.from` pulls one value
 * per `read()`, so with a slow consumer only a few thousand of the requested rows ever exist. Build
 * the array first and the process dies at a few million.
 */
function* synthesize(count: number): Generator<Record<string, unknown>> {
  for (let i = 0; i < count; i++) {
    yield {
      seq: i,
      id: `synthetic-${String(i)}`,
      amountMinor: 1000 + (i % 90_000),
      currency: 'AUD',
      status: i % 3 === 0 ? 'CAPTURED' : 'AUTHORIZED',
    };
  }
}

function toNdjson(): Transform {
  return new Transform({
    objectMode: true,
    transform(chunk: unknown, _encoding, done) {
      done(null, `${JSON.stringify(chunk)}\n`);
    },
  });
}

function writeNdjsonHeaders(response: ServerResponse): void {
  response.setHeader('Content-Type', 'application/x-ndjson');
  response.setHeader('Cache-Control', 'no-store');
  // No Content-Length: the body is unbounded and chunked by design.
}

/**
 * The raw Node response, whichever HTTP adapter is in play.
 *
 * Fastify wraps it as `reply.raw`; Express's response *is* a `ServerResponse`. Going through the
 * raw object keeps the streaming endpoints working on both adapters, which matters because the
 * adapter is a runtime switch here (ADR 003).
 */
function rawResponse(response: unknown): ServerResponse {
  if (typeof response === 'object' && response !== null && 'raw' in response) {
    return (response as { raw: ServerResponse }).raw;
  }
  return response as ServerResponse;
}

function clampCount(raw: string | undefined): number {
  const parsed = Number(raw ?? 1000);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return 1000;
  }
  return Math.min(Math.floor(parsed), MAX_FIREHOSE_ROWS);
}
