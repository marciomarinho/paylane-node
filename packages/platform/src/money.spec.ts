import { feeFor, formatMinor, parseExactInteger, PrecisionLossError } from './money';

/**
 * Money is the one thing in this system that must never be approximately right, and on a runtime
 * where every number is a double that deserves tests of its own.
 */
describe('parseExactInteger', () => {
  it('reads a BIGINT string as an exact number', () => {
    expect(parseExactInteger('12000')).toBe(12000);
    expect(parseExactInteger('-9680')).toBe(-9680);
    expect(parseExactInteger('0')).toBe(0);
  });

  it('passes null through', () => {
    expect(parseExactInteger(null)).toBeNull();
  });

  it('reads the largest exactly-representable integer', () => {
    expect(parseExactInteger('9007199254740991')).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('throws rather than silently losing cents past 2^53', () => {
    // A quiet Number() here would return 9007199254740992 — the wrong balance, forever.
    expect(() => parseExactInteger('9007199254740993')).toThrow(PrecisionLossError);
    expect(() => parseExactInteger('-9007199254740993')).toThrow(PrecisionLossError);
  });
});

describe('feeFor', () => {
  it('charges 2.9% + 30c, rounded to the nearest cent', () => {
    expect(feeFor(10_000)).toBe(320); // 290 + 30
    expect(feeFor(5_000)).toBe(175); // 145 + 30
    expect(feeFor(8_000)).toBe(262); // 232 + 30
    expect(feeFor(12_000)).toBe(378); // 348 + 30
  });

  it('rounds half up on the .5 boundary, matching the JVM implementation', () => {
    // 1000 * 0.029 = 29 exactly; 1050 * 0.029 = 30.45 -> 30; 1500 * 0.029 = 43.5 -> 44.
    expect(feeFor(1_000)).toBe(59);
    expect(feeFor(1_050)).toBe(60);
    expect(feeFor(1_500)).toBe(74);
  });

  it('can consume a tiny payment entirely, leaving nothing to pay out', () => {
    // 31c: round(0.899) = 1, + 30 = 31. Net is zero — the edge case the ledger client and the
    // batch logic both have to tolerate rather than assume money always moves.
    expect(feeFor(31)).toBe(31);
    expect(31 - feeFor(31)).toBe(0);
  });

  it('never returns a fractional cent, for any amount', () => {
    for (let amount = 1; amount <= 5_000; amount += 7) {
      expect(Number.isInteger(feeFor(amount))).toBe(true);
    }
  });

  it('rejects a non-integer amount instead of quietly rounding it', () => {
    expect(() => feeFor(12.5)).toThrow(/exact integer/);
  });
});

describe('formatMinor', () => {
  it('renders minor units as currency', () => {
    expect(formatMinor(12_000)).toBe('$120.00');
    expect(formatMinor(0)).toBe('$0.00');
  });

  it('never renders negative zero', () => {
    expect(formatMinor(-0)).toBe('$0.00');
  });
});
