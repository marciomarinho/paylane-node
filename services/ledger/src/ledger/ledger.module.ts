import { Module } from '@nestjs/common';
import { LedgerController } from './ledger.controller';
import { LedgerRepository } from './ledger.repository';
import { LedgerService } from './ledger.service';

/**
 * The ledger feature module: controller → service → repository, wired by constructor injection.
 * `Database`, `EventBus` and `MetricsService` come from the global platform modules, which is why
 * nothing infrastructural is declared here.
 */
@Module({
  controllers: [LedgerController],
  providers: [LedgerService, LedgerRepository],
  exports: [LedgerService],
})
export class LedgerModule {}
