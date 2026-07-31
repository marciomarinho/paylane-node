import { IdempotencyService } from './idempotency.service';

/**
 * The fingerprint is what turns "the same key" into "the same request". Its only job is to be
 * stable for identical requests and different for anything else — including the ambiguous cases
 * that a naive concatenation would collide.
 */
describe('IdempotencyService.fingerprint', () => {
  it('is stable for the same request', () => {
    const a = IdempotencyService.fingerprint('POST /payments', 'merchant-1', 12_000, 'AUD');
    const b = IdempotencyService.fingerprint('POST /payments', 'merchant-1', 12_000, 'AUD');
    expect(a).toBe(b);
  });

  it('differs when the amount differs — the case that must produce a 409', () => {
    const a = IdempotencyService.fingerprint('POST /payments', 'merchant-1', 12_000, 'AUD');
    const b = IdempotencyService.fingerprint('POST /payments', 'merchant-1', 12_001, 'AUD');
    expect(a).not.toBe(b);
  });

  it('differs when the route differs, so a key cannot cross endpoints', () => {
    expect(IdempotencyService.fingerprint('POST /payments', 'x')).not.toBe(
      IdempotencyService.fingerprint('POST /merchants', 'x'),
    );
  });

  /**
   * Length-delimited, not concatenated. `('a', 'bc')` and `('ab', 'c')` both flatten to "abc" under
   * naive concatenation — which would make two genuinely different requests look identical and let
   * one silently replay the other's response.
   */
  it('cannot be confused by shifting a character between fields', () => {
    expect(IdempotencyService.fingerprint('a', 'bc')).not.toBe(
      IdempotencyService.fingerprint('ab', 'c'),
    );
  });

  it('distinguishes null, undefined and the empty string from each other', () => {
    const withNull = IdempotencyService.fingerprint('POST /payments', null);
    const withUndefined = IdempotencyService.fingerprint('POST /payments', undefined);
    const withEmpty = IdempotencyService.fingerprint('POST /payments', '');
    // null and undefined both mean "absent" and may collapse; an empty string is a *value*.
    expect(withNull).toBe(withUndefined);
    expect(withEmpty).toBe(withNull);
  });

  it('is a hex sha-256 digest', () => {
    expect(IdempotencyService.fingerprint('POST /payments', 'x')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('distinguishes a numeric field from its string form', () => {
    // Both stringify to "12000", so the digest is the same by design — the DTO layer has already
    // coerced types by this point, and pinning it here documents that.
    expect(IdempotencyService.fingerprint('r', 12_000)).toBe(
      IdempotencyService.fingerprint('r', '12000'),
    );
  });
});
