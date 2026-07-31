import { Module } from '@nestjs/common';
import { loadConfig } from '../config';
import { SNS_OPTIONS, SnsPublisher } from '../messaging/sns.publisher';
import { OUTBOX_OPTIONS, OutboxPublisher } from './outbox.publisher';
import { OutboxRepository } from './outbox.repository';

const config = loadConfig();

@Module({
  providers: [
    OutboxRepository,
    OutboxPublisher,
    SnsPublisher,
    {
      provide: SNS_OPTIONS,
      useValue: {
        region: config.awsRegion,
        topicArn: config.snsTopicArn,
        ...(config.awsEndpoint !== undefined ? { endpoint: config.awsEndpoint } : {}),
      },
    },
    {
      provide: OUTBOX_OPTIONS,
      useValue: { batchSize: config.outboxBatchSize, enabled: config.outboxEnabled },
    },
  ],
  exports: [OutboxRepository, OutboxPublisher],
})
export class OutboxModule {}
