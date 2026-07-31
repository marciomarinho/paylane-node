/**
 * Payment lifecycle. The legal transitions live here as one readable table, so both the aggregate
 * and any reader can ask the same question rather than each re-deriving the rules.
 *
 * ```
 *   CREATED ──▶ AUTHORIZED ──▶ CAPTURED ──▶ SETTLED
 *      │            │
 *      └────────────┴──▶ FAILED
 * ```
 */
export const PAYMENT_STATUSES = ['CREATED', 'AUTHORIZED', 'CAPTURED', 'SETTLED', 'FAILED'] as const;

export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

/**
 * `satisfies` rather than a bare annotation: TypeScript checks the table covers every status and
 * that no target is misspelled, while keeping the literal types for the readonly sets below.
 */
const TRANSITIONS = {
  CREATED: ['AUTHORIZED', 'FAILED'],
  AUTHORIZED: ['CAPTURED', 'FAILED'],
  CAPTURED: ['SETTLED'],
  SETTLED: [],
  FAILED: [],
} as const satisfies Record<PaymentStatus, readonly PaymentStatus[]>;

export function canTransition(from: PaymentStatus, to: PaymentStatus): boolean {
  return (TRANSITIONS[from] as readonly PaymentStatus[]).includes(to);
}

export function isTerminal(status: PaymentStatus): boolean {
  return TRANSITIONS[status].length === 0;
}

export function isPaymentStatus(value: string): value is PaymentStatus {
  return (PAYMENT_STATUSES as readonly string[]).includes(value);
}
