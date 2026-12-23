import { migrate } from './adapters/postgres/migrate.ts';
import { createPool } from './adapters/postgres/pool.ts';
import { migrationConfig } from './config.ts';

// A migration may take longer than a request is allowed to.
const pool = createPool(migrationConfig().databaseUrl, { lockTimeoutMs: 60_000, statementTimeoutMs: 0 });
try {
  const applied = await migrate(pool);
  console.log(applied.length > 0 ? `Applied ${applied.join(', ')}` : 'Nothing to apply');
} finally {
  await pool.end();
}
