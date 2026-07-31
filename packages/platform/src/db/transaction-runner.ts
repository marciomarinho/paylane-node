import type { TxOptions } from './database.service';

/**
 * The narrow contract `@Transactional` needs: something that can run a callback in a transaction.
 * `Database` implements it; a unit test can substitute a pass-through.
 */
export interface TransactionRunner {
  transaction<T>(work: () => Promise<T>, options?: TxOptions): Promise<T>;
}

let runner: TransactionRunner | undefined;

/**
 * Register the runner that `@Transactional` will use.
 *
 * A decorator is evaluated at class-definition time and has no injector to ask, so the binding has to
 * live outside the DI container. `Database` calls this on construction; nothing else needs to.
 */
export function bindTransactionRunner(next: TransactionRunner): void {
  runner = next;
}

export function unbindTransactionRunner(previous: TransactionRunner): void {
  if (runner === previous) {
    runner = undefined;
  }
}

export function currentTransactionRunner(): TransactionRunner {
  if (!runner) {
    throw new Error(
      '@Transactional was used before a transaction runner was bound — register ' +
        'DatabaseModule.forRoot() in the application module, or call usePassthroughTransactions() ' +
        'in a unit test that does not touch the database.',
    );
  }
  return runner;
}

/**
 * Test seam: run `@Transactional` methods without a database.
 *
 * For unit tests of service logic whose repositories are mocked. It is a deliberate, named seam
 * rather than a mock of `Database`, because the alternative — letting `@Transactional` quietly become
 * a no-op when nothing is bound — would mean a production misconfiguration could ship as a silently
 * non-transactional write. That failure has to stay loud.
 *
 * Returns a restore function; call it in `afterEach`.
 */
export function usePassthroughTransactions(): () => void {
  const previous = runner;
  const passthrough: TransactionRunner = {
    transaction: async <T>(work: () => Promise<T>): Promise<T> => work(),
  };
  runner = passthrough;
  return () => {
    runner = previous;
  };
}
