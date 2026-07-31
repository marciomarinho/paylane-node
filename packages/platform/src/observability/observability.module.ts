import { type DynamicModule, Global, Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { ProblemDetailsFilter } from '../errors/problem-details.filter';
import { EventBus } from '../events/event-bus.service';
import { EventsController } from '../events/events.controller';
import { HealthController } from './health.controller';
import { MetricsInterceptor } from './metrics.interceptor';
import {
  MetricsService,
  OBSERVABILITY_OPTIONS,
  type ObservabilityOptions,
} from './metrics.service';

/**
 * One import per service gives it the whole operational surface: `/health`, `/health/live`,
 * `/health/ready`, `/metrics`, `/events`, RFC 7807 error mapping and request timing.
 *
 * Registering the filter and interceptor as `APP_FILTER`/`APP_INTERCEPTOR` providers (rather than
 * `app.useGlobalFilters(...)` in `main.ts`) keeps them inside the DI container, so they can inject
 * and so integration tests that build a testing module get identical behaviour to production.
 */
@Global()
@Module({})
export class ObservabilityModule {
  static forRoot(options: ObservabilityOptions): DynamicModule {
    return {
      module: ObservabilityModule,
      controllers: [HealthController, EventsController],
      providers: [
        { provide: OBSERVABILITY_OPTIONS, useValue: options },
        MetricsService,
        EventBus,
        { provide: APP_FILTER, useClass: ProblemDetailsFilter },
        { provide: APP_INTERCEPTOR, useClass: MetricsInterceptor },
      ],
      exports: [MetricsService, EventBus],
    };
  }
}
