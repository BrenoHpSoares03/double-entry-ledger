import type { LedgerTransaction, TransactionRunner } from '../../application/ports.ts';
import { PostgresLedgerTransaction } from './ledger-transaction.ts';
import { type Pool, withTransaction } from './pool.ts';
import { reportingOutages } from './unavailable.ts';

/** Keeps balances exact by locking the accounts of a transfer before reading them. */
export class LockingTransactions implements TransactionRunner {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  run<T>(work: (transaction: LedgerTransaction) => Promise<T>): Promise<T> {
    return reportingOutages(() =>
      withTransaction(this.#pool, (client) =>
        work(new PostgresLedgerTransaction(client, 'FOR NO KEY UPDATE OF b')),
      ),
    );
  }
}
