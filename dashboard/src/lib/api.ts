import createClient from 'openapi-fetch';
import type { paths as LedgerPaths } from './generated/ledger';
import type { paths as PaymentPaths } from './generated/payment-api';
import type { paths as SettlementPaths } from './generated/settlement';

/**
 * Server-side base URLs: compose service names inside Docker, localhost for local dev.
 *
 * These stay on the server. The browser talks only to this app's own route handlers, which proxy
 * both the snapshot and the SSE streams — so the services need no CORS configuration and no public
 * exposure, and the dashboard works unchanged whether the stack is local or behind an ingress.
 */
export const SERVICE_URLS = {
  payment: process.env.PAYMENT_API_URL ?? 'http://localhost:8081',
  settlement: process.env.SETTLEMENT_URL ?? 'http://localhost:8083',
  ledger: process.env.LEDGER_URL ?? 'http://localhost:8082',
} as const;

export type ServiceName = keyof typeof SERVICE_URLS;

/**
 * Typed clients. Request and response shapes come straight from each service's committed OpenAPI
 * spec via `npm run gen:api`, so a controller whose contract changes without the spec being
 * regenerated is a compile error here rather than a runtime surprise in the browser.
 */
export const paymentApi = createClient<PaymentPaths>({ baseUrl: SERVICE_URLS.payment });
export const settlementApi = createClient<SettlementPaths>({ baseUrl: SERVICE_URLS.settlement });
export const ledgerApi = createClient<LedgerPaths>({ baseUrl: SERVICE_URLS.ledger });

/** Operational view: always read through, never serve a cached picture of the books. */
export const NO_STORE = { cache: 'no-store' } as const;
