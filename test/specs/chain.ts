import { expect, it } from 'vitest';
import { sealNextBlock, verifyChain } from '../../src/application/chain.ts';
import type { ChainReader, ChainWriter, Outbox } from '../../src/application/ports.ts';
import { fundedAccount, type Ledger, pay } from '../support.ts';
import { drain } from './outbox.ts';

/** Seals everything that is waiting, `size` transfers at a time, and answers the size of each block. */
export async function sealAll(chain: ChainWriter, size = 1_000): Promise<number[]> {
  const sizes = [];
  for (let sealed = await sealNextBlock(chain, size); sealed > 0; sealed = await sealNextBlock(chain, size)) {
    sizes.push(sealed);
  }
  return sizes;
}

/** How transfers must become a chain, whatever stores it. Needs a ledger that nothing else writes to. */
export function chainSpecs(ledger: Ledger, chain: ChainWriter & ChainReader, outbox: Outbox): void {
  it('seals every transfer once, in order, and links each block to the one before', async () => {
    const ana = await fundedAccount(ledger, 100n);
    const bruno = await fundedAccount(ledger, 0n);
    const ids = [];
    for (let i = 0; i < 4; i++) {
      ids.push((await pay(ledger.transactions, { from: ana, to: bruno, amount: 1n })).transfer.id);
    }
    expect(await verifyChain(chain)).toEqual({ blocks: 0, transfers: 0, waiting: 5 });

    expect(await sealAll(chain, 2)).toEqual([2, 2, 1]);

    const blocks = await chain.readBlocks(0, 10);
    expect(blocks.map(({ block }) => block.height)).toEqual([1, 2, 3]);
    expect(blocks.flatMap(({ transfers }) => transfers.map(({ id }) => id)).slice(1)).toEqual(ids);
    expect(blocks[1]?.block.previousHash).toBe(blocks[0]?.block.hash);
    expect(blocks[2]?.block.previousHash).toBe(blocks[1]?.block.hash);
    expect(await verifyChain(chain, { pageSize: 2 })).toEqual({ blocks: 3, transfers: 5, waiting: 0 });
  });

  it('announces the hash of each block', async () => {
    const announced = (await drain(outbox)).filter(({ type }) => type === 'BlockSealed');
    const [first] = await chain.readBlocks(0, 1);
    const { height, previousHash, hash, transferCount } = first?.block ?? {};
    expect(announced).toHaveLength(3);
    expect(announced[0]).toMatchObject({
      key: '1',
      payload: { version: 1, data: { height, previousHash, hash, transferCount } },
    });
  });

  it('does not wait for a transfer that was refused', async () => {
    const ana = await fundedAccount(ledger, 0n);
    const bruno = await fundedAccount(ledger, 0n);
    await expect(pay(ledger.transactions, { from: ana, to: bruno, amount: 1n })).rejects.toThrow();
    expect(await sealNextBlock(chain, 10)).toBe(0);
  });

  it('keeps transfers waiting when a block fails halfway', async () => {
    await fundedAccount(ledger, 1n);
    const failing = chain.extend(async (transaction) => {
      await transaction.takeUnsealed(10);
      throw new Error('The process died');
    });
    await expect(failing).rejects.toThrow('The process died');
    expect(await sealAll(chain)).toEqual([1]);
  });
}
