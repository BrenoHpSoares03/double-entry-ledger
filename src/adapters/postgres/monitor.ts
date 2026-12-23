import type { Pool } from './pool.ts';
import { reportingOutages } from './unavailable.ts';

export type Books = {
  /** The sum of all balances of each currency. Anything but zero means money appeared or vanished. */
  imbalance: { currency: string; amount: number }[];
  /** Accounts whose balance is not the sum of their entries. */
  accountsOutOfBalance: number;
};

export type Queues = {
  eventsWaiting: number;
  oldestEventSeconds: number;
  transfersUnsealed: number;
  oldestUnsealedSeconds: number;
  blocks: number;
};

/** Measures the ledger from the outside, with a user that can only read. */
export class PostgresMonitor {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  /** Reads every entry, so it takes longer as the ledger grows. Run it now and then. */
  checkBooks(): Promise<Books> {
    return reportingOutages(async () => {
      const imbalance = await this.#pool.query<{ currency: string; amount: string }>(
        `SELECT a.currency, sum(b.balance) AS amount
         FROM accounts a JOIN account_balances b ON b.account_id = a.id
         GROUP BY a.currency`,
      );
      const drifted = await this.#pool.query<{ count: number }>(
        `SELECT count(*)::int
         FROM (SELECT account_id, sum(balance) AS total FROM account_balances GROUP BY account_id) b
         LEFT JOIN (SELECT account_id, sum(amount) AS total FROM entries GROUP BY account_id) e USING (account_id)
         WHERE b.total <> coalesce(e.total, 0)`,
      );
      return {
        imbalance: imbalance.rows.map(({ currency, amount }) => ({ currency, amount: Number(amount) })),
        accountsOutOfBalance: (drifted.rows[0] as { count: number }).count,
      };
    });
  }

  checkQueues(): Promise<Queues> {
    return reportingOutages(async () => {
      const { rows } = await this.#pool.query<Queues>(
        `SELECT (SELECT count(*)::int FROM outbox WHERE published_at IS NULL) AS "eventsWaiting",
                coalesce(extract(epoch FROM now() - (
                  SELECT created_at FROM outbox WHERE published_at IS NULL ORDER BY id LIMIT 1
                ))::float8, 0) AS "oldestEventSeconds",
                (SELECT count(*)::int FROM unsealed_transfers) AS "transfersUnsealed",
                coalesce(extract(epoch FROM now() - (
                  SELECT t.created_at FROM unsealed_transfers u JOIN transfers t ON t.id = u.transfer_id
                  ORDER BY u.position LIMIT 1
                ))::float8, 0) AS "oldestUnsealedSeconds",
                (SELECT coalesce(max(height), 0)::int FROM blocks) AS blocks`,
      );
      return rows[0] as Queues;
    });
  }
}
