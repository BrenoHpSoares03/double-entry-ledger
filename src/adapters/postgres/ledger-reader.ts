import type { LedgerReader, Statement } from '../../application/ports.ts';
import type { Account } from '../../domain/account.ts';
import { Money } from '../../domain/money.ts';
import type { Transfer } from '../../domain/transfer.ts';
import type { Client, Pool } from './pool.ts';
import { reportingOutages } from './unavailable.ts';

export type AccountRow = {
  id: string;
  name: string;
  currency: string;
  allow_negative: boolean;
  balance: string;
  created_at: Date;
};

export function toAccount(row: AccountRow): Account {
  return {
    id: row.id,
    name: row.name,
    allowNegative: row.allow_negative,
    balance: new Money(BigInt(row.balance), row.currency),
    createdAt: row.created_at,
  };
}

type TransferRow = {
  id: string;
  description: string;
  reverses_id: string | null;
  created_at: Date;
  account_id: string;
  amount: string;
};

/** In no particular order. Ids that do not exist are left out. */
export async function selectTransfers(db: Pool | Client, ids: string[]): Promise<Transfer[]> {
  const { rows } = await db.query<TransferRow>(
    `SELECT t.id, t.description, t.reverses_id, t.created_at, e.account_id, e.amount
     FROM transfers t JOIN entries e ON e.transfer_id = t.id
     WHERE t.id = ANY ($1::uuid[]) ORDER BY e.id`,
    [ids],
  );
  const transfers = new Map<string, Transfer>();
  for (const row of rows) {
    const { id, description, reverses_id: reversesId, created_at: createdAt } = row;
    const transfer = transfers.get(id) ?? { id, description, reversesId, createdAt, entries: [] };
    transfer.entries.push({ accountId: row.account_id, amount: BigInt(row.amount) });
    transfers.set(id, transfer);
  }
  return [...transfers.values()];
}

export async function selectTransfer(db: Pool | Client, id: string): Promise<Transfer | undefined> {
  const [transfer] = await selectTransfers(db, [id]);
  return transfer;
}

export class PostgresLedgerReader implements LedgerReader {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  findAccount(id: string): Promise<Account | undefined> {
    return reportingOutages(async () => {
      const { rows } = await this.#pool.query<AccountRow>(
        `SELECT a.*, (SELECT sum(b.balance) FROM account_balances b WHERE b.account_id = a.id) AS balance
         FROM accounts a WHERE a.id = $1`,
        [id],
      );
      return rows[0] && toAccount(rows[0]);
    });
  }

  findTransfer(id: string): Promise<Transfer | undefined> {
    return reportingOutages(() => selectTransfer(this.#pool, id));
  }

  readStatement(accountId: string, page: { limit: number; before?: bigint | undefined }): Promise<Statement> {
    return reportingOutages(async () => {
      const { rows } = await this.#pool.query<{
        id: string;
        transfer_id: string;
        description: string;
        amount: string;
        created_at: Date;
      }>(
        `SELECT e.id, e.transfer_id, t.description, e.amount, t.created_at
         FROM entries e JOIN transfers t ON t.id = e.transfer_id
         WHERE e.account_id = $1 AND ($2::bigint IS NULL OR e.id < $2)
         ORDER BY e.id DESC
         LIMIT $3`,
        [accountId, page.before ?? null, page.limit],
      );
      return {
        entries: rows.map((row) => ({
          id: BigInt(row.id),
          transferId: row.transfer_id,
          description: row.description,
          amount: BigInt(row.amount),
          createdAt: row.created_at,
        })),
      };
    });
  }
}
