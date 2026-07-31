/**
 * The four account classes this ledger uses. Sign convention is uniform across all of them —
 * a posting is signed, positive debits and negative credits — so "which side is normal for this
 * type" is a *presentation* question, never an arithmetic one.
 */
export const ACCOUNT_TYPES = ['ASSET', 'LIABILITY', 'REVENUE', 'EQUITY'] as const;

export type AccountType = (typeof ACCOUNT_TYPES)[number];

export function isAccountType(value: string): value is AccountType {
  return (ACCOUNT_TYPES as readonly string[]).includes(value);
}
