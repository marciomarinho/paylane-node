import {
  type CallHandler,
  type ExecutionContext,
  HttpException,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import { type Observable, tap } from 'rxjs';
import { MetricsService } from './metrics.service';

/**
 * Times every request and labels it by the *route pattern* rather than the URL, so
 * `/payments/{id}` is one time series instead of one per payment id.
 */
@Injectable()
export class MetricsInterceptor implements NestInterceptor {
  constructor(private readonly metrics: MetricsService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }

    const request = context.switchToHttp().getRequest<{ method?: string }>();
    const method = request.method ?? 'UNKNOWN';
    const route = routeOf(context);
    const startedAt = process.hrtime.bigint();

    const record = (status: number): void => {
      const seconds = Number(process.hrtime.bigint() - startedAt) / 1e9;
      this.metrics.observeRequest(method, route, status, seconds);
    };

    return next.handle().pipe(
      tap({
        next: () => record(statusOf(context)),
        error: (error: unknown) => record(error instanceof HttpException ? error.getStatus() : 500),
      }),
    );
  }
}

/** `ClassName.handlerName` — stable, low-cardinality, and readable in Grafana. */
function routeOf(context: ExecutionContext): string {
  return `${context.getClass().name}.${context.getHandler().name}`;
}

function statusOf(context: ExecutionContext): number {
  const response = context.switchToHttp().getResponse<{ statusCode?: number }>();
  return response.statusCode ?? 200;
}
