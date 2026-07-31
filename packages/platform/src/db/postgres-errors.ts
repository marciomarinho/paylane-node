/**
 * Postgres error classification. We branch on SQLSTATE, never on message text — messages are
 * localised and change between versions, SQLSTATEs are contract.
 */

export const SQLSTATE = {
  UNIQUE_VIOLATION: '23505',
  FOREIGN_KEY_VIOLATION: '23503',
  CHECK_VIOLATION: '23514',
  SERIALIZATION_FAILURE: '40001',
  DEADLOCK_DETECTED: '40P01',
  RAISE_EXCEPTION: 'P0001',
} as const;

interface PostgresError {
  code: string;
  constraint?: string;
  detail?: string;
  message: string;
}

/** Narrow an unknown thrown value to something carrying a SQLSTATE. */
export function asPostgresError(error: unknown): PostgresError | null {
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string' &&
    'message' in error
  ) {
    return error as unknown as PostgresError;
  }
  return null;
}

export function sqlState(error: unknown): string | null {
  return asPostgresError(error)?.code ?? null;
}

/**
 * True when Postgres aborted the transaction because it could not serialize it. Under
 * SERIALIZABLE isolation this is expected under contention and the correct response is to retry
 * the whole transaction — see ADR 002.
 */
export function isSerializationFailure(error: unknown): boolean {
  const code = sqlState(error);
  return code === SQLSTATE.SERIALIZATION_FAILURE || code === SQLSTATE.DEADLOCK_DETECTED;
}

export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  const pg = asPostgresError(error);
  if (pg?.code !== SQLSTATE.UNIQUE_VIOLATION) {
    return false;
  }
  return constraint === undefined || pg.constraint === constraint;
}

/** A `RAISE EXCEPTION` from one of the ledger's invariant triggers. */
export function isTriggerViolation(error: unknown): boolean {
  const code = sqlState(error);
  return code === SQLSTATE.RAISE_EXCEPTION || code === SQLSTATE.CHECK_VIOLATION;
}
