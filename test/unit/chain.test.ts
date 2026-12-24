import { beforeAll, describe, expect, it } from 'vitest';
import { type Block, verifyChain } from '../../src/application/chain.ts';
import type { ChainReader } from '../../src/application/ports.ts';
import type { Transfer } from '../../src/domain/transfer.ts';
import { chainSpecs, sealAll } from '../specs/chain.ts';
import { fundedAccount, pay } from '../support.ts';
import { InMemoryLedger } from './in-memory-ledger.ts';

function newLedger() {
  const memory = new InMemoryLedger();
  return { memory, ledger: { accounts: memory, reader: memory, transactions: memory } };
}

describe('chain', () => {
  const { memory, ledger } = newLedger();
  chainSpecs(ledger, memory, memory);
});

describe('verifying a chain that was tampered with', () => {
  type Sealed = { block: Block; transfers: Transfer[] };
  let blocks: [Sealed, Sealed, Sealed];

  beforeAll(async () => {
    const { memory, ledger } = newLedger();
    const ana = await fundedAccount(ledger, 100n);
    const bruno = await fundedAccount(ledger, 0n);
    for (let i = 0; i < 5; i++) await pay(memory, { from: ana, to: bruno, amount: 1n });
    await sealAll(memory, 2);
    blocks = (await memory.readBlocks(0, 3)) as typeof blocks;
  });

  const chainOf = (sealed: Sealed[], missing = 0): ChainReader => ({
    readBlocks: async (after, limit) => sealed.slice(after, after + limit),
    countUnsealed: async () => ({ waiting: 0, missing }),
  });
  const withTransfer = ({ block, transfers }: Sealed, change: Partial<Transfer>): Sealed => ({
    block,
    transfers: transfers.map((transfer, i) => (i === 0 ? { ...transfer, ...change } : transfer)),
  });

  it.each<[string, Partial<Transfer>]>([
    ['amount', { entries: [{ accountId: 'a', amount: 5n }] }],
    ['description', { description: 'Edited' }],
    ['date', { createdAt: new Date(0) }],
    ['reversed transfer', { reversesId: 'another' }],
  ])('finds the block where the %s of a transfer changed', async (_name, change) => {
    const [first, second, third] = blocks;
    const report = await verifyChain(chainOf([first, withTransfer(second, change), third]));
    expect(report).toEqual({
      blocks: 1,
      transfers: 2,
      waiting: 0,
      problem: 'Block 2 does not match its transfers',
    });
  });

  it('finds a block that was removed, and one that was replaced', async () => {
    const [first, second, third] = blocks;
    expect(await verifyChain(chainOf([first, third]))).toMatchObject({ problem: 'Block 2 is missing' });
    const other = { ...second, block: { ...second.block, previousHash: 'other' } };
    expect(await verifyChain(chainOf([first, other, third]))).toMatchObject({
      problem: 'Block 2 does not follow the block before it',
    });
  });

  it('finds a chain that is consistent but is not the one that was published', async () => {
    const publishedAs = (hashes: [number, string][]) => ({ hashesByHeight: async () => new Map(hashes) });
    const [first, second, third] = blocks;

    const rewritten = publishedAs([[3, 'the original hash']]);
    expect(await verifyChain(chainOf([first, second, third]), { published: rewritten })).toMatchObject({
      problem: 'Block 3 is not the block that was published',
    });
    const longer = publishedAs([[3, third.block.hash]]);
    expect(await verifyChain(chainOf([first, second]), { published: longer })).toMatchObject({
      problem: 'Block 3 was published, but is missing',
    });
    expect(await verifyChain(chainOf([first, second, third]), { published: longer })).not.toHaveProperty(
      'problem',
    );
  });

  it('counts the blocks that were not published yet, and finds one that waited for too long', async () => {
    const [first, second, third] = blocks;
    const published = { hashesByHeight: async () => new Map([[1, first.block.hash]]) };
    const chain = chainOf([first, second, third]);

    const soon = new Date(second.block.sealedAt.getTime() + 60_000);
    expect(await verifyChain(chain, { published, now: soon })).toEqual({
      blocks: 3,
      transfers: 6,
      waiting: 0,
      unpublished: 2,
    });
    const late = new Date(second.block.sealedAt.getTime() + 10 * 60_000);
    expect(await verifyChain(chain, { published, now: late })).toMatchObject({
      blocks: 1,
      problem: 'Block 2 was never published',
    });
  });

  it('compares a chain with a very long published history', async () => {
    const hashes = new Map(Array.from({ length: 200_000 }, (_, i) => [i + 1, 'hash']));
    const published = { hashesByHeight: async () => hashes };
    expect(await verifyChain(chainOf([]), { published })).toMatchObject({
      problem: 'Block 1 was published, but is missing',
    });
  });

  it('finds transfers that never reached the queue', async () => {
    expect(await verifyChain(chainOf(blocks, 2))).toMatchObject({
      problem: 'Transfers neither in a block nor waiting for one: 2',
    });
  });
});
