import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { DatabaseModule, ObservabilityModule } from '@paylane/platform';
import { loadConfig } from './config';
import { SettlementModule } from './settlement/settlement.module';

const config = loadConfig();

@Module({
  imports: [
    DatabaseModule.forRoot({
      connectionString: config.databaseUrl,
      // Every connection resolves unqualified tables to the settlement schema first, so this
      // service can share the ledger's database without ever naming a ledger table.
      searchPath: `${config.schema},public`,
      maxPoolSize: config.maxPoolSize,
      applicationName: config.serviceName,
    }),
    ObservabilityModule.forRoot({ serviceName: config.serviceName }),
    // Drives the nightly settlement cron.
    ScheduleModule.forRoot(),
    SettlementModule,
  ],
})
export class AppModule {
  static readonly config = config;
}
