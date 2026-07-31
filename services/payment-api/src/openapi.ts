/** Emit the OpenAPI document from the controllers' decorators, without a database or a port. */
import 'reflect-metadata';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Database, EventBus, EventsController } from '@paylane/platform';
import { IdempotencyService } from './idempotency/idempotency.service';
import { PaymentService } from './payments/payment.service';
import { PaymentsController } from './payments/payments.controller';
import { StreamController } from './payments/stream.controller';

@Module({
  controllers: [PaymentsController, StreamController, EventsController],
  providers: [
    { provide: PaymentService, useValue: {} },
    { provide: IdempotencyService, useValue: {} },
    { provide: Database, useValue: {} },
    { provide: EventBus, useValue: new EventBus() },
  ],
})
class SpecModule {}

async function emit(): Promise<void> {
  const app = await NestFactory.create(SpecModule, { logger: false });
  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('paylane payment-api')
      .setDescription(
        'Merchants and the payment lifecycle. Every write requires an `Idempotency-Key`; the key ' +
          'row and the effect commit in one transaction. `CREATED → AUTHORIZED → CAPTURED` is ' +
          'enforced by the aggregate, and capture emits `payment.captured` through a transactional outbox.',
      )
      .setVersion('1.0.0')
      .addTag('payments')
      .addTag('streaming')
      .addTag('events')
      .build(),
  );
  await app.close();

  const target = join(__dirname, '..', '..', '..', 'openapi', 'payment-api.json');
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, `${JSON.stringify(document, null, 2)}\n`, 'utf8');
  console.warn(`wrote ${target}`);
}

void emit().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
