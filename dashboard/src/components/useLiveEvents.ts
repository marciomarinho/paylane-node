'use client';

import { useEffect, useRef, useState } from 'react';
import type { PaylaneEvent } from '@/lib/types';

export interface FeedEvent extends PaylaneEvent {
  /** Stable React key; monotonic in arrival order. */
  key: number;
  fresh: boolean;
}

const MAX_EVENTS = 14;

/**
 * Subscribe to the services' SSE streams and keep the last N events.
 *
 * This is the real-time core of the dashboard. Two `EventSource` connections (payment-api and
 * settlement-worker) are merged into one chronological feed, so what you watch is the actual
 * outbox → SNS → SQS → worker → ledger path as it happens — not a client-side simulation of it.
 * `EventSource` handles reconnection itself, which is the whole reason for choosing SSE over a
 * WebSocket for a one-way stream.
 *
 * `onEvent` fires for every arrival so the caller can re-read the snapshot; the callback is held in a
 * ref so a new closure on each render does not tear down and re-open the connections.
 */
export function useLiveEvents(
  sources: readonly string[],
  onEvent?: (event: PaylaneEvent) => void,
): { events: FeedEvent[]; connected: boolean } {
  const [events, setEvents] = useState<FeedEvent[]>([]);
  const [connectedCount, setConnectedCount] = useState(0);
  const nextKey = useRef(0);
  const handler = useRef(onEvent);
  handler.current = onEvent;

  useEffect(() => {
    const connections = sources.map((source) => {
      const stream = new EventSource(`/api/events/${source}`);

      stream.onopen = (): void => {
        setConnectedCount((count) => count + 1);
      };

      stream.onmessage = (message: MessageEvent<string>): void => {
        let event: PaylaneEvent;
        try {
          event = JSON.parse(message.data) as PaylaneEvent;
        } catch {
          return;
        }
        setEvents((previous) => {
          const next = [
            ...previous.map((entry) => ({ ...entry, fresh: false })),
            { ...event, key: nextKey.current++, fresh: true },
          ];
          return next.slice(-MAX_EVENTS);
        });
        handler.current?.(event);
      };

      stream.onerror = (): void => {
        // EventSource retries on its own; reflect the gap in the UI rather than papering over it.
        setConnectedCount((count) => Math.max(0, count - 1));
      };

      return stream;
    });

    return () => {
      for (const connection of connections) {
        connection.close();
      }
      setConnectedCount(0);
    };
    // `sources` is the only dependency, and callers pass a module-level constant — so this runs once
    // on mount. Anything that changes per render (like `onEvent`) is read through a ref instead,
    // because reopening two SSE connections on every render would be a subtle traffic bug.
  }, [sources]);

  return { events, connected: connectedCount > 0 };
}
