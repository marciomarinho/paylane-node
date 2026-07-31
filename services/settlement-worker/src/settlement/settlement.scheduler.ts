import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { SettlementService } from './settlement.service';

/**
 * Nightly settlement run at 02:00. On-demand runs go through the controller against the same
 * service method, so there is exactly one implementation of "settle" to reason about.
 */
@Injectable()
export class SettlementScheduler {
  private readonly logger = new Logger(SettlementScheduler.name);

  constructor(private readonly settlement: SettlementService) {}

  @Cron('0 0 2 * * *', { name: 'nightly-settlement' })
  async nightlyRun(): Promise<void> {
    try {
      const batches = await this.settlement.runSettlement();
      this.logger.log(`nightly settlement run created ${String(batches.length)} batch(es)`);
    } catch (error) {
      // A thrown error in a scheduled job would otherwise become an unhandled rejection.
      this.logger.error(
        `nightly settlement run failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
