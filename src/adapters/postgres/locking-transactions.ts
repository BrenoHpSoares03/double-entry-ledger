import type { Claim, LedgerTransaction, TransactionRunner } from '../../application/ports.ts';
import type { AccountState } from '../../domain/account.ts';
import { Money } from '../../domain/money.ts';
import type { Entry, Transfer } from '../../domain/transfer.ts';
import { selectTransfer } from './ledger-reader.ts';
import { type Client, type Pool, withTransaction } from './pool.ts';
import { reportingOutages } from './unavailable.ts';

/** Keeps balances exact by locking the accounts of a transfer before reading them. */
export class LockingTransactions implements TransactionRunner {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  run<T>(work: (transaction: LedgerTransaction) => Promise<T>): Promise<T> {
    return reportingOutages(() =>
      withTransaction(this.#pool, (client) => work(new LockingTransaction(client))),
    );
  }
}

class LockingTransaction implements LedgerTransaction {
  readonly #client: Client;

  constructor(client: Client) {
    this.#client = client;
  }

  async claimKey(key: string, requestHash: string, description: string): Promise<Claim> {
    const claimed = await this.#client.query<{ id: string }>(
      `INSERT INTO transfers (idempotency_key, request_hash, description) VALUES ($1, $2, $3)
       ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
      [key, requestHash, description],
    );
    if (claimed.rows[0]) return { claimed: true, transferId: claimed.rows[0].id };
    return this.#alreadyRecorded('SELECT id, request_hash FROM transfers WHERE idempotency_key = $1', key);
  }

  async claimReversal(originalId: string, description: string): Promise<Claim> {
    const claimed = await this.#client.query<{ id: string }>(
      `INSERT INTO transfers (reverses_id, description) VALUES ($1, $2)
       ON CONFLICT (reverses_id) DO NOTHING RETURNING id`,
      [originalId, description],
    );
    if (claimed.rows[0]) return { claimed: true, transferId: claimed.rows[0].id };
    return this.#alreadyRecorded('SELECT id, request_hash FROM transfers WHERE reverses_id = $1', originalId);
  }

  /** Always locks in id order, so two transfers over the same accounts cannot deadlock. */
  async accountsForUpdate(ids: string[]): Promise<Map<string, AccountState>> {
    const { rows } = await this.#client.query<{
      id: string;
      currency: string;
      allow_negative: boolean;
      balance: string;
    }>(
      `SELECT id, currency, allow_negative, balance FROM accounts
       WHERE id = ANY ($1::uuid[]) ORDER BY id FOR NO KEY UPDATE`,
      [ids],
    );
    return new Map(
      rows.map((row) => [
        row.id,
        {
          id: row.id,
          allowNegative: row.allow_negative,
          balance: new Money(BigInt(row.balance), row.currency),
        },
      ]),
    );
  }

  async record(transferId: string, entries: Entry[], balances: Map<string, Money>): Promise<void> {
    await this.#client.query(
      `INSERT INTO entries (transfer_id, account_id, amount)
       SELECT $1, * FROM unnest($2::uuid[], $3::bigint[])`,
      [transferId, entries.map((entry) => entry.accountId), entries.map((entry) => entry.amount)],
    );
    await this.#client.query(
      `UPDATE accounts a SET balance = b.balance
       FROM unnest($1::uuid[], $2::bigint[]) AS b (account_id, balance)
       WHERE a.id = b.account_id`,
      [[...balances.keys()], [...balances.values()].map((balance) => balance.amount)],
    );
  }

  findTransfer(id: string): Promise<Transfer | undefined> {
    return selectTransfer(this.#client, id);
  }

  async #alreadyRecorded(sql: string, value: string): Promise<Claim> {
    const { rows } = await this.#client.query<{ id: string; request_hash: string | null }>(sql, [value]);
    const found = rows[0] as { id: string; request_hash: string | null };
    return { claimed: false, transferId: found.id, requestHash: found.request_hash };
  }
}
