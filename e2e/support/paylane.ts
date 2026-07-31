import { type APIRequestContext, expect } from '@playwright/test';
import { URLS } from '../playwright.config';

export interface MerchantView {
  id: string;
  name: string;
}

export interface PaymentView {
  id: string;
  merchantId: string;
  amountMinor: number;
  currency: string;
  status: string;
}

export interface BatchView {
  id: number;
  merchantId: string;
  grossMinor: number;
  feeMinor: number;
  payoutMinor: number;
  status: string;
}

export interface TrialBalance {
  accounts: { code: string; balanceMinor: number }[];
  totalMinor: number;
  balanced: boolean;
}

/** The platform take rate, restated so the E2E suite checks the services rather than trusting them. */
export function feeFor(amountMinor: number): number {
  return Math.round(amountMinor * 0.029) + 30;
}

/** A key unique to this run, so re-running the suite never collides with previous state. */
export function idempotencyKey(label: string): string {
  return `e2e-${label}-${String(Date.now())}-${Math.random().toString(36).slice(2, 8)}`;
}

export class Paylane {
  constructor(private readonly request: APIRequestContext) {}

  async waitForStack(): Promise<void> {
    for (const [name, base] of Object.entries({
      'payment-api': URLS.payment,
      ledger: URLS.ledger,
      'settlement-worker': URLS.settlement,
    })) {
      await expect
        .poll(
          async () => {
            try {
              const response = await this.request.get(`${base}/health/ready`);
              return response.ok();
            } catch {
              return false;
            }
          },
          { message: `${name} never became ready at ${base}`, timeout: 120_000, intervals: [1000] },
        )
        .toBe(true);
    }
  }

  async onboardMerchant(name: string): Promise<MerchantView> {
    const response = await this.request.post(`${URLS.payment}/merchants`, {
      headers: { 'Idempotency-Key': idempotencyKey('merchant') },
      data: { name, settlementAccount: 'BSB-062-000-12345678' },
    });
    expect(response.status(), await response.text()).toBe(201);
    return (await response.json()) as MerchantView;
  }

  async takePayment(
    merchantId: string,
    amountMinor: number,
    key = idempotencyKey('pay'),
  ): Promise<PaymentView> {
    const response = await this.request.post(`${URLS.payment}/payments`, {
      headers: { 'Idempotency-Key': key },
      data: { merchantId, amountMinor, currency: 'AUD' },
    });
    expect(response.status(), await response.text()).toBe(201);
    return (await response.json()) as PaymentView;
  }

  async capture(paymentId: string, key = idempotencyKey('cap')): Promise<PaymentView> {
    const response = await this.request.post(`${URLS.payment}/payments/${paymentId}/capture`, {
      headers: { 'Idempotency-Key': key },
    });
    expect(response.status(), await response.text()).toBe(200);
    return (await response.json()) as PaymentView;
  }

  async trialBalance(): Promise<TrialBalance> {
    const response = await this.request.get(`${URLS.ledger}/trial-balance`);
    expect(response.ok()).toBe(true);
    return (await response.json()) as TrialBalance;
  }

  async accountBalance(code: string): Promise<number> {
    const response = await this.request.get(`${URLS.ledger}/accounts/${code}/balance`);
    expect(response.ok()).toBe(true);
    const body = (await response.json()) as { balanceMinor: number };
    return body.balanceMinor;
  }

  async runSettlement(): Promise<BatchView[]> {
    const response = await this.request.post(`${URLS.settlement}/settlements/run`);
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json()) as BatchView[];
  }

  /**
   * Wait until *these specific* captures have reached the ledger.
   *
   * Asserted on the ledger's own `capture:<paymentId>` journal entries rather than on a global
   * balance. That distinction matters: a shared stack can have other traffic in flight, so "the
   * scheme_receivable balance went up by N" does not mean *my* captures arrived — it means *something*
   * did. An earlier version of this helper watched the global balance and passed instantly while the
   * payments under test were still in the queue.
   *
   * Polling rather than sleeping, because the path is outbox poll → SNS → SQS long poll → worker →
   * ledger and its latency is a property of the system, not a number to guess.
   */
  async waitForCapturesInLedger(paymentIds: readonly string[]): Promise<void> {
    for (const paymentId of paymentIds) {
      await expect
        .poll(
          async () => {
            const response = await this.request.get(
              `${URLS.ledger}/journal-entries/capture:${paymentId}`,
            );
            return response.status();
          },
          {
            message: `capture:${paymentId} never reached the ledger`,
            timeout: 90_000,
            intervals: [500, 1000, 2000],
          },
        )
        .toBe(200);
    }
  }

  /**
   * Run settlement until a batch exists for this merchant.
   *
   * A settlement run with nothing pending creates nothing, so retrying it is safe — itself a
   * consequence of the idempotency the design is built on.
   */
  async settleUntilBatched(merchantId: string): Promise<BatchView> {
    let found: BatchView | undefined;
    await expect
      .poll(
        async () => {
          const batches = await this.runSettlement();
          found = batches.find((candidate) => candidate.merchantId === merchantId);
          return found !== undefined;
        },
        { message: `no settlement batch appeared for merchant ${merchantId}`, timeout: 90_000 },
      )
      .toBe(true);
    if (!found) {
      throw new Error('unreachable: poll succeeded without a batch');
    }
    return found;
  }
}
