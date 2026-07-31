import { Module } from '@nestjs/common';
import { loadConfig } from '../config';
import { LEDGER_OPTIONS, LedgerClient } from '../ledger/ledger.client';
import { SQS_OPTIONS, SqsConsumer } from '../messaging/sqs.consumer';
import { ProcessedMessageRepository } from './processed-message.repository';
import { SettlementController } from './settlement.controller';
import { SettlementRepository } from './settlement.repository';
import { SettlementScheduler } from './settlement.scheduler';
import { SettlementService } from './settlement.service';

const config = loadConfig();

@Module({
  controllers: [SettlementController],
  providers: [
    SettlementService,
    SettlementRepository,
    ProcessedMessageRepository,
    SettlementScheduler,
    LedgerClient,
    SqsConsumer,
    {
      provide: LEDGER_OPTIONS,
      useValue: { baseUrl: config.ledgerBaseUrl, timeoutMs: config.ledgerTimeoutMs },
    },
    {
      provide: SQS_OPTIONS,
      useValue: {
        region: config.awsRegion,
        queueUrl: config.sqsQueueUrl,
        ...(config.awsEndpoint !== undefined ? { endpoint: config.awsEndpoint } : {}),
        waitTimeSeconds: config.sqsWaitTimeSeconds,
        maxMessages: config.sqsMaxMessages,
        enabled: config.sqsEnabled,
      },
    },
  ],
  exports: [SettlementService],
})
export class SettlementModule {}
