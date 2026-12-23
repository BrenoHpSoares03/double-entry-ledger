import { Logger } from '@nestjs/common';
import { buildApp } from './adapters/http/app.ts';
import { PostgresAccountRegistry } from './adapters/postgres/account-registry.ts';
import { PostgresLedgerReader } from './adapters/postgres/ledger-reader.ts';
import { LockingTransactions } from './adapters/postgres/locking-transactions.ts';
import { createPool } from './adapters/postgres/pool.ts';
import { SerializableTransactions } from './adapters/postgres/serializable-transactions.ts';
import { serverConfig } from './config.ts';

const config = serverConfig();
const pool = createPool(config.databaseUrl);
const Transactions = config.concurrency === 'serializable' ? SerializableTransactions : LockingTransactions;
const app = await buildApp(
  {
    accounts: new PostgresAccountRegistry(pool),
    reader: new PostgresLedgerReader(pool),
    transactions: new Transactions(pool),
    checkReady: () => pool.query('SELECT 1'),
  },
  { logger: true },
);

const logger = new Logger('Database');
pool.on('error', (error) => logger.error(error));

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    // Stops accepting requests and waits for the ones in progress.
    await app.close();
    await pool.end();
  });
}

await app.listen(config.port, '0.0.0.0');
