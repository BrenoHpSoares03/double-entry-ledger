import type { EventMessage } from '../../application/events.ts';
import type { Claim, LedgerTransaction } from '../../application/ports.ts';
import type { AccountState } from '../../domain/account.ts';
import { Money } from '../../domain/money.ts';
import type { Entry, Transfer } from '../../domain/transfer.ts';
import { selectTransfer } from './ledger-reader.ts';
import type { Client } from './pool.ts';

export type AccountLock = 'FOR NO KEY UPDATE' | '';

/** The steps of a transfer in SQL. Each concurrency strategy decides how accounts are read. */
export class PostgresLedgerTransaction implements LedgerTransaction {
  readonly #client: Client;
  readonly #accountLock: AccountLock;

  constructor(client: Client, accountLock: AccountLock) {
    this.#client = client;
    this.#accountLock = accountLock;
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

  /** Always reads in id order, so two transfers that lock the same accounts cannot deadlock. */
  async accountsForUpdate(ids: string[]): Promise<Map<string, AccountState>> {
    const { rows } = await this.#client.query<{
      id: string;
      currency: string;
      allow_negative: boolean;
      balance: string;
    }>(
      `SELECT id, currency, allow_negative, balance FROM accounts
       WHERE id = ANY ($1::uuid[]) ORDER BY id ${this.#accountLock}`,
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
    // Without account locks, updating in id order is what keeps most rivals from deadlocking.
    const ordered = [...balances].sort(([a], [b]) => (a < b ? -1 : 1));
    await this.#client.query(
      `UPDATE accounts a SET balance = b.balance
       FROM unnest($1::uuid[], $2::bigint[]) AS b (account_id, balance)
       WHERE a.id = b.account_id`,
      [ordered.map(([id]) => id), ordered.map(([, balance]) => balance.amount)],
    );
  }

  findTransfer(id: string): Promise<Transfer | undefined> {
    return selectTransfer(this.#client, id);
  }

  async enqueue({ id, type, key, payload }: EventMessage): Promise<void> {
    await this.#client.query('INSERT INTO outbox (event_id, type, key, payload) VALUES ($1, $2, $3, $4)', [
      id,
      type,
      key,
      payload,
    ]);
  }

  async #alreadyRecorded(sql: string, value: string): Promise<Claim> {
    const { rows } = await this.#client.query<{ id: string; request_hash: string | null }>(sql, [value]);
    const found = rows[0] as { id: string; request_hash: string | null };
    return { claimed: false, transferId: found.id, requestHash: found.request_hash };
  }
}
