import { setTimeout as sleep } from 'node:timers/promises';
import {
  type LedgerTransaction,
  LedgerUnavailable,
  type TransactionRunner,
} from '../../application/ports.ts';
import { PostgresLedgerTransaction } from './ledger-transaction.ts';
import { type Pool, withTransaction } from './pool.ts';
import { reportingOutages } from './unavailable.ts';

export type RetryOptions = {
  maxAttempts: number;
  /** Upper limit of the first wait. It doubles on each attempt, up to `maxDelayMs`. */
  firstDelayMs: number;
  maxDelayMs: number;
  onRetry: () => void;
};

const DEFAULTS: RetryOptions = { maxAttempts: 10, firstDelayMs: 5, maxDelayMs: 200, onRetry: () => {} };

/** Takes no account locks. PostgreSQL cancels transactions that conflict, and they run again from the start. */
export class SerializableTransactions implements TransactionRunner {
  readonly #pool: Pool;
  readonly #retry: RetryOptions;

  constructor(pool: Pool, retry: Partial<RetryOptions> = {}) {
    this.#pool = pool;
    this.#retry = { ...DEFAULTS, ...retry };
  }

  async run<T>(work: (transaction: LedgerTransaction) => Promise<T>): Promise<T> {
    const { maxAttempts, firstDelayMs, maxDelayMs, onRetry } = this.#retry;
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.#attempt(work);
      } catch (error) {
        if (!isConflict(error)) throw error;
        if (attempt >= maxAttempts) throw new LedgerUnavailable(error);
        onRetry();
        // The connection is back in the pool by now. A random wait keeps rivals from colliding again.
        await sleep(Math.random() * Math.min(maxDelayMs, firstDelayMs * 2 ** (attempt - 1)));
      }
    }
  }

  #attempt<T>(work: (transaction: LedgerTransaction) => Promise<T>): Promise<T> {
    return reportingOutages(() =>
      withTransaction(
        this.#pool,
        (client) => work(new PostgresLedgerTransaction(client, '')),
        'BEGIN ISOLATION LEVEL SERIALIZABLE',
      ),
    );
  }
}

function isConflict(error: unknown): boolean {
  const { code } = error as { code?: string };
  return code === '40001' || code === '40P01'; // serialization_failure, deadlock_detected
}
