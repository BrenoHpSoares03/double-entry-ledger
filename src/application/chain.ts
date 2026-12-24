import { createHash } from 'node:crypto';
import type { Transfer } from '../domain/transfer.ts';
import { blockSealed } from './events.ts';
import type { ChainReader, ChainWriter, PublishedBlocks } from './ports.ts';

/** A group of transfers whose hash also covers the block before it. */
export type Block = {
  height: number;
  previousHash: string;
  hash: string;
  transferCount: number;
  sealedAt: Date;
};

/** What the first block has in place of a previous hash. */
const NO_BLOCK = '0'.repeat(64);

const sha256 = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function hashTransfer({ id, description, reversesId, createdAt, entries }: Transfer): string {
  const lines = entries.map(({ accountId, amount }) => `${accountId}:${amount}`).sort();
  return sha256([id, description, reversesId, createdAt.toISOString(), lines]);
}

function hashBlock(block: Omit<Block, 'hash' | 'transferCount'>, transfers: Transfer[]): string {
  const { height, previousHash, sealedAt } = block;
  return sha256([height, previousHash, sealedAt.toISOString(), transfers.map(hashTransfer)]);
}

/** Seals up to `limit` waiting transfers into the next block, and answers how many it sealed. */
export function sealNextBlock(chain: ChainWriter, limit: number): Promise<number> {
  return chain.extend(async (transaction) => {
    const transfers = await transaction.takeUnsealed(limit);
    if (transfers.length === 0) return 0;

    const last = await transaction.lastBlock();
    const block = {
      height: (last?.height ?? 0) + 1,
      previousHash: last?.hash ?? NO_BLOCK,
      sealedAt: new Date(),
    };
    const sealed = { ...block, hash: hashBlock(block, transfers), transferCount: transfers.length };
    await transaction.append(
      sealed,
      transfers.map((transfer) => transfer.id),
    );
    await transaction.enqueue(blockSealed(sealed));
    return transfers.length;
  });
}

export type ChainReport = {
  blocks: number;
  transfers: number;
  /** Recorded, but not part of a block yet. */
  waiting: number;
  /** Sealed, but not found among the published ones. Absent when nothing was compared. */
  unpublished?: number;
  /** The first sign that something was changed behind the ledger's back. */
  problem?: string;
};

export type VerifyOptions = {
  published?: PublishedBlocks | undefined;
  pageSize?: number;
  now?: Date;
};

/** Longer than the relay takes to publish a block when all is well. */
const PUBLISHED_WITHIN_MS = 5 * 60_000;

/**
 * Works out every hash again from the transfers as they are now, and stops at the first block that does not match.
 * With `published`, it also compares the blocks with the hashes that already left the database.
 */
export async function verifyChain(
  chain: ChainReader,
  { published, pageSize = 20, now = new Date() }: VerifyOptions = {},
): Promise<ChainReport> {
  const { waiting, missing } = await chain.countUnsealed();
  const publishedHashes = await published?.hashesByHeight();
  const report: ChainReport = { blocks: 0, transfers: 0, waiting };
  let unpublished = 0;
  let previousHash = NO_BLOCK;

  for (;;) {
    const page = await chain.readBlocks(report.blocks, pageSize);
    for (const { block, transfers } of page) {
      const height = report.blocks + 1;
      const broken = (reason: string) => ({ ...report, problem: `Block ${height} ${reason}` });
      if (block.height !== height) return broken('is missing');
      if (block.previousHash !== previousHash) return broken('does not follow the block before it');
      if (block.transferCount !== transfers.length || block.hash !== hashBlock(block, transfers)) {
        return broken('does not match its transfers');
      }
      if (publishedHashes && !publishedHashes.has(height)) {
        // Nothing outside the database vouches for this block.
        const age = now.getTime() - block.sealedAt.getTime();
        if (age > PUBLISHED_WITHIN_MS) return broken('was never published');
        unpublished++;
      } else if (publishedHashes && publishedHashes.get(height) !== block.hash) {
        return broken('is not the block that was published');
      }
      previousHash = block.hash;
      report.blocks = height;
      report.transfers += transfers.length;
    }
    if (page.length < pageSize) break;
  }

  if (publishedHashes) report.unpublished = unpublished;
  let lastPublished = 0;
  for (const height of publishedHashes?.keys() ?? []) lastPublished = Math.max(lastPublished, height);
  if (lastPublished > report.blocks) {
    return { ...report, problem: `Block ${report.blocks + 1} was published, but is missing` };
  }
  if (missing > 0) {
    return { ...report, problem: `Transfers neither in a block nor waiting for one: ${missing}` };
  }
  return report;
}
