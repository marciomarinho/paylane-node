import { parseCapturedEvent } from './captured-event';

const VALID = {
  paymentId: '6d2d5a5e-1f4c-4d9e-9a1b-8f0d2e4c6a71',
  merchantId: '9f1c2d3e-4b5a-6c7d-8e9f-0a1b2c3d4e5f',
  amountMinor: 12_000,
  currency: 'AUD',
  capturedAt: '2026-07-31T02:00:00.000Z',
};

/**
 * This is a trust boundary: the body comes off a queue, so it is `unknown` until proven otherwise.
 *
 * Every rejection here is what sends a message down the DLQ path — the consumer throws, never deletes,
 * and SQS eventually redrives it. Being strict is the point: a capture event with a negative amount
 * would otherwise post a *reversing* entry to the ledger and pay a merchant nothing.
 */
describe('parseCapturedEvent', () => {
  it('parses a well-formed event', () => {
    expect(parseCapturedEvent(JSON.stringify(VALID))).toEqual(VALID);
  });

  it('ignores unrecognised fields, so producers can add them safely', () => {
    const parsed = parseCapturedEvent(JSON.stringify({ ...VALID, newField: 'later version' }));
    expect(parsed).toEqual(VALID);
  });

  it('defaults a missing capturedAt rather than rejecting the payment', () => {
    const { capturedAt: _omitted, ...withoutTimestamp } = VALID;
    const parsed = parseCapturedEvent(JSON.stringify(withoutTimestamp));
    expect(Date.parse(parsed.capturedAt)).not.toBeNaN();
  });

  it('rejects a body that is not JSON', () => {
    expect(() => parseCapturedEvent('not json at all')).toThrow(/not valid JSON/);
  });

  it('rejects a JSON value that is not an object', () => {
    expect(() => parseCapturedEvent('42')).toThrow(/malformed capture event/);
    expect(() => parseCapturedEvent('null')).toThrow(/malformed capture event/);
    expect(() => parseCapturedEvent('"string"')).toThrow(/malformed capture event/);
  });

  /** The exact shape `scripts/poison.sh` sends. */
  it('rejects the poison message', () => {
    expect(() =>
      parseCapturedEvent('{"paymentId":null,"merchantId":null,"amountMinor":-1,"garbage":true}'),
    ).toThrow(/paymentId is not a UUID/);
  });

  it('rejects ids that are not UUIDs', () => {
    expect(() => parseCapturedEvent(JSON.stringify({ ...VALID, paymentId: 'nope' }))).toThrow(
      /paymentId is not a UUID/,
    );
    expect(() => parseCapturedEvent(JSON.stringify({ ...VALID, merchantId: 123 }))).toThrow(
      /merchantId is not a UUID/,
    );
  });

  it('rejects a non-positive or fractional amount', () => {
    for (const amountMinor of [0, -1, 12.5, Number.NaN, Number.MAX_SAFE_INTEGER + 2]) {
      expect(() => parseCapturedEvent(JSON.stringify({ ...VALID, amountMinor }))).toThrow(
        /amountMinor must be a positive integer/,
      );
    }
  });

  it('rejects an amount sent as a string', () => {
    expect(() => parseCapturedEvent(JSON.stringify({ ...VALID, amountMinor: '12000' }))).toThrow(
      /amountMinor must be a positive integer/,
    );
  });

  it('rejects a currency that is not an ISO code', () => {
    for (const currency of ['aud', 'AUDD', '', 42]) {
      expect(() => parseCapturedEvent(JSON.stringify({ ...VALID, currency }))).toThrow(
        /currency is not an ISO code/,
      );
    }
  });

  it('truncates a huge body in the error message rather than logging the whole thing', () => {
    const huge = JSON.stringify({ ...VALID, paymentId: 'x'.repeat(5_000) });
    try {
      parseCapturedEvent(huge);
      fail('expected a rejection');
    } catch (error) {
      expect((error as Error).message.length).toBeLessThan(400);
    }
  });
});
