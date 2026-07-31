import { feeForMinor } from './fee';
import { ledgerApi, NO_STORE, paymentApi, SERVICE_URLS, settlementApi } from './api';
import { shortId } from './format';
import type {
  AccountRow,
  BatchRow,
  Guarantees,
  JournalLine,
  PaymentRow,
  Snapshot,
  Track,
} from './types';

/**
 * The payment state machine as a four-stop track: created → authorized → captured → settled.
 * FAILED lights the stop it died at, which is what an operator actually wants to see.
 */
const TRACKS: Record<string, Track> = {
  CREATED: ['now', 'empty', 'empty', 'empty'],
  AUTHORIZED: ['done', 'now', 'empty', 'empty'],
  CAPTURED: ['done', 'done', 'done', 'empty'],
  SETTLED: ['done', 'done', 'done', 'done'],
  FAILED: ['done', 'dead', 'empty', 'empty'],
};

const ACCOUNT_MEANING: Record<string, string> = {
  scheme_receivable: 'money in',
  merchant_payable: 'owed to merchants',
  platform_fees: 'fee revenue',
  cash: 'paid out',
};

/** Presentation order: the path money takes, not alphabetical. */
const ACCOUNT_ORDER = ['scheme_receivable', 'merchant_payable', 'platform_fees', 'cash'];

const PAYMENT_LIMIT = 8;
const BATCH_LIMIT = 4;
const JOURNAL_LIMIT = 4;

/**
 * Read the current state from the real services and shape it for the UI.
 *
 * Each service is fetched independently and a failure degrades to "unreachable" rather than blanking
 * the page: during a rolling restart the dashboard should say which service is down, not imply the
 * books are empty. Nothing here is seeded or simulated — an empty stack renders an empty dashboard,
 * because a demo that invents plausible numbers is indistinguishable from one that is broken.
 */
export async function getSnapshot(): Promise<Snapshot> {
  const [payments, merchants, accounts, batches, journal, guarantees] = await Promise.all([
    settle(() =>
      paymentApi.GET('/payments', { params: { query: { limit: PAYMENT_LIMIT } }, ...NO_STORE }),
    ),
    settle(() => paymentApi.GET('/merchants', NO_STORE)),
    settle(() => ledgerApi.GET('/accounts', NO_STORE)),
    settle(() => settlementApi.GET('/settlements', NO_STORE)),
    settle(() => ledgerApi.GET('/journal-entries/recent', NO_STORE)),
    readGuarantees(),
  ]);

  const merchantNames = new Map<string, string>(
    (merchants ?? []).map((merchant) => [merchant.id, merchant.name]),
  );

  const paymentRows: PaymentRow[] = (payments ?? []).map((payment) => ({
    id: payment.id,
    handle: shortId(payment.id, 'pay_'),
    merchant: merchantNames.get(payment.merchantId) ?? shortId(payment.merchantId),
    amountMinor: payment.amountMinor,
    // Fee is a settlement-side concept; a FAILED payment never earns one.
    feeMinor: payment.status === 'FAILED' ? null : feeForMinor(payment.amountMinor),
    status: payment.status,
    track: TRACKS[payment.status] ?? TRACKS['CREATED']!,
    createdAt: payment.createdAt,
  }));

  const accountRows: AccountRow[] = ACCOUNT_ORDER.flatMap((code) => {
    const account = (accounts ?? []).find((candidate) => candidate.code === code);
    if (!account) {
      return [];
    }
    const balanceMinor = account.balanceMinor;
    // An asset with a zero balance is still a debit-normal account; everything else credits.
    const isCredit = balanceMinor < 0 || (balanceMinor === 0 && account.type !== 'ASSET');
    return [
      {
        code: account.code,
        name: account.name,
        side: ACCOUNT_MEANING[account.code] ?? account.type.toLowerCase(),
        balanceMinor,
        drcr: isCredit ? ('cr' as const) : ('dr' as const),
        postingCount: account.postingCount,
      },
    ];
  });

  const balanceOf = (code: string): number =>
    (accounts ?? []).find((account) => account.code === code)?.balanceMinor ?? 0;

  const batchRows: BatchRow[] = (batches ?? []).slice(0, BATCH_LIMIT).map((batch) => ({
    id: batch.id,
    merchantHandle: shortId(batch.merchantId),
    grossMinor: batch.grossMinor,
    feeMinor: batch.feeMinor,
    payoutMinor: batch.payoutMinor,
    status: batch.status,
    reconciles: batch.status === 'SETTLED',
    createdAt: batch.createdAt,
  }));

  const journalLines: JournalLine[] = (journal ?? []).slice(0, JOURNAL_LIMIT).map((entry) => ({
    id: entry.id,
    externalRef: entry.externalRef,
    description: entry.description,
    totalMinor: entry.postings
      .filter((posting) => posting.amountMinor > 0)
      .reduce((total, posting) => total + posting.amountMinor, 0),
    legs: entry.postings.length,
    createdAt: entry.createdAt,
  }));

  const debitMinor = accountRows
    .filter((account) => account.balanceMinor > 0)
    .reduce((total, account) => total + account.balanceMinor, 0);
  const creditMinor = accountRows
    .filter((account) => account.balanceMinor < 0)
    .reduce((total, account) => total - account.balanceMinor, 0);
  const totalMinor = (accounts ?? []).reduce((total, account) => total + account.balanceMinor, 0);

  return {
    reachable: {
      payment: payments !== null,
      settlement: batches !== null,
      ledger: accounts !== null,
    },
    payments: paymentRows,
    accounts: accountRows,
    batches: batchRows,
    money: {
      inMinor: balanceOf('scheme_receivable'),
      feeMinor: -balanceOf('platform_fees'),
      paidMinor: -balanceOf('cash'),
      // What we still owe merchants. The liability account balance says so directly.
      owedMinor: -balanceOf('merchant_payable'),
    },
    trial: { totalMinor, balanced: totalMinor === 0, debitMinor, creditMinor },
    guarantees,
    journal: journalLines,
    capturedAt: new Date().toISOString(),
  };
}

