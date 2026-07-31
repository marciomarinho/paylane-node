import { FeePolicy } from './fee-policy';

/**
 * The fee model, restated at the boundary that uses it.
 *
 * These are the numbers reconciliation compares against, so if the policy and the recorded fee ever
 * disagree every batch is parked. Pinning the arithmetic here is what makes that a real check rather
 * than a tautology.
 */
describe('FeePolicy', () => {
  it('is 2.9% + 30c', () => {
    expect(FeePolicy.variableRate).toBe(0.029);
    expect(FeePolicy.fixedFeeMinor).toBe(30);
  });

  it('matches the fees the settlement tests assert', () => {
    expect(FeePolicy.feeFor(10_000)).toBe(320);
    expect(FeePolicy.feeFor(5_000)).toBe(175);
    expect(FeePolicy.feeFor(8_000)).toBe(262);
    expect(FeePolicy.feeFor(12_000)).toBe(378);
  });

  it('computes the merchant net', () => {
    expect(FeePolicy.netFor(10_000)).toBe(9_680);
    expect(FeePolicy.netFor(12_000)).toBe(11_622);
  });

  /** The zero-payout edge case the batch logic and the ledger client both have to tolerate. */
  it('can leave nothing to pay out', () => {
    expect(FeePolicy.feeFor(31)).toBe(31);
    expect(FeePolicy.netFor(31)).toBe(0);
  });

  it('goes negative below the break-even point, which the ledger still balances', () => {
    // Under 31c the platform is paying to be paid. Commercially odd, arithmetically fine.
    expect(FeePolicy.netFor(1)).toBeLessThan(0);
  });

  it('never returns a fractional fee', () => {
    for (let amount = 1; amount <= 10_000; amount += 13) {
      expect(Number.isInteger(FeePolicy.feeFor(amount))).toBe(true);
    }
  });

  it('is monotonic — a larger payment never costs less', () => {
    let previous = FeePolicy.feeFor(1);
    for (let amount = 2; amount <= 5_000; amount++) {
      const fee = FeePolicy.feeFor(amount);
      expect(fee).toBeGreaterThanOrEqual(previous);
      previous = fee;
    }
  });
});
