/** The dashboard's view model. Everything here is derived from a live service response. */

export type NodeState = 'done' | 'now' | 'dead' | 'empty';

/** The four stops of the payment state machine, as rendered in a track. */
export type Track = readonly [NodeState, NodeState, NodeState, NodeState];

export interface PaymentRow {
  id: string;
  handle: string;
  merchant: string;
  amountMinor: number;
  feeMinor: number | null;
  status: string;
  track: Track;
  createdAt: string;
}

export interface AccountRow {
  code: string;
  name: string;
  side: string;
  balanceMinor: number;
  drcr: 'dr' | 'cr';
  postingCount: number;
}

export interface BatchRow {
  id: number;
  merchantHandle: string;
  grossMinor: number;
  feeMinor: number;
  payoutMinor: number;
  status: string;
  reconciles: boolean;
  createdAt: string;
}

export interface MoneyFlow {
  inMinor: number;
  feeMinor: number;
  paidMinor: number;
  owedMinor: number;
}

/** Live counters lifted from the services' Prometheus registries. */
export interface Guarantees {
  idempotentReplays: number;
  idempotencyConflicts: number;
  duplicatesSwallowed: number;
  capturesRecorded: number;
  batchesSettled: number;
  batchesSuspended: number;
  outboxPublished: number;
  outboxFailures: number;
}

export interface TrialBalance {
  totalMinor: number;
  balanced: boolean;
  debitMinor: number;
  creditMinor: number;
}

export interface JournalLine {
  id: number;
  externalRef: string;
  description: string;
  totalMinor: number;
  legs: number;
  createdAt: string;
}

export interface Snapshot {
  /** Which services answered. A dashboard that quietly renders zeros is worse than one that says so. */
  reachable: { payment: boolean; settlement: boolean; ledger: boolean };
  payments: PaymentRow[];
  accounts: AccountRow[];
  batches: BatchRow[];
  money: MoneyFlow;
  trial: TrialBalance;
  guarantees: Guarantees;
  journal: JournalLine[];
  capturedAt: string;
}

/** One line of the live event feed, as published by a service's `/events` SSE stream. */
export interface PaylaneEvent {
  at: string;
  source: string;
  message: string;
  detail?: Record<string, string | number | boolean | null>;
}
