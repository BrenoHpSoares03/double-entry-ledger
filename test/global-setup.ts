import { migrate } from '../src/adapters/postgres/migrate.ts';
import { createPool } from '../src/adapters/postgres/pool.ts';
import { ownerUrl } from './database.ts';

export default async function setup() {
  const pool = createPool(ownerUrl);
  const users = ['ledger_app', 'ledger_relay', 'ledger_sealer', 'ledger_monitor'];
  await migrate(pool, Object.fromEntries(users.map((user) => [user, user])));
  await pool.end();
}
