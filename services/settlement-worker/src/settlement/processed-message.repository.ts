import { Injectable } from '@nestjs/common';
import { Database } from '@paylane/platform';

@Injectable()
export class ProcessedMessageRepository {
  constructor(private readonly db: Database) {}

  /**
   * Record that a message key was handled.
   *
   * Returns `true` the first time (proceed) and `false` if it was already processed (a redelivery to
   * swallow). This one insert is what turns at-least-once *delivery* into effectively-once
   * *processing* — and it works because it commits in the same transaction as the effects it guards,
   * so there is no state in which the marker exists but the settlement item does not.
   */
  async markProcessed(messageKey: string): Promise<boolean> {
    const inserted = await this.db.execute(
      `INSERT INTO processed_message (message_key) VALUES ($1)
       ON CONFLICT (message_key) DO NOTHING`,
      [messageKey],
    );
    return inserted === 1;
  }
}
