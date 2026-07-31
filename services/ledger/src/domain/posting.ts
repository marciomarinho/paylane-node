import { BadRequestError } from '@paylane/platform';

/**
 * A single leg of a journal entry. `amountMinor` is a signed value in minor units (cents):
 * a positive amount **debits** the account, a negative amount **credits** it.
 *
 * A zero posting is rejected rather than tolerated. It carries no information, and allowing it
 * would let an "entry" of two zero legs balance vacuously — which is precisely the kind of
 * technically-valid nonsense the balance invariant exists to keep out of the books.
 */
export class Posting {
  readonly accountCode: string;
  readonly amountMinor: number;

  constructor(accountCode: string, amountMinor: number) {
    if (accountCode.trim() === '') {
      throw new BadRequestError('posting.accountCode is required');
    }
    if (!Number.isSafeInteger(amountMinor)) {
      throw new BadRequestError(
        `posting.amountMinor must be an exact integer in minor units, got ${amountMinor}`,
      );
    }
    if (amountMinor === 0) {
      throw new BadRequestError('posting.amountMinor must be non-zero');
    }
    this.accountCode = accountCode;
    this.amountMinor = amountMinor;
    Object.freeze(this);
  }

  get isDebit(): boolean {
    return this.amountMinor > 0;
  }
}
