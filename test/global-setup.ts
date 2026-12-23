import { migrate } from '../src/adapters/postgres/migrate.ts';
import { createPool } from '../src/adapters/postgres/pool.ts';
import { ownerUrl } from './database.ts';

export default async function setup() {
  const pool = createPool(ownerUrl);
  await migrate(pool);
  await pool.query("ALTER ROLE ledger_app LOGIN PASSWORD 'ledger_app'");
  await pool.query("ALTER ROLE ledger_relay LOGIN PASSWORD 'ledger_relay'");
  await pool.query("ALTER ROLE ledger_sealer LOGIN PASSWORD 'ledger_sealer'");
  await pool.query("ALTER ROLE ledger_monitor LOGIN PASSWORD 'ledger_monitor'");
  await pool.end();
}
