import { feeFor, FIXED_FEE_MINOR, VARIABLE_FEE_RATE } from '@paylane/platform';

/**
 * The platform's take rate: 2.9% + 30c per captured payment, rounded to the nearest cent.
 *
 * The arithmetic lives in `@paylane/platform` because reconciliation and the ledger's property test
 * must agree with it exactly — a fee model implemented twice is a fee model that will diverge, and
 * the failure mode is a batch that never reconciles.
 */
export const FeePolicy = {
  fixedFeeMinor: FIXED_FEE_MINOR,
  variableRate: VARIABLE_FEE_RATE,

  feeFor(amountMinor: number): number {
    return feeFor(amountMinor);
  },

  /**
   * What the merchant is owed for one payment.
   *
   * Can legitimately be zero: at 31c the fee (round(0.899) + 30 = 31) consumes the whole payment.
   * That edge case is why the ledger client omits zero legs and the batch logic tolerates a zero
   * payout instead of assuming money always moves.
   */
  netFor(amountMinor: number): number {
    return amountMinor - feeFor(amountMinor);
  },
} as const;
