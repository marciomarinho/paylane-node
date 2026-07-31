import { expect, test } from '@playwright/test';
import { URLS } from '../playwright.config';
import { feeFor, idempotencyKey, Paylane } from '../support/paylane';

/**
 * The money path, end to end across all three services and the real SNS/SQS backbone.
 *
 * This is the test that would catch a regression no unit test can: an outbox row that never
 * publishes, a subscription without raw delivery, a worker that deletes before it commits. It
 * asserts the observable outcome that matters — the books balance and the merchant is owed exactly
 * what they should be.
 */
test.describe('money path', () => {
  test.beforeAll(async ({ request }) => {
    await new Paylane(request).waitForStack();
  });

  test('a capture flows outbox → SNS → SQS → worker → ledger, and the books balance', async ({
    request,
  }) => {
    const paylane = new Paylane(request);

    const merchant = await paylane.onboardMerchant('E2E Coffee');

    const amounts = [12_000, 5_000, 8_000];
    const gross = amounts.reduce((total, amount) => total + amount, 0);
    const fees = amounts.reduce((total, amount) => total + feeFor(amount), 0);

    const paymentIds: string[] = [];
    for (const amountMinor of amounts) {
      const payment = await paylane.takePayment(merchant.id, amountMinor);
      expect(payment.status).toBe('AUTHORIZED');
      const captured = await paylane.capture(payment.id);
      expect(captured.status).toBe('CAPTURED');
      paymentIds.push(payment.id);
    }

    // Nothing was published synchronously — the poller does it. Wait for *these* captures to land in
    // the ledger, by reference, so other traffic on a shared stack cannot satisfy the condition.
    await paylane.waitForCapturesInLedger(paymentIds);

    const batch = await paylane.settleUntilBatched(merchant.id);

    // Σpayments − fees = payout, computed independently of the service.
    expect(batch.grossMinor).toBe(gross);
    expect(batch.feeMinor).toBe(fees);
    expect(batch.payoutMinor).toBe(gross - fees);
    expect(batch.status).toBe('SETTLED');

    // The invariant that matters, whatever else is in flight: the whole ledger nets to zero.
    await expect
      .poll(async () => (await paylane.trialBalance()).totalMinor, { timeout: 30_000 })
      .toBe(0);
  });

  test('a replayed Idempotency-Key returns the original payment and charges once', async ({
    request,
  }) => {
    const paylane = new Paylane(request);
    const merchant = await paylane.onboardMerchant('E2E Replay');
    const key = idempotencyKey('replay');

    const first = await paylane.takePayment(merchant.id, 7_700, key);
    const second = await paylane.takePayment(merchant.id, 7_700, key);

    expect(second.id).toBe(first.id);

    const listed = await request.get(`${URLS.payment}/payments?limit=500`);
    const payments = (await listed.json()) as { id: string }[];
    expect(payments.filter((payment) => payment.id === first.id)).toHaveLength(1);
  });

  test('the same key with a different body is refused, not silently overwritten', async ({
    request,
  }) => {
    const paylane = new Paylane(request);
    const merchant = await paylane.onboardMerchant('E2E Conflict');
    const key = idempotencyKey('conflict');

    await paylane.takePayment(merchant.id, 4_400, key);

    const conflict = await request.post(`${URLS.payment}/payments`, {
      headers: { 'Idempotency-Key': key },
      data: { merchantId: merchant.id, amountMinor: 999_999, currency: 'AUD' },
    });

    expect(conflict.status()).toBe(409);
    expect(conflict.headers()['content-type']).toContain('application/problem+json');
    const problem = (await conflict.json()) as { detail: string };
    expect(problem.detail).toContain('already used with a different request');
  });

  test('a second capture of the same payment is refused by the state machine', async ({
    request,
  }) => {
    const paylane = new Paylane(request);
    const merchant = await paylane.onboardMerchant('E2E Double Capture');
    const payment = await paylane.takePayment(merchant.id, 3_300);

    await paylane.capture(payment.id);

    const second = await request.post(`${URLS.payment}/payments/${payment.id}/capture`, {
      headers: { 'Idempotency-Key': idempotencyKey('cap-again') },
    });
    expect(second.status()).toBe(409);
    const problem = (await second.json()) as { detail: string };
    expect(problem.detail).toContain('illegal payment transition');
  });

  test('a write without an Idempotency-Key is rejected', async ({ request }) => {
    const paylane = new Paylane(request);
    const merchant = await paylane.onboardMerchant('E2E No Key');

    const response = await request.post(`${URLS.payment}/payments`, {
      data: { merchantId: merchant.id, amountMinor: 1_000, currency: 'AUD' },
    });
    expect(response.status()).toBe(400);
  });

  test('the ledger refuses an unbalanced journal entry', async ({ request }) => {
    const response = await request.post(`${URLS.ledger}/journal-entries`, {
      data: {
        externalRef: idempotencyKey('unbalanced'),
        description: 'e2e unbalanced',
        postings: [
          { account: 'cash', amountMinor: 100 },
          { account: 'platform_fees', amountMinor: -99 },
        ],
      },
    });
    expect(response.status()).toBe(400);
    const problem = (await response.json()) as { detail: string };
    expect(problem.detail).toContain('does not balance');
  });

  test('every service publishes an OpenAPI document and Prometheus metrics', async ({
    request,
  }) => {
    for (const base of [URLS.payment, URLS.ledger, URLS.settlement]) {
      const spec = await request.get(`${base}/openapi.json`);
      expect(spec.ok(), `${base}/openapi.json`).toBe(true);
      const document = (await spec.json()) as { openapi: string; paths: Record<string, unknown> };
      expect(document.openapi).toMatch(/^3\./);
      expect(Object.keys(document.paths).length).toBeGreaterThan(0);

      const metrics = await request.get(`${base}/metrics`);
      expect(metrics.ok(), `${base}/metrics`).toBe(true);
      expect(await metrics.text()).toContain('nodejs_eventloop_lag_seconds');
    }
  });

  test('the NDJSON stream is chunked and unbounded, not a buffered array', async ({ request }) => {
    const response = await request.get(`${URLS.payment}/payments/firehose?count=20000`);
    expect(response.ok()).toBe(true);
    expect(response.headers()['content-type']).toContain('application/x-ndjson');
    // No Content-Length: the body is streamed, so its size is not known when the headers are sent.
    expect(response.headers()['content-length']).toBeUndefined();

    const lines = (await response.text()).trim().split('\n');
    expect(lines).toHaveLength(20_000);
    expect(JSON.parse(lines[0] as string)).toMatchObject({ seq: 0, currency: 'AUD' });
  });
});
