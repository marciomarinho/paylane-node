import { BadRequestError, ConflictError } from '@paylane/platform';

/** No `Idempotency-Key` header on a write. Refused rather than defaulted. */
export class MissingIdempotencyKeyError extends BadRequestError {
  constructor() {
    super('Idempotency-Key header is required on this request');
  }
}

/** Key reused with a different request body — a client bug we refuse to paper over. */
export class IdempotencyConflictError extends ConflictError {
  constructor(key: string) {
    super(`Idempotency-Key '${key}' was already used with a different request`);
  }
}

/**
 * The key is claimed but its response has not committed yet: a concurrent duplicate is still in
 * flight. A 409 tells the client to retry, which is honest — we do not know the outcome yet, and
 * inventing one would be worse than saying so.
 */
export class IdempotencyInProgressError extends ConflictError {
  constructor(key: string) {
    super(`a request with Idempotency-Key '${key}' is still in progress`);
  }
}
