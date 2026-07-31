import 'reflect-metadata';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { applyGlobalPipes, logStartup, migrate, serveOpenApi } from '@paylane/platform';
import { AppModule } from './app.module';
import { loadConfig } from './config';

async function bootstrap(): Promise<void> {
  const config = loadConfig();

  await migrate({
    connectionString: config.databaseUrl,
    directory: join(__dirname, '..', 'migrations'),
    schema: config.schema,
  });

  const app = await NestFactory.create(AppModule);
  applyGlobalPipes(app);
  serveOpenApi(app, {
    title: 'paylane settlement-worker',
    description:
      'Consumes `payment.captured` at-least-once from SQS and dedupes to effectively-once, batches ' +
      'per merchant, reconciles `Σpayments − fees = payout`, and posts payouts to the ledger. ' +
      'Messages that cannot be processed are left on the queue and redriven to a DLQ.',
    tags: ['settlements', 'events'],
  });

  await app.listen(config.port, '0.0.0.0');
  logStartup(config.serviceName, config.port, [
    `sqs ${config.sqsEnabled ? config.sqsQueueUrl : 'disabled'}`,
    `ledger ${config.ledgerBaseUrl}`,
  ]);
}

void bootstrap();
