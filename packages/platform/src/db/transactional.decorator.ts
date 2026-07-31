import type { TxOptions } from './database.service';
import { currentTransactionRunner } from './transaction-runner';

/**
 * Anything a transaction can wrap: an async method. Typed with `never[]` parameters so the
 * decorator is assignable to methods of any arity without reaching for `any`.
 */
type AsyncMethod = (...args: never[]) => Promise<unknown>;

/**
 * `@Transactional()` — the direct analogue of Spring's `@Transactional`.
 *
 * ```ts
 * @Transactional()
 * async capture(id: string): Promise<PaymentView> {
 *   const payment = await this.payments.find(id);   // same connection
 *   payment.capture();
 *   await this.payments.updateStatus(payment);      // same connection
 *   await this.outbox.append(...);                  // same connection — one atomic commit
 * }
 * ```
 *
 * Propagation is REQUIRED: nested calls join the caller's transaction and produce a single COMMIT.
 * The connection travels via `AsyncLocalStorage` (see `Database`), so nothing in between has to
 * thread a client through — which is what lets repositories stay ignorant of transactions entirely.
 *
 * Unlike Spring's proxy-based version, this wraps the prototype method itself, so a *self-call*
 * (`this.settleMerchant(...)` from another method on the same class) is still transactional. That
 * removes the self-injection workaround the Spring implementation needed.
 */
export function Transactional(options: TxOptions = {}) {
  return function transactionalDecorator<T extends AsyncMethod>(
    _target: object,
    propertyKey: string | symbol,
    descriptor: TypedPropertyDescriptor<T>,
  ): void {
    const original = descriptor.value;
    if (typeof original !== 'function') {
      throw new Error(`@Transactional can only decorate a method (got ${String(propertyKey)})`);
    }
    // `async` on purpose: the wrapper stands in for a method that returns a promise, so a failure to
    // resolve the runner must surface as a *rejection*. A synchronous throw from something declared
    // async would escape any `.catch()` the caller wrote and become an unhandled exception.
    descriptor.value = async function transactionalWrapper(this: unknown, ...args: never[]) {
      return currentTransactionRunner().transaction(() => original.apply(this, args), options);
    } as unknown as T;
  };
}

/** Read-only convenience: `@ReadOnly()` is `@Transactional({ readOnly: true })`. */
export function ReadOnly(options: Omit<TxOptions, 'readOnly'> = {}) {
  return Transactional({ ...options, readOnly: true });
}
