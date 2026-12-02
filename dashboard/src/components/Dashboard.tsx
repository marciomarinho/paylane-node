'use client';

import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { clockTime } from '@/lib/format';
import type { Snapshot } from '@/lib/types';
import {
  EventFeedPanel,
  GuaranteesPanel,
  LedgerPanel,
  MoneyRail,
  PaymentsPanel,
  SettlementPanel,
} from './panels';
import { useLiveEvents } from './useLiveEvents';

/** Which services publish an SSE stream. Module-level so the subscription is created once. */
const EVENT_SOURCES = ['payment', 'settlement'] as const;

/** Coalescing window for snapshot re-reads. One capture produces several events in a second. */
const REFRESH_DEBOUNCE_MS = 400;
/** Floor between re-reads, so a burst of traffic cannot turn into a request storm. */
const REFRESH_FLOOR_MS = 1500;

/**
 * The real-time dashboard.
 *
 * Two things happen here. The event feed is pushed: SSE connections to payment-api and
 * settlement-worker stream the outbox → SNS → SQS → worker → ledger path as it actually happens. The
 * aggregate view — balances, batches, the trial balance — is pulled, but *triggered by* those events
 * rather than polled on a timer, so it updates within a few hundred milliseconds of money moving and
 * is idle when the system is.
 *
 * Server-rendered first paint (`initial`) means the page is useful before any of this connects.
 */
export function Dashboard({ initial }: { initial: Snapshot }): ReactNode {
  const [snapshot, setSnapshot] = useState(initial);
  const [clock, setClock] = useState<string>('--:--:--');
  const [now, setNow] = useState(() => Date.parse(initial.capturedAt));

  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastRefresh = useRef(0);
  const inFlight = useRef(false);

  const refresh = useCallback(async (): Promise<void> => {
    if (inFlight.current) {
      return;
    }
    inFlight.current = true;
    try {
      const response = await fetch('/api/snapshot', { cache: 'no-store' });
      if (response.ok) {
        setSnapshot((await response.json()) as Snapshot);
        setNow(Date.now());
      }
    } catch {
      // Leave the last good snapshot on screen; the next event will try again.
    } finally {
      lastRefresh.current = Date.now();
      inFlight.current = false;
    }
  }, []);

  /** Debounced, floored re-read. Called for every event that arrives. */
  const scheduleRefresh = useCallback((): void => {
    if (pending.current) {
      clearTimeout(pending.current);
    }
    const sinceLast = Date.now() - lastRefresh.current;
    const delay = Math.max(REFRESH_DEBOUNCE_MS, REFRESH_FLOOR_MS - sinceLast);
    pending.current = setTimeout(() => {
      void refresh();
    }, delay);
  }, [refresh]);

  const { events, connected } = useLiveEvents(EVENT_SOURCES, scheduleRefresh);

  useEffect(() => {
    const tick = setInterval(() => {
      setClock(clockTime());
      // Keeps the relative "when" column honest while nothing is happening.
      setNow(Date.now());
    }, 1000);
    setClock(clockTime());
    return () => clearInterval(tick);
  }, []);

  useEffect(() => {
    return () => {
      if (pending.current) {
        clearTimeout(pending.current);
      }
    };
  }, []);

  const down = Object.entries(snapshot.reachable)
    .filter(([, up]) => !up)
    .map(([name]) => name);

  return (
    <div className="wrap">
      <header>
        <div className="brand">
          paylane<small>MERCHANT OPS</small>
        </div>
        <div className="chip">
          STACK <b>NestJS · TypeScript</b>
        </div>
        <div className="chip">
          ENV <b>LOCAL · LocalStack</b>
        </div>
        {down.length > 0 && (
          <div className="chip down" data-testid="services-down">
            UNREACHABLE <b>{down.join(', ')}</b>
          </div>
        )}
        <div className="spacer" />
        <div className={`live${connected ? '' : ' off'}`} data-testid="live-indicator">
          {connected ? '● live — SSE connected' : '○ connecting…'}
        </div>
        <div className="clock mono">{clock}</div>
      </header>

      <MoneyRail money={snapshot.money} trial={snapshot.trial} />

      <section className="grid-mid">
        <PaymentsPanel
          payments={snapshot.payments}
          now={now}
          reachable={snapshot.reachable.payment}
        />
        <EventFeedPanel events={events} connected={connected} />
      </section>

      <section className="grid-bot">
        <SettlementPanel batches={snapshot.batches} reachable={snapshot.reachable.settlement} />
        <LedgerPanel
          accounts={snapshot.accounts}
          trial={snapshot.trial}
          journal={snapshot.journal}
          reachable={snapshot.reachable.ledger}
        />
        <GuaranteesPanel guarantees={snapshot.guarantees} />
      </section>

      <footer>
        <span className="chip">
          Node 24 · <b>NestJS 12</b>
        </span>
        <span className="chip">
          TypeScript <b>strict</b> · no any
        </span>
        <span className="chip">
          outbox → <b>SNS/SQS</b> · LocalStack
        </span>
        <span className="chip">
          Postgres <b>SERIALIZABLE</b> + retry
        </span>
        <span className="chip">
          <b>OpenTelemetry</b> → Tempo
        </span>
        <span className="chip">
          Jest · <b>Playwright</b> · Testcontainers
        </span>
        <span className="chip">
          typed client from <b>OpenAPI</b>
        </span>
        <span className="chip">
          all amounts in <b>AUD</b>
        </span>
      </footer>
    </div>
  );
}
