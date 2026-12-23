import { randomUUID } from 'node:crypto';
import { createPool } from '../src/adapters/postgres/pool.ts';

export const ownerUrl = process.env.TEST_DATABASE_URL ?? 'postgres://ledger:ledger@localhost:5432/ledger';

/** The same database, as the users the API and the relay run with. */
export const appUrl = as('ledger_app');
export const relayUrl = as('ledger_relay');

function as(role: string, database = ownerUrl): string {
  const url = new URL(database);
  url.username = role;
  url.password = role;
  return url.href;
}

/** An empty database of its own, for a test that would disturb the others. */
export async function temporaryDatabase() {
  const name = `test_${randomUUID().replaceAll('-', '')}`;
  const server = createPool(ownerUrl, { max: 1 });
  await server.query(`CREATE DATABASE ${name}`);
  const url = new URL(ownerUrl);
  url.pathname = name;
  return {
    ownerUrl: url.href,
    as: (role: string) => as(role, url.href),
    drop: async () => {
      await server.query(`DROP DATABASE ${name}`);
      await server.end();
    },
  };
}
