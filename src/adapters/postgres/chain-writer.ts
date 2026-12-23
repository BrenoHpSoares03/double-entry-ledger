import type { Block } from '../../application/chain.ts';
import type { EventMessage } from '../../application/events.ts';
import type { ChainTransaction, ChainWriter } from '../../application/ports.ts';
import type { Transfer } from '../../domain/transfer.ts';
import { type BlockRow, toBlock } from './chain-reader.ts';
import { selectTransfers } from './ledger-reader.ts';
import { insertEvent } from './outbox.ts';
import { type Client, type Pool, withTransaction } from './pool.ts';
import { reportingOutages } from './unavailable.ts';

/** Any number that no other advisory lock of this database uses. */
const CHAIN_LOCK = 7_001;

export class PostgresChainWriter implements ChainWriter {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  extend<T>(work: (transaction: ChainTransaction) => Promise<T>): Promise<T> {
    return reportingOutages(() =>
      withTransaction(this.#pool, async (client) => {
        // Two blocks built at once would both follow the same one. PostgreSQL frees this lock with the transaction.
        await client.query('SELECT pg_advisory_xact_lock($1)', [CHAIN_LOCK]);
        return work(new PostgresChainTransaction(client));
      }),
    );
  }
}

class PostgresChainTransaction implements ChainTransaction {
  readonly #client: Client;

  constructor(client: Client) {
    this.#client = client;
  }

  async takeUnsealed(limit: number): Promise<Transfer[]> {
    const { rows } = await this.#client.query<{ position: string; transfer_id: string }>(
      `DELETE FROM unsealed_transfers
       WHERE position IN (SELECT position FROM unsealed_transfers ORDER BY position LIMIT $1)
       RETURNING position, transfer_id`,
      [limit],
    );
    const order = new Map(rows.map((row) => [row.transfer_id, Number(row.position)]));
    const position = ({ id }: Transfer) => order.get(id) as number;
    const transfers = await selectTransfers(this.#client, [...order.keys()]);
    return transfers.sort((a, b) => position(a) - position(b));
  }

  async lastBlock(): Promise<Block | undefined> {
    const { rows } = await this.#client.query<BlockRow>('SELECT * FROM blocks ORDER BY height DESC LIMIT 1');
    return rows[0] && toBlock(rows[0]);
  }

  async append(block: Block, transferIds: string[]): Promise<void> {
    await this.#client.query(
      `INSERT INTO blocks (height, previous_hash, hash, transfer_count, sealed_at) VALUES ($1, $2, $3, $4, $5)`,
      [block.height, block.previousHash, block.hash, block.transferCount, block.sealedAt],
    );
    await this.#client.query(
      `INSERT INTO block_transfers (transfer_id, height, position)
       SELECT id, $1, position FROM unnest($2::uuid[]) WITH ORDINALITY AS t (id, position)`,
      [block.height, transferIds],
    );
  }

  enqueue(event: EventMessage): Promise<void> {
    return insertEvent(this.#client, event);
  }
}
