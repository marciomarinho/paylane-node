import {
  bindTransactionRunner,
  currentTransactionRunner,
  type TransactionRunner,
  unbindTransactionRunner,
  usePassthroughTransactions,
} from './transaction-runner';
import { Transactional } from './transactional.decorator';

/**
 * The `@Transactional` binding.
 *
 * The behaviour worth protecting is the *failure* case: with nothing bound, the decorator must throw
 * rather than run the method non-transactionally. A silent no-op here would mean a production
 * misconfiguration ships as "the payment committed but the outbox row didn't".
 */
describe('transaction runner binding', () => {
  afterEach(() => {
    // Leave no binding behind for the next test file.
    const runner = safeCurrent();
    if (runner) {
      unbindTransactionRunner(runner);
    }
  });

  const safeCurrent = (): TransactionRunner | undefined => {
    try {
      return currentTransactionRunner();
    } catch {
      return undefined;
    }
  };

  class Service {
    calls = 0;

    @Transactional()
    async work(value: number): Promise<number> {
      this.calls++;
      return value * 2;
    }

    @Transactional({ isolation: 'SERIALIZABLE', retryOnConflict: 4 })
    async strict(): Promise<string> {
      return 'ok';
    }
  }

  it('refuses to run a @Transactional method with nothing bound', async () => {
    await expect(new Service().work(1)).rejects.toThrow(
      /@Transactional was used before a transaction runner was bound/,
    );
  });

  it('routes a @Transactional method through the bound runner', async () => {
    const calls: unknown[] = [];
    const runner: TransactionRunner = {
      transaction: async (work, options) => {
        calls.push(options);
        return work();
      },
    };
    bindTransactionRunner(runner);

    const service = new Service();
    expect(await service.work(21)).toBe(42);
    expect(service.calls).toBe(1);
    expect(calls).toEqual([{}]);
  });

  it('passes the declared transaction attributes through', async () => {
    const seen: unknown[] = [];
    bindTransactionRunner({
      transaction: async (work, options) => {
        seen.push(options);
        return work();
      },
    });

    await new Service().strict();
    expect(seen).toEqual([{ isolation: 'SERIALIZABLE', retryOnConflict: 4 }]);
  });

  it('preserves `this` so the method can use its own dependencies', async () => {
    bindTransactionRunner({ transaction: async (work) => work() });
    const service = new Service();
    await service.work(1);
    expect(service.calls).toBe(1);
  });

  it('propagates a rejection rather than swallowing it', async () => {
    bindTransactionRunner({ transaction: async (work) => work() });

    class Failing {
      @Transactional()
      async boom(): Promise<void> {
        throw new Error('domain rejected');
      }
    }
    await expect(new Failing().boom()).rejects.toThrow('domain rejected');
  });

  it('unbinds only the runner it was given', () => {
    const first: TransactionRunner = { transaction: async (work) => work() };
    const second: TransactionRunner = { transaction: async (work) => work() };

    bindTransactionRunner(first);
    unbindTransactionRunner(second); // not the active one — must be a no-op
    expect(currentTransactionRunner()).toBe(first);

    unbindTransactionRunner(first);
    expect(() => currentTransactionRunner()).toThrow();
  });

  describe('usePassthroughTransactions', () => {
    it('lets @Transactional methods run without a database', async () => {
      const restore = usePassthroughTransactions();
      try {
        expect(await new Service().work(4)).toBe(8);
      } finally {
        restore();
      }
    });

    it('restores whatever was bound before', async () => {
      const original: TransactionRunner = { transaction: async (work) => work() };
      bindTransactionRunner(original);

      const restore = usePassthroughTransactions();
      expect(currentTransactionRunner()).not.toBe(original);
      restore();

      expect(currentTransactionRunner()).toBe(original);
      unbindTransactionRunner(original);
    });
  });
});
