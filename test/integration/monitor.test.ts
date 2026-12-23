import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LockingTransactions } from '../../src/adapters/postgres/locking-transactions.ts';
import { migrate } from '../../src/adapters/postgres/migrate.ts';
import { PostgresMonitor } from '../../src/adapters/postgres/monitor.ts';
import { createPool } from '../../src/adapters/postgres/pool.ts';
import { temporaryDatabase } from '../database.ts';
import { fundedAccount, ledgerOn } from '../support.ts';

// Counts everything in the database, so it needs one that no other test writes to.
const database = await temporaryDatabase();
const owner = createPool(database.ownerUrl);
const app = createPool(database.as('ledger_app'));
const pool = createPool(database.as('ledger_monitor'));
const monitor = new PostgresMonitor(pool);

beforeAll(() => migrate(owner));
afterAll(async () => {
  await Promise.all([owner.end(), app.end(), pool.end()]);
  await database.drop();
});

describe('monitor', () => {
  it('finds nothing wrong in an empty ledger', async () => {
    expect(await monitor.checkBooks()).toEqual({ imbalance: [], accountsOutOfBalance: 0 });
    expect(await monitor.checkQueues()).toEqual({
      eventsWaiting: 0,
      oldestEventSeconds: 0,
      transfersUnsealed: 0,
      oldestUnsealedSeconds: 0,
      blocks: 0,
    });
  });

  it('sees events and transfers that wait, and how long accounts took to lock', async () => {
    const waits: number[] = [];
    const transactions = new LockingTransactions(app, { onLocked: (seconds) => waits.push(seconds) });
    await fundedAccount(ledgerOn(app, transactions), 100n);

    expect(await monitor.checkQueues()).toEqual({
      eventsWaiting: 1,
      oldestEventSeconds: expect.toSatisfy((age) => age > 0 && age < 30),
      transfersUnsealed: 1,
      oldestUnsealedSeconds: expect.toSatisfy((age) => age > 0 && age < 30),
      blocks: 0,
    });
    expect(waits).toEqual([expect.toSatisfy((seconds) => seconds > 0 && seconds < 3)]);
  });

  it('notices money that appeared from nowhere', async () => {
    const balanced = { imbalance: [{ currency: 'BRL', amount: 0 }], accountsOutOfBalance: 0 };
    expect(await monitor.checkBooks()).toEqual(balanced);

    await owner.query('UPDATE account_balances SET balance = balance + 7 WHERE NOT allow_negative');

    expect(await monitor.checkBooks()).toEqual({
      imbalance: [{ currency: 'BRL', amount: 7 }],
      accountsOutOfBalance: 1,
    });
  });

  it.each([
    'SELECT description FROM transfers',
    'SELECT payload FROM outbox',
    'SELECT name FROM accounts',
    'UPDATE account_balances SET balance = 0',
  ])('cannot run: %s', async (statement) => {
    await expect(pool.query(statement)).rejects.toThrow('permission denied');
  });
});
