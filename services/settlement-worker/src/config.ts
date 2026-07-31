import { env, envBool, envInt } from '@paylane/platform';

export interface SettlementConfig {
  serviceName: string;
  port: number;
  databaseUrl: string;
  /** Shares the ledger's Postgres instance, isolated in its own schema. */
  schema: string;
  maxPoolSize: number;
  awsRegion: string;
  awsEndpoint: string | undefined;
  sqsQueueUrl: string;
  sqsEnabled: boolean;
  sqsWaitTimeSeconds: number;
  sqsMaxMessages: number;
  ledgerBaseUrl: string;
  ledgerTimeoutMs: number;
}

export function loadConfig(): SettlementConfig {
  const awsEndpoint = env('AWS_ENDPOINT', '');
  return Object.freeze({
    serviceName: 'settlement-worker',
    port: envInt('PORT', 8083),
    databaseUrl: env('SETTLEMENT_DB_URL', 'postgres://paylane:paylane@localhost:5433/ledger'),
    schema: env('SETTLEMENT_DB_SCHEMA', 'settlement'),
    maxPoolSize: envInt('DB_POOL_MAX', 10),
    awsRegion: env('AWS_REGION', 'ap-southeast-2'),
    awsEndpoint: awsEndpoint === '' ? undefined : awsEndpoint,
    sqsQueueUrl: env(
      'PAYLANE_SQS_QUEUE_URL',
      'http://localhost:4566/000000000000/settlement-queue',
    ),
    sqsEnabled: envBool('SQS_ENABLED', true),
    sqsWaitTimeSeconds: envInt('SQS_WAIT_SECONDS', 20),
    sqsMaxMessages: envInt('SQS_MAX_MESSAGES', 10),
    ledgerBaseUrl: env('PAYLANE_LEDGER_URL', 'http://localhost:8082'),
    ledgerTimeoutMs: envInt('LEDGER_TIMEOUT_MS', 5000),
  });
}
