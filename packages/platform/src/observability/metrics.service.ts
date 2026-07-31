import { Inject, Injectable } from '@nestjs/common';
import { collectDefaultMetrics, Counter, Histogram, Registry } from 'prom-client';

export const OBSERVABILITY_OPTIONS = Symbol('OBSERVABILITY_OPTIONS');

export interface ObservabilityOptions {
  serviceName: string;
}

/**
 * Prometheus registry for one service. Default process/runtime metrics (event-loop lag, heap, GC)
 * plus a request histogram — the Node counterparts of what Micrometer exposed via
 * `/actuator/prometheus`, scraped from `/metrics` by the same Prometheus config.
 *
 * Event-loop lag is the metric to actually watch here: on this runtime it is the direct analogue of
 * "are we starving the request path?", the way carrier-thread pinning was on the JVM.
 */
@Injectable()
export class MetricsService {
  readonly registry = new Registry();

  private readonly requestDuration: Histogram<'method' | 'route' | 'status'>;
  private readonly domainEvents: Counter<'event'>;

  constructor(@Inject(OBSERVABILITY_OPTIONS) options: ObservabilityOptions) {
    this.registry.setDefaultLabels({ service: options.serviceName });
    collectDefaultMetrics({ register: this.registry });

    this.requestDuration = new Histogram({
      name: 'http_server_request_duration_seconds',
      help: 'HTTP request duration in seconds',
      labelNames: ['method', 'route', 'status'],
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
      registers: [this.registry],
    });

    this.domainEvents = new Counter({
      name: 'paylane_domain_events_total',
      help: 'Domain events by name (payments captured, keys replayed, batches suspended, ...)',
      labelNames: ['event'],
      registers: [this.registry],
    });
  }

  observeRequest(method: string, route: string, status: number, seconds: number): void {
    this.requestDuration.observe({ method, route, status: String(status) }, seconds);
  }

  /** Count a business-meaningful occurrence. Cardinality stays low: names are compile-time. */
  countEvent(event: string): void {
    this.domainEvents.inc({ event });
  }

  async scrape(): Promise<string> {
    return this.registry.metrics();
  }
}
