import { env, envInt } from '@paylane/platform';

/**
 * All configuration in one frozen object, read once at boot. Anything missing or malformed fails
 * the process immediately instead of surfacing on the first request.
 */
export interface LedgerConfig {
  serviceName: string;
  port: number;
  databaseUrl: string;
  /** SERIALIZABLE + retry is the concurrency model, so keep the pool modest — see ADR 002. */
  maxPoolSize: number;
}

export function loadConfig(): LedgerConfig {
  return Object.freeze({
    serviceName: 'ledger',
    port: envInt('PORT', 8082),
    databaseUrl: env('LEDGER_DB_URL', 'postgres://paylane:paylane@localhost:5433/ledger'),
    maxPoolSize: envInt('DB_POOL_MAX', 10),
  });
}
