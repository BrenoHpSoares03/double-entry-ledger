import type { QueryResultRow } from 'pg';
import type { EventMessage } from '../../application/events.ts';
import type { Claim, LedgerTransaction } from '../../application/ports.ts';
import type { AccountState } from '../../domain/account.ts';
import { Money } from '../../domain/money.ts';
import type { Entry, Transfer } from '../../domain/transfer.ts';
import { selectTransfer } from './ledger-reader.ts';
import { insertEvent } from './outbox.ts';
import type { Client } from './pool.ts';

export type AccountLock = 'FOR NO KEY UPDATE OF b' | '';

/** The steps of a transfer in SQL. Each concurrency strategy decides how accounts are read. */
export class PostgresLedgerTransaction implements LedgerTransaction {
  readonly #client: Client;
  readonly #accountLock: AccountLock;
  readonly #onRead: (seconds: number) => void;
  /** Which part of each balance this transaction works on. */
  readonly #parts = new Map<string, number>();

  constructor(client: Client, accountLock: AccountLock, onRead: (seconds: number) => void = () => {}) {
    this.#client = client;
    this.#onRead = onRead;
    this.#accountLock = accountLock;
  }

  async claimKey(key: string, requestHash: string, description: string): Promise<Claim> {
    const claimed = await this.#query<{ id: string; created_at: Date }>(
      'claim-key',
      `INSERT INTO transfers (idempotency_key, request_hash, description) VALUES ($1, $2, $3)
       ON CONFLICT (idempotency_key) DO NOTHING RETURNING id, created_at`,
      [key, requestHash, description],
    );
    const [row] = claimed.rows;
    if (row) return { claimed: true, transferId: row.id, createdAt: row.created_at };
    return this.#alreadyRecorded('SELECT id, request_hash FROM transfers WHERE idempotency_key = $1', key);
  }

  async claimReversal(originalId: string, description: string): Promise<Claim> {
    const claimed = await this.#query<{ id: string; created_at: Date }>(
      'claim-reversal',
      `INSERT INTO transfers (reverses_id, description) VALUES ($1, $2)
       ON CONFLICT (reverses_id) DO NOTHING RETURNING id, created_at`,
      [originalId, description],
    );
    const [row] = claimed.rows;
    if (row) return { claimed: true, transferId: row.id, createdAt: row.created_at };
    return this.#alreadyRecorded('SELECT id, request_hash FROM transfers WHERE reverses_id = $1', originalId);
  }

  /**
   * Always reads in id order, so two transfers that lock the same accounts cannot deadlock.
   *
   * An account that is split gives a random part of its balance, so rivals mostly lock different rows.
   */
  async accountsForUpdate(ids: string[]): Promise<Map<string, AccountState>> {
    const started = performance.now();
    const { rows } = await this.#query<{
      id: string;
      currency: string;
      allow_negative: boolean;
      balance: string;
      part: number;
    }>(
      `read-accounts ${this.#accountLock}`,
      `SELECT a.id, a.currency, a.allow_negative, b.balance, b.part
       FROM accounts a JOIN account_balances b ON b.account_id = a.id AND b.part = floor($2::float8 * a.parts)::smallint
       WHERE a.id = ANY ($1::uuid[]) ORDER BY a.id ${this.#accountLock}`,
      [ids, Math.random()],
    );
    this.#onRead((performance.now() - started) / 1_000);
    for (const { id, part } of rows) this.#parts.set(id, part);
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
    // Without account locks, updating in id order is what keeps most rivals from deadlocking.
    const ordered = [...balances].sort(([a], [b]) => (a < b ? -1 : 1));
    // One statement instead of two, because rivals wait for the locks during every round trip.
    await this.#query(
      'record-entries',
      `WITH recorded AS (
         INSERT INTO entries (transfer_id, account_id, amount)
         SELECT $1, * FROM unnest($2::uuid[], $3::bigint[])
       )
       UPDATE account_balances b SET balance = new.balance
       FROM unnest($4::uuid[], $5::smallint[], $6::bigint[]) AS new (account_id, part, balance)
       WHERE b.account_id = new.account_id AND b.part = new.part`,
      [
        transferId,
        entries.map((entry) => entry.accountId),
        entries.map((entry) => entry.amount),
        ordered.map(([id]) => id),
        ordered.map(([id]) => this.#parts.get(id)),
        ordered.map(([, balance]) => balance.amount),
      ],
    );
  }

  findTransfer(id: string): Promise<Transfer | undefined> {
    return selectTransfer(this.#client, id);
  }

  enqueue(event: EventMessage): Promise<void> {
    return insertEvent(this.#client, event);
  }

  /** PostgreSQL keeps a named statement for the whole connection, instead of parsing it for every transfer. */
  #query<Row extends QueryResultRow>(name: string, text: string, values: unknown[]) {
    return this.#client.query<Row>({ name, text, values });
  }

  async #alreadyRecorded(sql: string, value: string): Promise<Claim> {
    const { rows } = await this.#client.query<{ id: string; request_hash: string | null }>(sql, [value]);
    const found = rows[0] as { id: string; request_hash: string | null };
    return { claimed: false, transferId: found.id, requestHash: found.request_hash };
  }
}
