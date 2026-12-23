import { Logger } from '@nestjs/common';
import { buildApp } from './adapters/http/app.ts';
import { ApiMetrics } from './adapters/metrics/api-metrics.ts';
import { serveMetrics } from './adapters/metrics/metrics-server.ts';
import { PostgresAccountRegistry } from './adapters/postgres/account-registry.ts';
import { PostgresLedgerReader } from './adapters/postgres/ledger-reader.ts';
import { LockingTransactions } from './adapters/postgres/locking-transactions.ts';
import { createPool } from './adapters/postgres/pool.ts';
import { SerializableTransactions } from './adapters/postgres/serializable-transactions.ts';
import { serverConfig } from './config.ts';

const config = serverConfig();
const pool = createPool(config.databaseUrl, { ca: config.databaseCa });
const metrics = new ApiMetrics(pool);
const transactions =
  config.concurrency === 'serializable'
    ? new SerializableTransactions(pool, { onRetry: metrics.transactionRetried })
    : new LockingTransactions(pool, { onLocked: metrics.accountsLocked });
const requests = new Logger('Request');
const app = await buildApp(
  {
    accounts: new PostgresAccountRegistry(pool),
    reader: new PostgresLedgerReader(pool),
    transactions,
    checkReady: () => pool.query('SELECT 1'),
  },
  {
    logger: true,
    onAnswered: (request) => {
      // Health checks repeat every few seconds and say nothing about clients.
      if (request.route.startsWith('/health')) return;
      metrics.requestAnswered(request);
      requests.log(request);
    },
  },
);

const metricsServer = serveMetrics(metrics.registry, config.metricsPort);
const logger = new Logger('Database');
pool.on('error', (error) => logger.error(error));

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    // Stops accepting requests and waits for the ones in progress.
    await app.close();
    metricsServer.close();
    await pool.end();
  });
}

await app.listen(config.port, '0.0.0.0');
