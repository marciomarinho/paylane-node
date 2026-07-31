import { BadRequestError } from '@paylane/platform';

/** The `payment.captured` event as emitted by payment-api's outbox. */
export interface CapturedEvent {
  paymentId: string;
  merchantId: string;
  amountMinor: number;
  currency: string;
  capturedAt: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Parse and validate a message body into a `CapturedEvent`.
 *
 * This is a trust boundary: the body arrives from a queue, so it is `unknown` until proven
 * otherwise. Anything malformed throws, which means the consumer never deletes the message and SQS
 * eventually redrives it to the DLQ — the exact path `scripts/poison.sh` exercises. Unrecognised
 * extra fields are ignored on purpose, so producers can add fields without breaking consumers.
 */
export function parseCapturedEvent(raw: string): CapturedEvent {
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new BadRequestError(`message body is not valid JSON: ${truncate(raw)}`);
  }

  if (typeof body !== 'object' || body === null) {
    throw new BadRequestError(`malformed capture event: ${truncate(raw)}`);
  }
  const candidate = body as Record<string, unknown>;
  const { paymentId, merchantId, amountMinor, currency, capturedAt } = candidate;

  if (typeof paymentId !== 'string' || !UUID.test(paymentId)) {
    throw new BadRequestError(
      `malformed capture event: paymentId is not a UUID (${truncate(raw)})`,
    );
  }
  if (typeof merchantId !== 'string' || !UUID.test(merchantId)) {
    throw new BadRequestError(
      `malformed capture event: merchantId is not a UUID (${truncate(raw)})`,
    );
  }
  if (typeof amountMinor !== 'number' || !Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
    throw new BadRequestError(
      `malformed capture event: amountMinor must be a positive integer (${truncate(raw)})`,
    );
  }
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) {
    throw new BadRequestError(
      `malformed capture event: currency is not an ISO code (${truncate(raw)})`,
    );
  }

  return {
    paymentId,
    merchantId,
    amountMinor,
    currency,
    capturedAt: typeof capturedAt === 'string' ? capturedAt : new Date().toISOString(),
  };
}

function truncate(value: string): string {
  return value.length > 200 ? `${value.slice(0, 200)}…` : value;
}
