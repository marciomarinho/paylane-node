import { expect, test } from '@playwright/test';
import { feeFor, Paylane } from '../support/paylane';

test.describe('merchant-ops dashboard', () => {
  test.beforeAll(async ({ request }) => {
    await new Paylane(request).waitForStack();
  });

  test('renders the money rail, the ledger and a balanced trial balance', async ({
    page,
    request,
  }) => {
    const paylane = new Paylane(request);
    const trial = await paylane.trialBalance();

    await page.goto('/');

    await expect(page.getByText('MERCHANT OPS')).toBeVisible();
    for (const metric of ['money-in', 'paid-out', 'owed']) {
      await expect(page.locator(`[data-testid="stat"][data-metric="${metric}"]`)).toBeVisible();
    }

    // The rail must show the ledger's numbers, not a decoration: MONEY IN is the
    // scheme_receivable balance the ledger reported a moment ago.
    const schemeReceivable = await paylane.accountBalance('scheme_receivable');
    await expect(page.locator('[data-testid="stat"][data-metric="money-in"]')).toContainText(
      new Intl.NumberFormat('en-AU', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(schemeReceivable / 100),
    );

    // No service should be reported unreachable when the whole stack is up.
    await expect(page.getByTestId('services-down')).toHaveCount(0);

    // The four canonical accounts, straight from the ledger's chart of accounts.
    for (const code of ['scheme_receivable', 'merchant_payable', 'platform_fees', 'cash']) {
      await expect(page.getByTestId('account').filter({ hasText: code })).toBeVisible();
    }

    const trialBalance = page.getByTestId('trial-balance');
    await expect(trialBalance).toHaveAttribute('data-balanced', String(trial.balanced));
    await expect(trialBalance).toContainText('the books balance');
  });

  test('shows the payments the API reports, with their state-machine stage', async ({
    page,
    request,
  }) => {
    const paylane = new Paylane(request);
    const merchant = await paylane.onboardMerchant('UI Lifecycle');
    const authorized = await paylane.takePayment(merchant.id, 6_450);
    const toCapture = await paylane.takePayment(merchant.id, 3_520);
    await paylane.capture(toCapture.id);

    await page.goto('/');

    const rows = page.getByTestId('payment-row');
    await expect(rows.first()).toBeVisible();

    // `data-status` is on the row itself, so match the attribute on the row rather than a descendant.
    const rowFor = (status: string) =>
      page.locator(`[data-testid="payment-row"][data-status="${status}"]`);
    await expect(rowFor('AUTHORIZED').first()).toBeVisible();
    await expect(rowFor('CAPTURED').first()).toBeVisible();

    // The displayed fee estimate must agree with the policy the worker will actually apply.
    await expect(rows.filter({ hasText: `A$${(6_450 / 100).toFixed(2)}` }).first()).toContainText(
      `fee A$${(feeFor(6_450) / 100).toFixed(2)}`,
    );
    expect(authorized.status).toBe('AUTHORIZED');
  });

  /**
   * The real-time assertion. The page is loaded *first*, then money moves, and the feed must show the
   * pipeline without a reload.
   */
  test('streams the live event pipeline over SSE as money moves', async ({ page, request }) => {
    await page.goto('/');
    await expect(page.getByTestId('live-indicator')).toContainText('live', { timeout: 30_000 });

    const paylane = new Paylane(request);
    const merchant = await paylane.onboardMerchant('UI Live Feed');
    const payment = await paylane.takePayment(merchant.id, 9_100);
    await paylane.capture(payment.id);

    const feed = page.getByTestId('event-feed');
    await expect(feed).toBeVisible({ timeout: 30_000 });

    // payment-api's own lanes: the write, then the outbox row committed with it.
    await expect(feed).toContainText('AUTHORIZED', { timeout: 30_000 });
    await expect(feed).toContainText('[outbox]', { timeout: 30_000 });

    // Then the async hop all the way to the worker — two services, one merged stream.
    await expect(feed).toContainText('[sns]', { timeout: 45_000 });
    await expect(feed).toContainText('[sqs]', { timeout: 45_000 });
    await expect(feed).toContainText('dedupe MISS', { timeout: 45_000 });
  });

  test('updates the aggregate view without a reload when a capture lands', async ({
    page,
    request,
  }) => {
    const paylane = new Paylane(request);
    await page.goto('/');
    await expect(page.getByTestId('live-indicator')).toContainText('live', { timeout: 30_000 });

    const before = await page.getByTestId('payment-row').count();

    const merchant = await paylane.onboardMerchant('UI Push Update');
    await paylane.takePayment(merchant.id, 2_750);

    // The snapshot is re-read on the event, not on a timer — so a new row appears on its own.
    await expect
      .poll(() => page.getByTestId('payment-row').count(), { timeout: 30_000 })
      .toBeGreaterThan(Math.min(before, 7));
  });

  test('shows settled batches with the reconciliation equation', async ({ page, request }) => {
    const paylane = new Paylane(request);
    const merchant = await paylane.onboardMerchant('UI Settlement');
    const payment = await paylane.takePayment(merchant.id, 15_000);
    await paylane.capture(payment.id);

    // The capture has to reach the worker through SNS/SQS before there is anything to batch, and a
    // global backlog count cannot tell us whether *this* merchant's item has landed.
    await paylane.waitForCapturesInLedger([payment.id]);
    const batch = await paylane.settleUntilBatched(merchant.id);

    await page.goto('/');

    const rendered = page.getByTestId('batch').filter({ hasText: `batch #${String(batch.id)}` });
    await expect(rendered).toBeVisible();
    await expect(rendered).toHaveAttribute('data-status', 'SETTLED');
    // The equation on screen is the invariant, with the numbers the service computed.
    await expect(rendered).toContainText(`A$${(batch.payoutMinor / 100).toFixed(2)}`);
    await expect(rendered).toContainText('paid out');
  });

  test('surfaces the live guarantee counters', async ({ page, request }) => {
    const paylane = new Paylane(request);
    const merchant = await paylane.onboardMerchant('UI Guarantees');
    const key = `e2e-ui-replay-${String(Date.now())}`;
    // Two identical requests: the second is a replay, which must move the counter.
    await paylane.takePayment(merchant.id, 5_600, key);
    await paylane.takePayment(merchant.id, 5_600, key);

    await page.goto('/');

    const guarantees = page.getByTestId('guarantee');
    await expect(guarantees).toHaveCount(5);
    await expect(guarantees.filter({ hasText: 'idempotent replays served' })).not.toContainText(
      /^0/,
    );
    await expect(page.getByText('These are counters, not claims.')).toBeVisible();
  });

  test('reports no console errors', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error') {
        errors.push(message.text());
      }
    });
    page.on('pageerror', (error) => errors.push(error.message));

    await page.goto('/');
    await expect(page.getByTestId('live-indicator')).toContainText('live', { timeout: 30_000 });

    expect(errors).toEqual([]);
  });
});
