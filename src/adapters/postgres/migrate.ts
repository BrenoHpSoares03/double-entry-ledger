import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';
import { type Pool, withTransaction } from './pool.ts';

const MIGRATIONS = new URL('../../../migrations/', import.meta.url);
const LOCK_ID = 4_172_026;

/**
 * Applies the migrations that are missing, and answers which ones. They create the users of the other processes without
 * a password. `passwords` lets each one log in with its own.
 */
export async function migrate(pool: Pool, passwords: Record<string, string> = {}): Promise<string[]> {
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
    for (const [user, password] of Object.entries(passwords)) {
      // ALTER ROLE takes no parameters, so both values are escaped instead.
      const [role, secret] = [pg.escapeIdentifier(user), pg.escapeLiteral(scramVerifier(password))];
      await client.query(`ALTER ROLE ${role} LOGIN PASSWORD ${secret}`);
    }
    return pending;
  });
}

/** What PostgreSQL stores instead of a password (RFC 5803). Sending this keeps the password itself out of its log. */
function scramVerifier(password: string): string {
  const [salt, iterations] = [randomBytes(16), 4096];
  const salted = pbkdf2Sync(password.normalize('NFKC'), salt, iterations, 32, 'sha256');
  const keyOf = (name: string) => createHmac('sha256', salted).update(name).digest();
  const storedKey = createHash('sha256').update(keyOf('Client Key')).digest('base64');
  return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey}:${keyOf('Server Key').toString('base64')}`;
}
