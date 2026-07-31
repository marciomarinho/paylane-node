/**
 * Domain errors carry their own HTTP status so services throw meaning, not transport. The
 * exception filter turns them into RFC 7807 problem+json — the same contract the Spring version
 * produced with `ProblemDetail`.
 */
export abstract class DomainError extends Error {
  abstract readonly status: number;

  /** Stable machine-readable slug, used as the problem `type` suffix. */
  abstract readonly code: string;

  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

/** 400 — the request cannot be understood or violates a domain precondition. */
export class BadRequestError extends DomainError {
  readonly status = 400;
  readonly code = 'bad-request';
}

/** 404 — the aggregate does not exist. */
export class NotFoundError extends DomainError {
  readonly status = 404;
  readonly code = 'not-found';

  constructor(kind: string, id: string) {
    super(`unknown ${kind}: ${id}`);
  }
}

/** 409 — the request conflicts with current state (illegal transition, reused key). */
export class ConflictError extends DomainError {
  readonly status = 409;
  readonly code = 'conflict';
}

/** 422 — well-formed, but references something the domain cannot act on. */
export class UnprocessableError extends DomainError {
  readonly status = 422;
  readonly code = 'unprocessable-entity';
}
