import { Injectable, type NestMiddleware } from '@nestjs/common';
import { setTimeout as delay } from 'node:timers/promises';

const MAX_DELAY_MS = 5_000;
const HEADER = 'x-scheme-delay-ms';

interface HeaderCarrier {
  headers: Record<string, string | string[] | undefined>;
}

/**
 * Simulates a slow downstream — a ~200ms card-scheme call — when the request carries
 * `X-Scheme-Delay-Ms`. The benchmark's slow-downstream variant uses it to answer the question that
 * actually matters for an IO-bound service: what happens to throughput when every request is parked
 * waiting on someone else?
 *
 * On this runtime the awaited timer occupies no thread at all, so a few hundred concurrent parked
 * requests cost a few hundred pending timers. That is the same property virtual threads gave the
 * JVM version, arrived at from the other direction — see ADR 003.
 */
@Injectable()
export class SchemeDelayMiddleware implements NestMiddleware {
  async use(request: HeaderCarrier, _response: unknown, next: () => void): Promise<void> {
    const ms = parseDelay(request.headers[HEADER]);
    if (ms > 0) {
      await delay(Math.min(ms, MAX_DELAY_MS));
    }
    next();
  }
}

function parseDelay(header: string | string[] | undefined): number {
  const raw = Array.isArray(header) ? header[0] : header;
  if (raw === undefined || raw.trim() === '') {
    return 0;
  }
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : 0;
}
