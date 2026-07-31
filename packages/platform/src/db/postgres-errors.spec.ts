import {
  asPostgresError,
  isSerializationFailure,
  isTriggerViolation,
  isUniqueViolation,
  sqlState,
  SQLSTATE,
} from './postgres-errors';

/**
 * Error classification decides whether a transaction is retried, a 409 is returned, or the request
 * fails outright — so getting it wrong means either a lost payment or an infinite retry loop. It
 * branches on SQLSTATE rather than message text, and these tests pin that.
 */
describe('postgres error classification', () => {
  const pgError = (code: string, extra: Record<string, string> = {}): unknown =>
    Object.assign(new Error(`boom ${code}`), { code, ...extra });

  describe('asPostgresError', () => {
    it('narrows a driver error', () => {
      expect(asPostgresError(pgError('23505'))?.code).toBe('23505');
    });

    it('returns null for anything else', () => {
      expect(asPostgresError(new Error('plain'))).toBeNull();
      expect(asPostgresError('a string')).toBeNull();
      expect(asPostgresError(null)).toBeNull();
      expect(asPostgresError(undefined)).toBeNull();
      expect(asPostgresError({ code: 42 })).toBeNull();
    });
  });

  describe('isSerializationFailure', () => {
    it('recognises a serialization failure — the signal to retry', () => {
      expect(isSerializationFailure(pgError(SQLSTATE.SERIALIZATION_FAILURE))).toBe(true);
    });

    it('recognises a deadlock, which is also safe to retry here', () => {
      expect(isSerializationFailure(pgError(SQLSTATE.DEADLOCK_DETECTED)).valueOf()).toBe(true);
    });

    /** Retrying a constraint violation would loop forever; it must not be misread as transient. */
    it('does not treat a constraint violation as retryable', () => {
      expect(isSerializationFailure(pgError(SQLSTATE.UNIQUE_VIOLATION))).toBe(false);
      expect(isSerializationFailure(pgError(SQLSTATE.CHECK_VIOLATION))).toBe(false);
      expect(isSerializationFailure(new Error('connection reset'))).toBe(false);
    });
  });

  describe('isUniqueViolation', () => {
    it('recognises a unique violation', () => {
      expect(isUniqueViolation(pgError(SQLSTATE.UNIQUE_VIOLATION))).toBe(true);
    });

    it('can be narrowed to a named constraint', () => {
      const error = pgError(SQLSTATE.UNIQUE_VIOLATION, {
        constraint: 'journal_entry_external_ref_key',
      });
      expect(isUniqueViolation(error, 'journal_entry_external_ref_key')).toBe(true);
      expect(isUniqueViolation(error, 'some_other_key')).toBe(false);
    });

    it('is false for other codes', () => {
      expect(isUniqueViolation(pgError(SQLSTATE.FOREIGN_KEY_VIOLATION))).toBe(false);
    });
  });

  describe('isTriggerViolation', () => {
    it('recognises a RAISE EXCEPTION from an invariant trigger', () => {
      expect(isTriggerViolation(pgError(SQLSTATE.RAISE_EXCEPTION))).toBe(true);
      expect(isTriggerViolation(pgError(SQLSTATE.CHECK_VIOLATION))).toBe(true);
    });

    it('is false for a serialization failure', () => {
      expect(isTriggerViolation(pgError(SQLSTATE.SERIALIZATION_FAILURE))).toBe(false);
    });
  });

  describe('sqlState', () => {
    it('extracts the code, or null', () => {
      expect(sqlState(pgError('40001'))).toBe('40001');
      expect(sqlState(new Error('nope'))).toBeNull();
    });
  });
});
