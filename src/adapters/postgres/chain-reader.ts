import type { Block } from '../../application/chain.ts';
import type { ChainReader } from '../../application/ports.ts';
import type { Transfer } from '../../domain/transfer.ts';
import { selectTransfers } from './ledger-reader.ts';
import type { Pool } from './pool.ts';
import { reportingOutages } from './unavailable.ts';

export type BlockRow = {
  height: string;
  previous_hash: string;
  hash: string;
  transfer_count: number;
  sealed_at: Date;
};

export function toBlock(row: BlockRow): Block {
  return {
    height: Number(row.height),
    previousHash: row.previous_hash,
    hash: row.hash,
    transferCount: row.transfer_count,
    sealedAt: row.sealed_at,
  };
}

export class PostgresChainReader implements ChainReader {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  readBlocks(afterHeight: number, limit: number): Promise<{ block: Block; transfers: Transfer[] }[]> {
    return reportingOutages(async () => {
      const { rows } = await this.#pool.query<BlockRow & { transfer_ids: string[] }>(
        `SELECT b.*, ARRAY(
           SELECT transfer_id FROM block_transfers t WHERE t.height = b.height ORDER BY position
         ) AS transfer_ids
         FROM blocks b WHERE height > $1 ORDER BY height LIMIT $2`,
        [afterHeight, limit],
      );
      const found = await selectTransfers(
        this.#pool,
        rows.flatMap((row) => row.transfer_ids),
      );
      const byId = new Map(found.map((transfer) => [transfer.id, transfer]));
      return rows.map((row) => ({
        block: toBlock(row),
        transfers: row.transfer_ids.flatMap((id) => byId.get(id) ?? []),
      }));
    });
  }

  countUnsealed(): Promise<{ waiting: number; missing: number }> {
    return reportingOutages(async () => {
      // One statement sees one moment, so a block sealed meanwhile cannot make a transfer look missing.
      const { rows } = await this.#pool.query<{ waiting: number; missing: number }>(
        `SELECT count(*) FILTER (WHERE u.transfer_id IS NOT NULL)::int AS waiting,
                count(*) FILTER (WHERE u.transfer_id IS NULL)::int AS missing
         FROM transfers t LEFT JOIN unsealed_transfers u ON u.transfer_id = t.id
         WHERE NOT EXISTS (SELECT 1 FROM block_transfers b WHERE b.transfer_id = t.id)`,
      );
      return rows[0] as { waiting: number; missing: number };
    });
  }
}
