import fc from 'fast-check';
import { feeFor } from '@paylane/platform';
import { JournalEntry } from './journal-entry';
import { Posting } from './posting';

/**
 * Property-based exhibit: for **any** random sequence of captures and payouts, the books balance.
 *
 * This is the test that earns the design its confidence. Example-based tests prove the cases someone
 * thought of; this one asserts the invariant over an arbitrary stream of amounts, including the
 * awkward tail — a 1c payment whose fee exceeds it, a fee that exactly consumes the payment, amounts
 * that make the 2.9% land on a rounding boundary. Every `JournalEntry` must balance (or construction
 * throws), and the aggregate across all accounts must net to zero: money is only ever moved between
 * accounts, never created.
 *
 * It is the direct counterpart of the jqwik property in the Java build.
 */
describe('ledger invariants (property-based)', () => {
  const applyEntry = (balances: Map<string, number>, entry: JournalEntry): void => {
    let entrySum = 0;
    for (const posting of entry.postings) {
      balances.set(
        posting.accountCode,
        (balances.get(posting.accountCode) ?? 0) + posting.amountMinor,
      );
      entrySum += posting.amountMinor;
    }
    expect(entrySum).toBe(0);
  };

  it('nets to zero for any sequence of captures and payouts', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 500_000 }), { minLength: 1, maxLength: 40 }),
        (amounts) => {
          const balances = new Map<string, number>();

          amounts.forEach((amountMinor, index) => {
            const fee = feeFor(amountMinor);
            const net = amountMinor - fee;

            // Capture: the scheme owes us the gross, we owe the merchant the net, we earn the fee.
            // For a tiny payment the fee can equal the amount (net === 0) — a zero leg is not a
            // posting, so it is omitted and the entry still balances on the remaining legs.
            const captureLegs = [new Posting('scheme_receivable', amountMinor)];
            if (net !== 0) {
              captureLegs.push(new Posting('merchant_payable', -net));
            }
            captureLegs.push(new Posting('platform_fees', -fee));
            applyEntry(balances, new JournalEntry(`cap-${String(index)}`, 'capture', captureLegs));

            // Payout: settle what we owe out of cash. Nothing to pay when net === 0.
            if (net !== 0) {
              applyEntry(
                balances,
                new JournalEntry(`pay-${String(index)}`, 'payout', [
                  new Posting('merchant_payable', net),
                  new Posting('cash', -net),
                ]),
              );
            }
          });

          const total = [...balances.values()].reduce((sum, value) => sum + value, 0);
          expect(total).toBe(0);
          // The liability must clear completely once every capture has been paid out.
          expect(balances.get('merchant_payable') ?? 0).toBe(0);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('holds for amounts small enough that the fee swallows them whole', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 31 }), (amountMinor) => {
        const fee = feeFor(amountMinor);
        // Below 31c the fee exceeds the payment, so the platform would be paying to be paid. The
        // ledger has nothing to say about that commercially — but the entry must still balance.
        const net = amountMinor - fee;
        const legs = [new Posting('scheme_receivable', amountMinor)];
        if (net !== 0) {
          legs.push(new Posting('merchant_payable', -net));
        }
        legs.push(new Posting('platform_fees', -fee));

        const entry = new JournalEntry(`tiny-${String(amountMinor)}`, 'capture', legs);
        expect(entry.postings.reduce((sum, posting) => sum + posting.amountMinor, 0)).toBe(0);
      }),
      { numRuns: 31 },
    );
  });
});
