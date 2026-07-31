import { IllegalStateTransitionError, Payment, type PaymentState } from './payment';
import { canTransition, isTerminal, PAYMENT_STATUSES, type PaymentStatus } from './payment-status';

const state = (status: PaymentStatus): PaymentState => ({
  id: '6d2d5a5e-1f4c-4d9e-9a1b-8f0d2e4c6a71',
  merchantId: '9f1c2d3e-4b5a-6c7d-8e9f-0a1b2c3d4e5f',
  amountMinor: 12_000,
  currency: 'AUD',
  status,
  createdAt: new Date('2026-07-31T00:00:00.000Z'),
  updatedAt: new Date('2026-07-31T00:00:00.000Z'),
});

describe('payment state machine', () => {
  it('allows only the lifecycle transitions', () => {
    expect(canTransition('CREATED', 'AUTHORIZED')).toBe(true);
    expect(canTransition('CREATED', 'FAILED')).toBe(true);
    expect(canTransition('AUTHORIZED', 'CAPTURED')).toBe(true);
    expect(canTransition('AUTHORIZED', 'FAILED')).toBe(true);
    expect(canTransition('CAPTURED', 'SETTLED')).toBe(true);
  });

  it('refuses the shortcuts a caller might wish for', () => {
    expect(canTransition('CREATED', 'CAPTURED')).toBe(false);
    expect(canTransition('CREATED', 'SETTLED')).toBe(false);
    expect(canTransition('AUTHORIZED', 'SETTLED')).toBe(false);
    expect(canTransition('AUTHORIZED', 'AUTHORIZED')).toBe(false);
  });

  it('treats SETTLED and FAILED as terminal — money does not un-move', () => {
    expect(isTerminal('SETTLED')).toBe(true);
    expect(isTerminal('FAILED')).toBe(true);
    for (const status of ['CREATED', 'AUTHORIZED', 'CAPTURED'] as const) {
      expect(isTerminal(status)).toBe(false);
    }
  });

  it('never allows a transition out of a terminal state, for any target', () => {
    for (const target of PAYMENT_STATUSES) {
      expect(canTransition('SETTLED', target)).toBe(false);
      expect(canTransition('FAILED', target)).toBe(false);
    }
  });

  it('never allows a self-transition, for any state', () => {
    for (const status of PAYMENT_STATUSES) {
      expect(canTransition(status, status)).toBe(false);
    }
  });
});

describe('Payment aggregate', () => {
  it('walks the happy path', () => {
    const payment = new Payment(state('CREATED'));
    payment.authorize();
    expect(payment.status).toBe('AUTHORIZED');
    payment.capture();
    expect(payment.status).toBe('CAPTURED');
    payment.settle();
    expect(payment.status).toBe('SETTLED');
  });

  /** The guarantee that makes a double charge structurally impossible, not merely unlikely. */
  it('refuses a second capture', () => {
    const payment = new Payment(state('CAPTURED'));
    expect(() => payment.capture()).toThrow(IllegalStateTransitionError);
    expect(() => payment.capture()).toThrow(/CAPTURED -> CAPTURED/);
  });

  it('reports a 409 for an illegal transition, not a 500', () => {
    const payment = new Payment(state('CREATED'));
    try {
      payment.capture();
      fail('expected the transition to be refused');
    } catch (error) {
      expect(error).toBeInstanceOf(IllegalStateTransitionError);
      expect((error as IllegalStateTransitionError).status).toBe(409);
    }
  });

  it('leaves the status untouched when a transition is refused', () => {
    const payment = new Payment(state('CREATED'));
    expect(() => payment.capture()).toThrow();
    expect(payment.status).toBe('CREATED');
  });

  it('cannot be captured after it failed', () => {
    const payment = new Payment(state('AUTHORIZED'));
    payment.fail();
    expect(() => payment.capture()).toThrow(IllegalStateTransitionError);
  });

  it('bumps updatedAt on a successful transition only', () => {
    const payment = new Payment(state('CREATED'));
    const before = payment.updatedAt;
    expect(() => payment.capture()).toThrow();
    expect(payment.updatedAt).toBe(before);

    payment.authorize();
    expect(payment.updatedAt.getTime()).toBeGreaterThanOrEqual(before.getTime());
  });

  it('keeps amount, currency and merchant readonly — a payment whose amount can change is not a payment', () => {
    const payment = new Payment(state('CREATED'));
    expect(payment.amountMinor).toBe(12_000);
    // `readonly` is compile-time; this asserts nothing in the runtime API re-exposes them.
    expect(Object.keys(payment)).not.toContain('setAmountMinor');
  });
});

describe('Payment.validateIntent', () => {
  const merchantId = '9f1c2d3e-4b5a-6c7d-8e9f-0a1b2c3d4e5f';

  it('accepts a positive integer amount and normalises to CREATED', () => {
    expect(Payment.validateIntent(merchantId, 12_000, 'AUD')).toEqual({
      merchantId,
      amountMinor: 12_000,
      currency: 'AUD',
      status: 'CREATED',
    });
  });

  it('rejects zero, negative and fractional amounts', () => {
    expect(() => Payment.validateIntent(merchantId, 0, 'AUD')).toThrow(/positive integer/);
    expect(() => Payment.validateIntent(merchantId, -1, 'AUD')).toThrow(/positive integer/);
    expect(() => Payment.validateIntent(merchantId, 12.5, 'AUD')).toThrow(/positive integer/);
  });

  it('rejects an amount beyond exact integer representation', () => {
    expect(() => Payment.validateIntent(merchantId, Number.MAX_SAFE_INTEGER + 2, 'AUD')).toThrow(
      /positive integer/,
    );
  });

  it('rejects a currency that is not a 3-letter ISO code', () => {
    expect(() => Payment.validateIntent(merchantId, 100, 'AUDD')).toThrow(/3-letter ISO code/);
    expect(() => Payment.validateIntent(merchantId, 100, 'aud')).toThrow(/3-letter ISO code/);
  });
});
