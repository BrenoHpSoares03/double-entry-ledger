import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { migrate } from '../../src/adapters/postgres/migrate.ts';
import { createPool, type Pool, withTransaction } from '../../src/adapters/postgres/pool.ts';
import { appUrl, ownerUrl, relayUrl, temporaryDatabase } from '../database.ts';

// These write straight to the tables, as a bug or a manual fix would, and expect PostgreSQL to refuse.
const owner = createPool(ownerUrl);
const app = createPool(appUrl);
const relay = createPool(relayUrl);
afterAll(() => Promise.all([owner.end(), app.end(), relay.end()]));

async function openAccount(currency = 'BRL'): Promise<string> {
  const { rows } = await owner.query('INSERT INTO accounts (name, currency) VALUES ($1, $2) RETURNING id', [
    'Customer',
    currency,
  ]);
  return rows[0].id;
}

function writeTransfer(pool: Pool, entries: [accountId: string, amount: number][]): Promise<void> {
  return withTransaction(pool, async (client) => {
    const { rows } = await client.query(
      `INSERT INTO transfers (idempotency_key, request_hash, description)
       VALUES ($1, 'hash', 'Written by hand') RETURNING id`,
      [randomUUID()],
    );
    for (const [accountId, amount] of entries) {
      await client.query('INSERT INTO entries (transfer_id, account_id, amount) VALUES ($1, $2, $3)', [
        rows[0].id,
        accountId,
        amount,
      ]);
    }
  });
}

describe('rules that hold even for the owner of the tables', () => {
  it('accepts entries that sum to zero', async () => {
    await expect(
      writeTransfer(owner, [
        [await openAccount(), -100],
        [await openAccount(), 100],
      ]),
    ).resolves.toBeUndefined();
  });

  it('refuses to commit entries that do not sum to zero', async () => {
    const write = writeTransfer(owner, [
      [await openAccount(), -100],
      [await openAccount(), 99],
    ]);
    await expect(write).rejects.toThrow('does not sum to zero');
  });

  it('refuses entries that only sum to zero across two currencies', async () => {
    const write = writeTransfer(owner, [
      [await openAccount('BRL'), -100],
      [await openAccount('USD'), 100],
    ]);
    await expect(write).rejects.toThrow('does not sum to zero');
  });

  it('refuses to commit a transfer without entries', async () => {
    await expect(writeTransfer(owner, [])).rejects.toThrow('has no entries');
  });

  it.each([
    'UPDATE entries SET amount = amount + 1',
    'DELETE FROM entries',
    'TRUNCATE entries',
    "UPDATE transfers SET description = 'Edited'",
    'DELETE FROM transfers',
  ])('refuses to rewrite history: %s', async (statement) => {
    await expect(owner.query(statement)).rejects.toThrow('is append-only');
  });

  it('refuses to overdraw an account that cannot go negative', async () => {
    const overdraw = owner.query(
      'INSERT INTO account_balances (account_id, part, allow_negative, balance) VALUES ($1, 0, false, -1)',
      [await openAccount()],
    );
    await expect(overdraw).rejects.toThrow('balances_not_overdrawn');
  });

  it('refuses to split an account that cannot go negative', async () => {
    const split = owner.query('UPDATE accounts SET parts = 2 WHERE id = $1', [await openAccount()]);
    await expect(split).rejects.toThrow('accounts_split_only_if_negative');
  });

  it('refuses a balance that claims a different rule from its account', async () => {
    const cheat = owner.query(
      'INSERT INTO account_balances (account_id, part, allow_negative, balance) VALUES ($1, 0, true, -1)',
      [await openAccount()],
    );
    await expect(cheat).rejects.toThrow('foreign key');
  });
});

describe('indexes', () => {
  it('leaves a statement no way to read the entries of other accounts in order', async () => {
    const { rows } = await owner.query<{ indexdef: string }>(
      "SELECT indexdef FROM pg_indexes WHERE tablename = 'entries' AND indexdef LIKE '%(%id)' ORDER BY 1",
    );
    const columns = rows.map(({ indexdef }) => indexdef.replace(/.*\((.*)\)/, '$1'));
    expect(columns.toSorted()).toEqual(['account_id, id', 'transfer_id, account_id']);
  });
});

describe('permissions of the user the API runs with', () => {
  it.each([
    'UPDATE entries SET amount = 1',
    'DELETE FROM transfers',
    'DELETE FROM accounts',
    'UPDATE accounts SET allow_negative = true',
    'INSERT INTO account_balances (account_id, part, allow_negative, balance) SELECT id, 99, true, 100 FROM accounts',
    'ALTER TABLE entries DISABLE TRIGGER ALL',
  ])('cannot run: %s', async (statement) => {
    await expect(app.query(statement)).rejects.toThrow(/permission denied|must be owner/);
  });
});

describe('permissions of the user the relay runs with', () => {
  it.each([
    'SELECT 1 FROM accounts',
    "UPDATE outbox SET payload = '{}'",
    'DELETE FROM outbox',
    "INSERT INTO outbox (event_id, type, key, payload) VALUES (gen_random_uuid(), 'Fake', 'x', '{}')",
  ])('cannot run: %s', async (statement) => {
    await expect(relay.query(statement)).rejects.toThrow('permission denied');
  });
});

describe('migrations', () => {
  it('applies each one once when several instances start together', async () => {
    const database = await temporaryDatabase();
    const pool = createPool(database.ownerUrl);
    try {
      const applied = await Promise.all(Array.from({ length: 5 }, () => migrate(pool)));
      expect(applied.filter((files) => files.length > 0)).toHaveLength(1);
    } finally {
      await pool.end();
      await database.drop();
    }
  });
});

describe('connections', () => {
  it('refuses a server that does not encrypt, once it is given an authority', async () => {
    const pool = createPool(appUrl, { ca: 'any certificate' });
    await expect(pool.query('SELECT 1')).rejects.toThrow('does not support SSL');
    await pool.end();
  });
});
