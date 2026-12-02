import 'reflect-metadata';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { applyGlobalPipes, Database, migrate } from '@paylane/platform';
import request from 'supertest';
import type { LedgerService } from '../src/ledger/ledger.service';

/**
 * Integration tests against a real Postgres.
 *
 * The point of using a container rather than a mock is that half of this design's guarantees live in
 * the database: the deferred balance trigger, the append-only triggers, SERIALIZABLE isolation, the
 * balance view. A test double would happily agree with the application while the schema disagreed.
 */
describe('ledger (integration)', () => {
  jest.setTimeout(180_000);

  let container: StartedPostgreSqlContainer;
  let app: INestApplication;
  let db: Database;
  let ledger: LedgerService;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18.7-alpine')
      .withDatabase('ledger')
      .withUsername('paylane')
      .withPassword('paylane')
      .start();

    // Config is read at module-import time, so the URL has to be in place before the dynamic import.
    process.env['LEDGER_DB_URL'] = container.getConnectionUri();

    await migrate({
      connectionString: container.getConnectionUri(),
      directory: join(__dirname, '..', 'migrations'),
    });

    const { AppModule } = require('../src/app.module') as typeof import('../src/app.module');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    applyGlobalPipes(app);
    await app.init();

    db = app.get(Database);
    const { LedgerService: ServiceClass } =
      require('../src/ledger/ledger.service') as typeof import('../src/ledger/ledger.service');
    ledger = app.get(ServiceClass);
  });

  afterAll(async () => {
    await app?.close();
    await container?.stop();
  });

  beforeEach(async () => {
    // The container is shared across tests; start each from a clean journal. Row-level append-only
    // triggers do not fire on TRUNCATE, which is what makes this permissible.
    await db.execute('TRUNCATE posting, journal_entry RESTART IDENTITY');
  });

  const capture = (ref: string, amountMinor: number, feeMinor: number) => ({
    externalRef: ref,
    description: `capture ${ref}`,
    postings: [
      { account: 'scheme_receivable', amountMinor },
      { account: 'merchant_payable', amountMinor: -(amountMinor - feeMinor) },
      { account: 'platform_fees', amountMinor: -feeMinor },
    ],
  });

  const balanceOf = async (code: string): Promise<number> => {
    const balance = await ledger.balance(code);
    if (!balance) {
      throw new Error(`no such account: ${code}`);
    }
    return balance.balanceMinor;
  };

  it('posts a balanced entry and derives balances from the journal', async () => {
    const entry = await ledger.postEntry(capture('cap-1', 10_000, 320));

    expect(entry.id).toBeGreaterThan(0);
    expect(entry.postings).toHaveLength(3);

    expect(await balanceOf('scheme_receivable')).toBe(10_000);
    expect(await balanceOf('merchant_payable')).toBe(-9_680);
    expect(await balanceOf('platform_fees')).toBe(-320);

    const trial = await ledger.trialBalance();
    expect(trial.totalMinor).toBe(0);
    expect(trial.balanced).toBe(true);
  });

  it('returns exact integers, not strings, for BIGINT balances', async () => {
    await ledger.postEntry(capture('cap-types', 10_000, 320));
    // SUM(bigint) is NUMERIC in Postgres and would arrive as a string; the view casts it back.
    // Getting this wrong turns a balance sum into string concatenation.
    expect(typeof (await balanceOf('scheme_receivable'))).toBe('number');
  });

  /** Idempotency on externalRef is what makes the at-least-once event path safe to replay. */
  it('is idempotent on externalRef', async () => {
    const first = await ledger.postEntry(capture('cap-idem', 5_000, 175));
    const second = await ledger.postEntry(capture('cap-idem', 5_000, 175));

    expect(second.id).toBe(first.id);
    expect(await balanceOf('scheme_receivable')).toBe(5_000);
  });

  it('serves concurrent duplicate posts of the same ref as one entry', async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () => ledger.postEntry(capture('cap-race', 7_000, 233))),
    );

    const ids = new Set(results.map((entry) => entry.id));
    expect(ids.size).toBe(1);
    expect(await balanceOf('scheme_receivable')).toBe(7_000);
  });

  it('keeps the books balanced under concurrent distinct postings', async () => {
    await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        ledger.postEntry(capture(`cap-conc-${String(index)}`, 1_000 + index, 59)),
      ),
    );

    // SERIALIZABLE + retry is the concurrency model; the observable property is that nothing drifts.
    expect((await ledger.trialBalance()).totalMinor).toBe(0);
  });

  /** The second, independent enforcement of the balance invariant — at the database boundary. */
  it('database refuses an unbalanced entry even when the domain is bypassed', async () => {
    await expect(
      db.transaction(async () => {
        const { id } = await db.one<{ id: number }>(
          `INSERT INTO journal_entry (external_ref, description)
           VALUES ('bad-entry', 'unbalanced') RETURNING id`,
        );
        const account = await db.one<{ id: number }>("SELECT id FROM account WHERE code = 'cash'");
        await db.execute(
          'INSERT INTO posting (journal_entry_id, account_id, amount_minor) VALUES ($1, $2, $3)',
          [id, account.id, 999],
        );
        // Force the deferred check to run now rather than at COMMIT, so the assertion sees it.
        await db.execute('SET CONSTRAINTS ALL IMMEDIATE');
      }),
    ).rejects.toThrow(/does not balance/);
  });

  it('rejects an UPDATE — the ledger is append-only', async () => {
    await ledger.postEntry(capture('cap-append', 2_000, 88));

    await expect(
      db.execute('UPDATE posting SET amount_minor = 0 WHERE amount_minor > 0'),
    ).rejects.toThrow(/append-only/);
  });

  it('rejects a DELETE — corrections are reversing entries', async () => {
    await ledger.postEntry(capture('cap-del', 2_000, 88));

    await expect(db.execute('DELETE FROM posting')).rejects.toThrow(/append-only/);
    await expect(db.execute('DELETE FROM journal_entry')).rejects.toThrow(/append-only/);
  });

  it('a reversing entry is how a mistake is undone', async () => {
    await ledger.postEntry(capture('cap-oops', 10_000, 320));
    await ledger.postEntry({
      externalRef: 'reverse:cap-oops',
      description: 'reversal of cap-oops',
      postings: [
        { account: 'scheme_receivable', amountMinor: -10_000 },
        { account: 'merchant_payable', amountMinor: 9_680 },
        { account: 'platform_fees', amountMinor: 320 },
      ],
    });

    // The original entry is still on the record; the balances are back to zero.
    expect(await balanceOf('scheme_receivable')).toBe(0);
    const journal = await ledger.recentEntries(10);
    expect(journal).toHaveLength(2);
    expect((await ledger.trialBalance()).balanced).toBe(true);
  });

  describe('HTTP contract', () => {
    it('rejects an unbalanced entry as 400 problem+json', async () => {
      const response = await request(app.getHttpServer())
        .post('/journal-entries')
        .send({
          externalRef: 'http-bad',
          description: 'unbalanced',
          postings: [
            { account: 'cash', amountMinor: 100 },
            { account: 'platform_fees', amountMinor: -99 },
          ],
        })
        .expect(400);

      expect(response.headers['content-type']).toContain('application/problem+json');
      expect(response.body).toMatchObject({
        status: 400,
        title: 'Bad Request',
        detail: expect.stringContaining('does not balance'),
      });
    });

    it('rejects an unknown account code as 422', async () => {
      await request(app.getHttpServer())
        .post('/journal-entries')
        .send({
          externalRef: 'http-unknown',
          description: 'unknown account',
          postings: [
            { account: 'not_an_account', amountMinor: 100 },
            { account: 'cash', amountMinor: -100 },
          ],
        })
        .expect(422);
    });

    it('rejects an unrecognised field rather than silently dropping it', async () => {
      await request(app.getHttpServer())
        .post('/journal-entries')
        .send({
          externalRef: 'http-extra',
          description: 'extra field',
          sneaky: true,
          postings: [
            { account: 'cash', amountMinor: 100 },
            { account: 'platform_fees', amountMinor: -100 },
          ],
        })
        .expect(400);
    });

    it('exposes the trial balance for outside verification', async () => {
      await ledger.postEntry(capture('http-trial', 12_000, 378));

      const response = await request(app.getHttpServer()).get('/trial-balance').expect(200);
      expect(response.body).toMatchObject({ totalMinor: 0, balanced: true });
    });

    it('404s an unknown journal entry ref', async () => {
      await request(app.getHttpServer()).get('/journal-entries/nope').expect(404);
    });
  });
});
