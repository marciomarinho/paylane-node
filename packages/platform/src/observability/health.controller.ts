import { Controller, Get, Header, HttpCode, HttpStatus, Inject, Optional } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Database } from '../db/database.service';
import { MetricsService } from './metrics.service';
import { OBSERVABILITY_OPTIONS, type ObservabilityOptions } from './metrics.service';

interface HealthResponse {
  status: 'UP' | 'DOWN';
  service: string;
  checks: Record<string, 'UP' | 'DOWN'>;
}

/**
 * Kubernetes-shaped probes plus a Prometheus scrape endpoint. `/health/live` answers "is the
 * process up" and never touches the database; `/health/ready` answers "can it serve traffic" and
 * does, because a service that cannot reach Postgres should be pulled from the load balancer rather
 * than serve 500s.
 */
@ApiExcludeController()
@Controller()
export class HealthController {
  constructor(
    @Inject(OBSERVABILITY_OPTIONS) private readonly options: ObservabilityOptions,
    private readonly metrics: MetricsService,
    // The worker-only deployments still get a health endpoint even without a pool.
    @Optional() private readonly database?: Database,
  ) {}

  @Get('health')
  async health(): Promise<HealthResponse> {
    return this.readiness();
  }

  @Get('health/live')
  live(): { status: 'UP' } {
    return { status: 'UP' };
  }

  @Get('health/ready')
  async readiness(): Promise<HealthResponse> {
    const database = await this.probeDatabase();
    return {
      status: database === 'DOWN' ? 'DOWN' : 'UP',
      service: this.options.serviceName,
      checks: { database },
    };
  }

  @Get('metrics')
  @HttpCode(HttpStatus.OK)
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  async prometheus(): Promise<string> {
    return this.metrics.scrape();
  }

  private async probeDatabase(): Promise<'UP' | 'DOWN'> {
    if (!this.database) {
      return 'UP';
    }
    try {
      await this.database.ping();
      return 'UP';
    } catch {
      return 'DOWN';
    }
  }
}
