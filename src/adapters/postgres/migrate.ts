import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';
import { type Pool, withTransaction } from './pool.ts';

const MIGRATIONS = new URL('../../../migrations/', import.meta.url);
const LOCK_ID = 4_172_026;

export async function migrate(pool: Pool): Promise<string[]> {
  const files = (await readdir(MIGRATIONS)).filter((file) => file.endsWith('.sql')).sort();

  return withTransaction(pool, async (client) => {
    // Two instances starting together must not run the same migration twice.
    await client.query('SELECT pg_advisory_xact_lock($1)', [LOCK_ID]);
    await client.query('CREATE TABLE IF NOT EXISTS migrations (name text PRIMARY KEY)');
    const { rows } = await client.query<{ name: string }>('SELECT name FROM migrations');
    const applied = new Set(rows.map((row) => row.name));
    const pending = files.filter((file) => !applied.has(file));

    for (const file of pending) {
      await client.query(await readFile(new URL(file, MIGRATIONS), 'utf8'));
      await client.query('INSERT INTO migrations (name) VALUES ($1)', [file]);
    }
    return pending;
  });
}

/** The migrations create the users without a password. This lets each one log in with its own. */
export async function setPasswords(pool: Pool, passwords: Record<string, string>): Promise<void> {
  for (const [user, password] of Object.entries(passwords)) {
    // ALTER ROLE takes no parameters, so both values are escaped instead.
    await pool.query(`ALTER ROLE ${pg.escapeIdentifier(user)} LOGIN PASSWORD ${pg.escapeLiteral(password)}`);
  }
}