/** Run one typed request, returning `null` instead of throwing when the service is unreachable. */
async function settle<T>(request: () => Promise<{ data?: T; error?: unknown }>): Promise<T | null> {
  try {
    const { data } = await request();
    return data ?? null;
  } catch {
    return null;
  }
}

/**
 * Lift the domain-event counters out of each service's Prometheus registry.
 *
 * These are the numbers that make the design's promises visible: how many replays were served
 * without a second charge, how many redelivered messages were swallowed, how many batches were
 * parked rather than paid. Scraping the same `/metrics` Prometheus reads means the dashboard cannot
 * disagree with the alerting.
 */
async function readGuarantees(): Promise<Guarantees> {
  const [payment, settlement] = await Promise.all([
    scrapeCounters(SERVICE_URLS.payment),
    scrapeCounters(SERVICE_URLS.settlement),
  ]);
  return {
    idempotentReplays: payment['idempotency.replay'] ?? 0,
    idempotencyConflicts: payment['idempotency.conflict'] ?? 0,
    outboxPublished: payment['outbox.published'] ?? 0,
    outboxFailures: payment['outbox.publish_failed'] ?? 0,
    duplicatesSwallowed: settlement['settlement.duplicate_skipped'] ?? 0,
    capturesRecorded: settlement['settlement.capture_recorded'] ?? 0,
    batchesSettled: settlement['settlement.batch_settled'] ?? 0,
    batchesSuspended: settlement['settlement.batch_suspended'] ?? 0,
  };
}

const COUNTER_LINE = /^paylane_domain_events_total\{([^}]*)\}\s+([0-9.e+-]+)$/;

async function scrapeCounters(baseUrl: string): Promise<Record<string, number>> {
  try {
    const response = await fetch(`${baseUrl}/metrics`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) {
      return {};
    }
    const counters: Record<string, number> = {};
    for (const line of (await response.text()).split('\n')) {
      const match = COUNTER_LINE.exec(line.trim());
      if (!match) {
        continue;
      }
      const [, labels, rawValue] = match;
      const event = /event="([^"]+)"/.exec(labels ?? '')?.[1];
      if (event !== undefined) {
        counters[event] = Number(rawValue);
      }
    }
    return counters;
  } catch {
    return {};
  }
}
