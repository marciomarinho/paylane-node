/**
 * Money is signed integer **minor units** (cents) everywhere in paylane. No floats, no decimal
 * library, no rounding drift: a payment of A$120.00 is the number `12000`.
 *
 * The Node-specific hazard the JVM does not have is that `number` is a double, so an integer is
 * only exact below 2^53. Postgres `BIGINT` therefore arrives as a *string* from `pg` by default,
 * and {@link configureMoneyTypeParsers} installs a parser that converts it and refuses anything
 * that would silently lose precision — a loud failure instead of a wrong balance.
 */
import { types as pgTypes } from 'pg';

/** Postgres OIDs whose values are integers wider than int4. */
const OID_INT8 = 20;
const OID_NUMERIC = 1700;

export class PrecisionLossError extends Error {
  constructor(raw: string) {
    super(
      `refusing to read '${raw}' as a JavaScript number: outside the safe integer range ` +
        `(±2^53). Money must stay exact — read this column as a string or BigInt instead.`,
    );
    this.name = 'PrecisionLossError';
  }
}

/** Parse a Postgres BIGINT into an exact `number`, or throw rather than lose cents. */
export function parseExactInteger(raw: string | null): number | null {
  if (raw === null) {
    return null;
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    throw new PrecisionLossError(raw);
  }
  return value;
}

let configured = false;

/**
 * Install the BIGINT parser process-wide. Idempotent, and called by `DatabaseModule` so services
 * never have to remember. NUMERIC is deliberately left as a string: nothing in paylane stores
 * money as NUMERIC, and a silent float conversion there would be exactly the bug this avoids.
 */
export function configureMoneyTypeParsers(): void {
  if (configured) {
    return;
  }
  pgTypes.setTypeParser(OID_INT8, parseExactInteger as (value: string) => number);
  pgTypes.setTypeParser(OID_NUMERIC, (value: string) => value);
  configured = true;
}

/** The platform take rate: 2.9% + 30c per captured payment, rounded to the nearest cent. */
export const FIXED_FEE_MINOR = 30;
export const VARIABLE_FEE_RATE = 0.029;

/**
 * Fee for one captured payment, in minor units.
 *
 * `Math.round` here matches the JVM `Math.round` in the original: half-up on the .5 boundary.
 * The multiplication is the only place a float touches money, and the result is immediately
 * rounded back to an integer, so no fraction of a cent survives into the ledger.
 */
export function feeFor(amountMinor: number): number {
  assertMinorUnits(amountMinor);
  return Math.round(amountMinor * VARIABLE_FEE_RATE) + FIXED_FEE_MINOR;
}

export function assertMinorUnits(value: number): void {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`amount must be an exact integer in minor units, got ${value}`);
  }
}

/** Render minor units for humans (logs, demo scripts). Presentation only — never fed back in. */
export function formatMinor(minor: number, currency = 'AUD'): string {
  return new Intl.NumberFormat('en-AU', { style: 'currency', currency }).format(
    minor === 0 ? 0 : minor / 100,
  );
}
