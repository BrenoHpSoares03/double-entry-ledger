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

describe('what the user of the API could try to get around the rules', () => {
  it('cannot hide the real entries behind a temporary table of the same name', async () => {
    await expect(app.query('CREATE TEMPORARY TABLE entries (transfer_id uuid)')).rejects.toThrow(
      'permission denied to create temporary tables',
    );
  });

  it('checks the real entries even when a temporary table has the same name', async () => {
    const [ana, bruno] = [await openAccount(), await openAccount()];
    const write = withTransaction(owner, async (client) => {
      await client.query('CREATE TEMPORARY TABLE entries (transfer_id uuid, account_id uuid, amount bigint)');
      const { rows } = await client.query(
        `INSERT INTO transfers (idempotency_key, request_hash, description)
         VALUES ($1, 'hash', 'Hidden') RETURNING id`,
        [randomUUID()],
      );
      const hidden = 'INSERT INTO pg_temp.entries VALUES ($1, $2, -1), ($1, $3, 1)';
      await client.query(hidden, [rows[0].id, ana, bruno]);
      await client.query('INSERT INTO public.entries (transfer_id, account_id, amount) VALUES ($1, $2, 5)', [
        rows[0].id,
        ana,
      ]);
    });
    await expect(write).rejects.toThrow('does not sum to zero');
  });

  it('cannot add entries to a transfer that was already recorded', async () => {
    const accounts = await Promise.all(Array.from({ length: 4 }, () => openAccount()));
    const [ana, bruno, carla, davi] = accounts as [string, string, string, string];
    await writeTransfer(owner, [
      [ana, -100],
      [bruno, 100],
    ]);
    const add = app.query(
      `INSERT INTO entries (transfer_id, account_id, amount)
       SELECT transfer_id, added.account, added.amount
       FROM entries, (VALUES ($2::uuid, -1), ($3::uuid, 1)) AS added (account, amount) WHERE account_id = $1`,
      [ana, carla, davi],
    );
    await expect(add).rejects.toThrow('was already recorded');
  });

  it('cannot put transfers in the queue of the sealer', async () => {
    const { rows } = await app.query(
      "SELECT has_function_privilege('queue_for_sealing()', 'EXECUTE') AS allowed",
    );
    expect(rows[0].allowed).toBe(false);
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

describe('passwords', () => {
  it('reach PostgreSQL already hashed, so they cannot end up in its log', async () => {
    const password = 'does-not-leave-this-process';
    const statements: string[] = [];
    const database = await temporaryDatabase();
    const pool = createPool(database.ownerUrl);
    const role = `test_${randomUUID().replaceAll('-', '')}`;
    pool.on('connect', (client) => {
      const query = client.query.bind(client) as (...args: unknown[]) => unknown;
      client.query = ((...args: unknown[]) => {
        statements.push(JSON.stringify(args[0]));
        return query(...args);
      }) as typeof client.query;
    });
    try {
      await pool.query(`CREATE ROLE ${role}`);
      await migrate(pool, { [role]: password });

      const url = new URL(database.ownerUrl);
      url.username = role;
      url.password = password;
      const login = createPool(url.href);
      expect((await login.query('SELECT current_user AS name')).rows).toEqual([{ name: role }]);
      await login.end();
      expect(statements.join()).toContain(`ALTER ROLE`);
      expect(statements.join()).not.toContain(password);
    } finally {
      await pool.query(`DROP ROLE ${role}`);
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
