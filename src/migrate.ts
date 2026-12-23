import { migrate, setPasswords } from './adapters/postgres/migrate.ts';
import { createPool } from './adapters/postgres/pool.ts';
import { migrationConfig } from './config.ts';

const { databaseUrl, databaseCa, passwords } = migrationConfig();
// A migration may take longer than a request is allowed to.
const pool = createPool(databaseUrl, { ca: databaseCa, lockTimeoutMs: 60_000, statementTimeoutMs: 0 });
try {
  const applied = await migrate(pool);
  await setPasswords(pool, passwords);
  console.log(applied.length > 0 ? `Applied ${applied.join(', ')}` : 'Nothing to apply');
} finally {
  await pool.end();
}
