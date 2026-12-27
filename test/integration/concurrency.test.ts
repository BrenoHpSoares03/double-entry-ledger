import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { LockingTransactions } from '../../src/adapters/postgres/locking-transactions.ts';
import { createPool } from '../../src/adapters/postgres/pool.ts';
import { SerializableTransactions } from '../../src/adapters/postgres/serializable-transactions.ts';
import type { TransactionRunner } from '../../src/application/ports.ts';
import { getAccount } from '../../src/application/queries.ts';
import { reverseTransfer } from '../../src/application/transfers.ts';
import { appUrl } from '../database.ts';
import { fundedAccount, ledgerOn, pay } from '../support.ts';

// Every request queues at once for a connection and then for the same few accounts. On a slow disk that takes seconds,
// so no wait may time out here. A statement that waits for a lock counts as running.
const patience = 30_000;
const pool = createPool(appUrl, {
  max: 30,
  acquireTimeoutMs: patience,
  lockTimeoutMs: patience,
  statementTimeoutMs: patience,
});
afterAll(() => pool.end());

// Hundreds of requests fight over one account here, far more than the default number of attempts allows.
const patient = { maxAttempts: 1_000, maxDelayMs: 50 };
// Serializable isolation runs each transfer about ten times under this much contention, so it gets fewer of them.
const strategies: [string, TransactionRunner, number][] = [
  ['account locks', new LockingTransactions(pool), 3_000],
  ['serializable isolation', new SerializableTransactions(pool, patient), 600],
];

/** Compares each stored balance with the sum of the entries behind it. */
async function accountsThatDrifted(ids: string[]): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT a.id FROM accounts a
     WHERE a.id = ANY ($1::uuid[])
       AND (SELECT sum(b.balance) FROM account_balances b WHERE b.account_id = a.id)
        <> (SELECT coalesce(sum(e.amount), 0) FROM entries e WHERE e.account_id = a.id)`,
    [ids],
  );
  return rows.map((row) => row.id);
}

describe.each(strategies)('concurrent transfers with %s', (_name, transactions, transfers) => {
  const ledger = ledgerOn(pool, transactions);
  const balanceOf = async (id: string) => (await getAccount(ledger.reader, id)).balance.amount;

  it('never lets an account spend the same money twice', async () => {
    const ana = await fundedAccount(ledger, 1_000n);
    const bruno = await fundedAccount(ledger, 0n);

    const results = await Promise.allSettled(
      Array.from({ length: 200 }, () => pay(transactions, { from: ana, to: bruno, amount: 100n })),
    );

    const refused = results.filter((result) => result.status === 'rejected');
    expect(refused).toHaveLength(190);
    for (const { reason } of refused) expect(reason).toMatchObject({ code: 'insufficient_funds' });
    expect([await balanceOf(ana), await balanceOf(bruno)]).toEqual([0n, 1_000n]);
  });

  it('keeps every balance exact across many transfers in all directions', async () => {
    const accounts = await Promise.all(Array.from({ length: 6 }, () => fundedAccount(ledger, 50_000n)));

    // Opposite directions between the same pairs are what would deadlock without a fixed lock order.
    const results = await Promise.allSettled(
      Array.from({ length: transfers }, (_, i) => {
        const from = i % 6;
        const to = (from + 1 + (Math.floor(i / 6) % 5)) % 6;
        return pay(transactions, {
          from: accounts[from] as string,
          to: accounts[to] as string,
          amount: BigInt((i % 97) + 1),
        });
      }),
    );

    expect(results.filter((result) => result.status === 'rejected')).toEqual([]);
    const balances = await Promise.all(accounts.map(balanceOf));
    expect(balances.reduce((sum, balance) => sum + balance, 0n)).toBe(300_000n);
    expect(await accountsThatDrifted(accounts)).toEqual([]);
  });

  it('keeps a split balance exact while every transfer pays the same account', async () => {
    const fees = await ledger.accounts.openAccount({ name: 'Fees', currency: 'BRL', allowNegative: true });
    const payers = await Promise.all(Array.from({ length: 10 }, () => fundedAccount(ledger, 1_000n)));

    await Promise.all(
      Array.from({ length: 400 }, (_, i) =>
        pay(transactions, { from: payers[i % 10] as string, to: fees.id, amount: BigInt((i % 7) + 1) }),
      ),
    );

    const { rows } = await pool.query(
      'SELECT count(*)::int AS used FROM account_balances WHERE account_id = $1 AND balance > 0',
      [fees.id],
    );
    expect(rows[0].used).toBeGreaterThan(1);
    expect(await balanceOf(fees.id)).toBe(1_597n);
    expect(await accountsThatDrifted([fees.id, ...payers])).toEqual([]);
  });

  it('moves money once when the same request arrives 50 times together', async () => {
    const ana = await fundedAccount(ledger, 1_000n);
    const bruno = await fundedAccount(ledger, 0n);
    const key = randomUUID();

    const results = await Promise.all(
      Array.from({ length: 50 }, () => pay(transactions, { from: ana, to: bruno, amount: 100n, key })),
    );

    expect(new Set(results.map(({ transfer }) => transfer.id)).size).toBe(1);
    expect(results.filter(({ replayed }) => !replayed)).toHaveLength(1);
    expect(await balanceOf(bruno)).toBe(100n);
  });

  it('reverses once when the reversal is asked for 20 times together', async () => {
    const ana = await fundedAccount(ledger, 1_000n);
    const bruno = await fundedAccount(ledger, 0n);
    const { transfer } = await pay(transactions, { from: ana, to: bruno, amount: 400n });

    const results = await Promise.all(
      Array.from({ length: 20 }, () => reverseTransfer(transactions, transfer.id)),
    );

    expect(results.filter(({ replayed }) => !replayed)).toHaveLength(1);
    expect([await balanceOf(ana), await balanceOf(bruno)]).toEqual([1_000n, 0n]);
  });
});

describe('serializable isolation', () => {
  it('gives up after its last attempt, with an error that is safe to retry', async () => {
    let retries = 0;
    const impatient = new SerializableTransactions(pool, { maxAttempts: 3, onRetry: () => retries++ });
    const conflict = Object.assign(new Error('could not serialize access'), { code: '40001' });

    await expect(impatient.run(() => Promise.reject(conflict))).rejects.toMatchObject({
      name: 'LedgerUnavailable',
    });
    expect(retries).toBe(2);
  });
});
