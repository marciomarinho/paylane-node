/**
 * The fee the settlement worker will charge for a payment: 2.9% + 30c, rounded to the nearest cent.
 *
 * Duplicated from `@paylane/platform` on purpose — the dashboard is a browser bundle and must not
 * pull a server package (`pg`, the AWS SDK, OpenTelemetry) into the client. It is a *display*
 * estimate for payments not yet settled; the authoritative fee is the one the worker recorded on the
 * settlement item, and that is what the settlement panel shows. `fee.spec.ts` in the platform
 * package pins the arithmetic, and the E2E suite asserts the displayed estimate matches the
 * settled batch, so the two cannot drift silently.
 */
export function feeForMinor(amountMinor: number): number {
  return Math.round(amountMinor * 0.029) + 30;
}
