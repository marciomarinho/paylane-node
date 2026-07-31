import { Injectable } from '@nestjs/common';
import { type Observable, ReplaySubject } from 'rxjs';

/**
 * Where an operational event came from. These are the lanes the dashboard's live feed renders,
 * and they trace the actual path a payment takes through the system.
 */
export type EventSource =
  | 'api'
  | 'idem'
  | 'outbox'
  | 'sns'
  | 'sqs'
  | 'worker'
  | 'ledger'
  | 'dlq'
  | 'settle';

export interface PaylaneEvent {
  /** ISO-8601 timestamp. */
  at: string;
  source: EventSource;
  /** Human-readable one-liner. Rendered verbatim — never contains markup. */
  message: string;
  /** Structured detail for clients that want more than the sentence. */
  detail?: Record<string, string | number | boolean | null>;
}

/**
 * In-process operational event bus, exposed to the dashboard over Server-Sent Events.
 *
 * The original dashboard *simulated* its event feed in the browser. Node makes the real thing
 * cheap: services publish here at the moments that matter (key replayed, outbox row published,
 * message deduped, journal posted), and the SSE controller streams them out. The feed a reviewer
 * watches is therefore the system's actual behaviour, which is also what makes it worth asserting
 * on in the Playwright suite.
 *
 * `ReplaySubject` keeps the last N events so a browser that connects mid-flight immediately has
 * context instead of an empty panel. Bounded on purpose: this is a live view, not storage.
 */
@Injectable()
export class EventBus {
  private static readonly BUFFER = 40;

  private readonly subject = new ReplaySubject<PaylaneEvent>(EventBus.BUFFER);

  emit(source: EventSource, message: string, detail?: PaylaneEvent['detail']): void {
    this.subject.next({
      at: new Date().toISOString(),
      source,
      message,
      ...(detail !== undefined ? { detail } : {}),
    });
  }

  /** Replays the recent buffer to each new subscriber, then stays live. */
  get stream(): Observable<PaylaneEvent> {
    return this.subject.asObservable();
  }
}
