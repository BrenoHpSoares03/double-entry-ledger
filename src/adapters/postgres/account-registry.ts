import type { AccountRegistry, NewAccount } from '../../application/ports.ts';
import type { Account } from '../../domain/account.ts';
import { type AccountRow, toAccount } from './ledger-reader.ts';
import type { Pool } from './pool.ts';
import { reportingOutages } from './unavailable.ts';

export class PostgresAccountRegistry implements AccountRegistry {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  openAccount({ name, currency, allowNegative }: NewAccount): Promise<Account> {
    return reportingOutages(async () => {
      const { rows } = await this.#pool.query<AccountRow>(
        'INSERT INTO accounts (name, currency, allow_negative) VALUES ($1, $2, $3) RETURNING *',
        [name, currency, allowNegative],
      );
      return toAccount(rows[0] as AccountRow);
    });
  }
}
