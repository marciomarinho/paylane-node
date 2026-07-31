/** Emit the OpenAPI document from the controllers' decorators, without a database or a port. */
import 'reflect-metadata';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { EventBus, EventsController } from '@paylane/platform';
import { SettlementController } from './settlement/settlement.controller';
import { SettlementService } from './settlement/settlement.service';

@Module({
  controllers: [SettlementController, EventsController],
  providers: [
    { provide: SettlementService, useValue: {} },
    { provide: EventBus, useValue: new EventBus() },
  ],
})
class SpecModule {}

async function emit(): Promise<void> {
  const app = await NestFactory.create(SpecModule, { logger: false });
  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('paylane settlement-worker')
      .setDescription(
        'Consumes `payment.captured` at-least-once from SQS and dedupes to effectively-once, ' +
          'batches per merchant, reconciles `Σpayments − fees = payout`, and posts payouts to the ledger.',
      )
      .setVersion('1.0.0')
      .addTag('settlements')
      .addTag('events')
      .build(),
  );
  await app.close();

  const target = join(__dirname, '..', '..', '..', 'openapi', 'settlement.json');
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, `${JSON.stringify(document, null, 2)}\n`, 'utf8');
  console.warn(`wrote ${target}`);
}

void emit().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
