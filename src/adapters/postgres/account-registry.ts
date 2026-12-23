import type { AccountRegistry, NewAccount } from '../../application/ports.ts';
import type { Account } from '../../domain/account.ts';
import { type AccountRow, toAccount } from './ledger-reader.ts';
import type { Pool } from './pool.ts';
import { reportingOutages } from './unavailable.ts';

/**
 * An account that may go negative is usually one that half the transfers touch, such as fees. Splitting its balance
 * lets that many of them run at once. Each account keeps its own number, so changing this affects only new ones.
 */
const PARTS_WHEN_SPLIT = 64;

export class PostgresAccountRegistry implements AccountRegistry {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  openAccount({ name, currency, allowNegative }: NewAccount): Promise<Account> {
    return reportingOutages(async () => {
      const { rows } = await this.#pool.query<AccountRow>(
        `WITH account AS (
           INSERT INTO accounts (name, currency, allow_negative, parts) VALUES ($1, $2, $3, $4) RETURNING *
         ), balances AS (
           INSERT INTO account_balances (account_id, part, allow_negative)
           SELECT id, generate_series(0, parts - 1), allow_negative FROM account
         )
         SELECT *, 0 AS balance FROM account`,
        [name, currency, allowNegative, allowNegative ? PARTS_WHEN_SPLIT : 1],
      );
      return toAccount(rows[0] as AccountRow);
    });
  }
}
