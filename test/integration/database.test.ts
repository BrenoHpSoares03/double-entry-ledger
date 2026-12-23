import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { migrate } from '../../src/adapters/postgres/migrate.ts';
import { createPool, type Pool, withTransaction } from '../../src/adapters/postgres/pool.ts';
import { appUrl, ownerUrl, relayUrl } from '../database.ts';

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
    const overdraw = owner.query('UPDATE accounts SET balance = -1 WHERE id = $1', [await openAccount()]);
    await expect(overdraw).rejects.toThrow('accounts_not_overdrawn');
  });
});

describe('permissions of the user the API runs with', () => {
  it.each([
    'UPDATE entries SET amount = 1',
    'DELETE FROM transfers',
    'DELETE FROM accounts',
    'UPDATE accounts SET allow_negative = true',
    "INSERT INTO accounts (name, currency, balance) VALUES ('Free money', 'BRL', 100)",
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
    const database = `migrate_${randomUUID().replaceAll('-', '')}`;
    await owner.query(`CREATE DATABASE ${database}`);
    const url = new URL(ownerUrl);
    url.pathname = database;
    const pool = createPool(url.href);
    try {
      const applied = await Promise.all(Array.from({ length: 5 }, () => migrate(pool)));
      expect(applied.filter((files) => files.length > 0)).toHaveLength(1);
    } finally {
      await pool.end();
      await owner.query(`DROP DATABASE ${database}`);
    }
  });
});
