import { env, envBool, envInt } from '@paylane/platform';

/** Which HTTP adapter Nest binds. See ADR 003 — the same application code runs on either. */
export type HttpAdapterName = 'express' | 'fastify';

export interface PaymentApiConfig {
  serviceName: string;
  port: number;
  httpAdapter: HttpAdapterName;
  databaseUrl: string;
  maxPoolSize: number;
  awsRegion: string;
  awsEndpoint: string | undefined;
  snsTopicArn: string;
  outboxBatchSize: number;
  outboxEnabled: boolean;
}

export function loadConfig(): PaymentApiConfig {
  const adapter = env('HTTP_ADAPTER', 'express');
  if (adapter !== 'express' && adapter !== 'fastify') {
    throw new Error(`HTTP_ADAPTER must be 'express' or 'fastify', got '${adapter}'`);
  }
  const awsEndpoint = env('AWS_ENDPOINT', '');

  return Object.freeze({
    serviceName: 'payment-api',
    port: envInt('PORT', 8081),
    httpAdapter: adapter,
    databaseUrl: env('PAYMENT_DB_URL', 'postgres://paylane:paylane@localhost:5432/payment'),
    maxPoolSize: envInt('DB_POOL_MAX', 20),
    awsRegion: env('AWS_REGION', 'ap-southeast-2'),
    awsEndpoint: awsEndpoint === '' ? undefined : awsEndpoint,
    snsTopicArn: env(
      'PAYLANE_SNS_TOPIC_ARN',
      'arn:aws:sns:ap-southeast-2:000000000000:payment-events',
    ),
    outboxBatchSize: envInt('OUTBOX_BATCH_SIZE', 50),
    outboxEnabled: envBool('OUTBOX_ENABLED', true),
  });
}
