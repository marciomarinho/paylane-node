/** Public surface of the shared platform package. */

export { configureMoneyTypeParsers, feeFor, formatMinor, parseExactInteger } from './money';
export { assertMinorUnits, FIXED_FEE_MINOR, PrecisionLossError, VARIABLE_FEE_RATE } from './money';

export { DatabaseModule } from './db/database.module';
export {
  DATABASE_OPTIONS,
  Database,
  type DatabaseOptions,
  type IsolationLevel,
  type TxOptions,
} from './db/database.service';
export { ReadOnly, Transactional } from './db/transactional.decorator';
export {
  bindTransactionRunner,
  currentTransactionRunner,
  type TransactionRunner,
  unbindTransactionRunner,
  usePassthroughTransactions,
} from './db/transaction-runner';
export { migrate, type MigrateOptions } from './db/migrator';
export {
  asPostgresError,
  isSerializationFailure,
  isTriggerViolation,
  isUniqueViolation,
  sqlState,
  SQLSTATE,
} from './db/postgres-errors';

export {
  BadRequestError,
  ConflictError,
  DomainError,
  NotFoundError,
  UnprocessableError,
} from './errors/domain-errors';
export { type ProblemDetail, ProblemDetailsFilter } from './errors/problem-details.filter';

export { EventBus, type EventSource, type PaylaneEvent } from './events/event-bus.service';
export { EventsController } from './events/events.controller';

export { ObservabilityModule } from './observability/observability.module';
export {
  MetricsService,
  OBSERVABILITY_OPTIONS,
  type ObservabilityOptions,
} from './observability/metrics.service';
export { startTracing } from './observability/tracing';
export {
  type Carrier,
  currentTraceId,
  injectTraceContext,
  withExtractedContext,
} from './observability/propagation';

export { env, envBool, envInt, requireEnv } from './config/env';
export {
  type ApiDocumentOptions,
  applyGlobalPipes,
  logStartup,
  serveOpenApi,
} from './http/bootstrap';
