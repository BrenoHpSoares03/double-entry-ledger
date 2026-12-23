import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { PostgresOutbox } from '../../src/adapters/postgres/outbox.ts';
import { createPool } from '../../src/adapters/postgres/pool.ts';
import type { EventMessage } from '../../src/application/events.ts';
import { appUrl, relayUrl } from '../database.ts';
import { drain, outboxSpecs } from '../specs/outbox.ts';
import { fundedAccount, ledgerOn, pay } from '../support.ts';

const pool = createPool(appUrl);
const relayPool = createPool(relayUrl);
const ledger = ledgerOn(pool);
const outbox = new PostgresOutbox(relayPool);
afterAll(() => Promise.all([pool.end(), relayPool.end()]));

describe('outbox in PostgreSQL', () => {
  outboxSpecs(ledger, outbox);

  it('never hands the same event to two relays working at once', async () => {
    const ana = await fundedAccount(ledger, 1_000n);
    const bruno = await fundedAccount(ledger, 0n);
    const keys = await Promise.all(
      Array.from(
        { length: 60 },
        async () => (await pay(ledger.transactions, { from: ana, to: bruno, amount: 1n })).transfer.id,
      ),
    );

    const delivered: EventMessage[] = [];
    const relay = async () => {
      const slowly = async (batch: EventMessage[]) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        delivered.push(...batch);
      };
      while ((await outbox.deliver(7, slowly)) > 0);
    };
    await Promise.all([relay(), relay(), relay()]);

    const mine = delivered.map(({ key }) => key).filter((key) => keys.includes(key));
    expect(mine.toSorted()).toEqual(keys.toSorted());
  });

  it('does not skip an event that commits after a later one was published', async () => {
    const insert = "INSERT INTO outbox (event_id, type, key, payload) VALUES ($1, 'Test', $2, '{}')";
    const [slow, fast] = [randomUUID(), randomUUID()];
    const client = await pool.connect();
    await client.query('BEGIN');
    await client.query(insert, [randomUUID(), slow]);
    await pool.query(insert, [randomUUID(), fast]);

    const before = (await drain(outbox)).map(({ key }) => key);
    await client.query('COMMIT');
    client.release();
    const after = (await drain(outbox)).map(({ key }) => key);

    expect([before.includes(fast), before.includes(slow)]).toEqual([true, false]);
    expect(after).toContain(slow);
  });

  it('finds waiting events through the partial index', async () => {
    const client = await relayPool.connect();
    await client.query('SET enable_seqscan = off');
    const { rows } = await client.query(
      'EXPLAIN SELECT id FROM outbox WHERE published_at IS NULL ORDER BY id LIMIT 500 FOR UPDATE SKIP LOCKED',
    );
    client.release(true);
    expect(rows.map((row) => row['QUERY PLAN']).join('\n')).toContain('outbox_pending');
  });
});
