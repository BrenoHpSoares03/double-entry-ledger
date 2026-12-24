import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresChainReader } from '../../src/adapters/postgres/chain-reader.ts';
import { PostgresChainWriter } from '../../src/adapters/postgres/chain-writer.ts';
import { migrate } from '../../src/adapters/postgres/migrate.ts';
import { PostgresOutbox } from '../../src/adapters/postgres/outbox.ts';
import { createPool } from '../../src/adapters/postgres/pool.ts';
import { sealNextBlock, verifyChain } from '../../src/application/chain.ts';
import { temporaryDatabase } from '../database.ts';
import { chainSpecs, sealAll } from '../specs/chain.ts';
import { fundedAccount, ledgerOn, pay } from '../support.ts';

// Other tests write transfers all the time, and this one tampers with them.
const database = await temporaryDatabase();
const owner = createPool(database.ownerUrl);
const app = createPool(database.as('ledger_app'));
const sealer = createPool(database.as('ledger_sealer'), { max: 5 });
const relay = createPool(database.as('ledger_relay'));

const ledger = ledgerOn(app);
const writer = new PostgresChainWriter(sealer);
const reader = new PostgresChainReader(sealer);
const chain = {
  extend: writer.extend.bind(writer),
  readBlocks: reader.readBlocks.bind(reader),
  countUnsealed: reader.countUnsealed.bind(reader),
};

beforeAll(() => migrate(owner));
afterAll(async () => {
  await Promise.all([owner.end(), app.end(), sealer.end(), relay.end()]);
  await database.drop();
});

describe('chain in PostgreSQL', () => {
  chainSpecs(ledger, chain, new PostgresOutbox(relay));

  it('builds a single chain when several sealers run while transfers arrive', async () => {
    const ana = await fundedAccount(ledger, 1_000n);
    const bruno = await fundedAccount(ledger, 0n);
    const before = await verifyChain(chain);

    const payments = Promise.all(
      Array.from({ length: 60 }, () => pay(ledger.transactions, { from: ana, to: bruno, amount: 1n })),
    );
    await Promise.all(Array.from({ length: 20 }, () => sealNextBlock(chain, 7)));
    await payments;
    await sealAll(chain);

    const after = await verifyChain(chain);
    expect(after).toEqual({ blocks: after.blocks, transfers: before.transfers + 61, waiting: 0 });
  });

  it.each([
    'UPDATE blocks SET hash = previous_hash',
    'DELETE FROM block_transfers',
    'TRUNCATE blocks CASCADE',
  ])('refuses to change a sealed block: %s', async (statement) => {
    await expect(owner.query(statement)).rejects.toThrow('is append-only');
  });

  it.each([
    'UPDATE blocks SET hash = previous_hash',
    'DELETE FROM block_transfers',
    'UPDATE entries SET amount = 1',
    "INSERT INTO transfers (idempotency_key, request_hash, description) VALUES ('x', 'x', 'x')",
  ])('does not let the sealer run: %s', async (statement) => {
    await expect(sealer.query(statement)).rejects.toThrow('permission denied');
  });

  it('finds what an administrator changed after turning the triggers off', async () => {
    const [first, second] = await chain.readBlocks(0, 2);
    const id = second?.transfers[0]?.id;
    await owner.query('ALTER TABLE entries DISABLE TRIGGER USER');
    await owner.query('UPDATE entries SET amount = amount * 2 WHERE transfer_id = $1', [id]);

    expect(await verifyChain(chain)).toEqual({
      blocks: 1,
      transfers: first?.transfers.length,
      waiting: 0,
      problem: 'Block 2 does not match its transfers',
    });
  });

  it('finds a chain that was sealed again to hide the change, from the published hashes', async () => {
    const original = await chain.readBlocks(0, 1_000);
    const hashes = new Map(original.map(({ block }) => [block.height, block.hash]));
    await owner.query('ALTER TABLE blocks DISABLE TRIGGER USER');
    await owner.query('ALTER TABLE block_transfers DISABLE TRIGGER USER');
    await owner.query('TRUNCATE blocks, block_transfers');
    await owner.query(
      'INSERT INTO unsealed_transfers (transfer_id) SELECT id FROM transfers ORDER BY created_at',
    );
    await sealAll(chain);

    expect(await verifyChain(chain)).not.toHaveProperty('problem');
    expect(await verifyChain(chain, { published: { hashesByHeight: async () => hashes } })).toMatchObject({
      problem: 'Block 1 is not the block that was published',
    });
  });

  it('finds a transfer that was hidden from the sealer', async () => {
    await fundedAccount(ledger, 1n);
    await owner.query('DELETE FROM unsealed_transfers');
    expect(await verifyChain(chain)).toMatchObject({
      waiting: 0,
      problem: 'Transfers neither in a block nor waiting for one: 1',
    });
  });
});
