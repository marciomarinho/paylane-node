import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { DatabaseModule, ObservabilityModule } from '@paylane/platform';
import { loadConfig } from './config';
import { PaymentsModule } from './payments/payments.module';

const config = loadConfig();

@Module({
  imports: [
    DatabaseModule.forRoot({
      connectionString: config.databaseUrl,
      maxPoolSize: config.maxPoolSize,
      applicationName: config.serviceName,
    }),
    ObservabilityModule.forRoot({ serviceName: config.serviceName }),
    // Drives the outbox poller.
    ScheduleModule.forRoot(),
    PaymentsModule,
  ],
})
export class AppModule {
  static readonly config = config;
}
