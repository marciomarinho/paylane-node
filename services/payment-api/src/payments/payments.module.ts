import { type MiddlewareConsumer, Module, type NestModule } from '@nestjs/common';
import { SchemeDelayMiddleware } from '../common/scheme-delay.middleware';
import { IdempotencyService } from '../idempotency/idempotency.service';
import { OutboxModule } from '../outbox/outbox.module';
import { MerchantRepository } from './merchant.repository';
import { PaymentRepository } from './payment.repository';
import { PaymentService } from './payment.service';
import { PaymentsController } from './payments.controller';
import { StreamController } from './stream.controller';

@Module({
  imports: [OutboxModule],
  // StreamController first, deliberately. Express matches routes in registration order, so
  // `GET /payments/:id` would otherwise shadow `/payments/stream` and reject it as a malformed
  // UUID. (Fastify's radix router prefers the static segment either way — this makes the two
  // adapters behave identically instead of only one of them being correct.)
  controllers: [StreamController, PaymentsController],
  providers: [PaymentService, PaymentRepository, MerchantRepository, IdempotencyService],
  exports: [PaymentService],
})
export class PaymentsModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    // Only the write paths the benchmark exercises; reads and the streams stay untouched.
    consumer.apply(SchemeDelayMiddleware).forRoutes(PaymentsController);
  }
}
