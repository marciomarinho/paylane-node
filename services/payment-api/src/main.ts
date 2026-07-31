import 'reflect-metadata';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { applyGlobalPipes, logStartup, migrate, serveOpenApi } from '@paylane/platform';
import { AppModule } from './app.module';
import { loadConfig, type PaymentApiConfig } from './config';
import { createFastifyAdapter, FASTIFY_APP_OPTIONS } from './http-adapter';

/**
 * The HTTP adapter is a runtime switch, not a second application.
 *
 * The JVM build answered "virtual threads or reactive?" by maintaining a byte-for-byte behavioural
 * twin of this service on a different stack. Here the equivalent question — Express or Fastify, i.e.
 * how much does the HTTP layer itself cost on an IO-bound path — is one environment variable over
 * *identical* domain code, because both adapters sit behind the same Nest abstraction. Same
 * benchmark, one codebase to keep honest. See ADR 003.
 */
async function createApp(config: PaymentApiConfig) {
  if (config.httpAdapter === 'fastify') {
    return NestFactory.create<NestFastifyApplication>(
      AppModule,
      createFastifyAdapter(),
      FASTIFY_APP_OPTIONS,
    );
  }
  return NestFactory.create(AppModule);
}

async function bootstrap(): Promise<void> {
  const config = loadConfig();

  await migrate({
    connectionString: config.databaseUrl,
    directory: join(__dirname, '..', 'migrations'),
  });

  const app = await createApp(config);
  applyGlobalPipes(app);
  serveOpenApi(app, {
    title: 'paylane payment-api',
    description:
      'Merchants and the payment lifecycle. Every write requires an `Idempotency-Key`; the key row ' +
      'and the effect commit in one transaction. `CREATED → AUTHORIZED → CAPTURED` is enforced by ' +
      'the aggregate, and capture emits `payment.captured` through a transactional outbox.',
    tags: ['payments', 'streaming', 'events'],
    ui: config.httpAdapter === 'express',
  });

  await app.listen(config.port, '0.0.0.0');
  logStartup(config.serviceName, config.port, [
    `adapter ${config.httpAdapter}`,
    `outbox poller ${config.outboxEnabled ? 'on' : 'off'}`,
  ]);
}

void bootstrap();
