import { Module } from '@nestjs/common';
import { DatabaseModule, ObservabilityModule } from '@paylane/platform';
import { loadConfig } from './config';
import { LedgerModule } from './ledger/ledger.module';

const config = loadConfig();

/**
 * Application composition root. Two global platform modules provide the infrastructure
 * (`Database`, `/health`, `/metrics`, `/events`, RFC 7807 error mapping), and one feature module
 * provides the domain.
 */
@Module({
  imports: [
    DatabaseModule.forRoot({
      connectionString: config.databaseUrl,
      maxPoolSize: config.maxPoolSize,
      applicationName: config.serviceName,
    }),
    ObservabilityModule.forRoot({ serviceName: config.serviceName }),
    LedgerModule,
  ],
})
export class AppModule {
  static readonly config = config;
}
