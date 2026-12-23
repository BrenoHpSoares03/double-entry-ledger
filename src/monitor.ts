import { ConsoleLogger } from '@nestjs/common';
import { LedgerMetrics } from './adapters/metrics/ledger-metrics.ts';
import { serveMetrics } from './adapters/metrics/metrics-server.ts';
import { PostgresMonitor } from './adapters/postgres/monitor.ts';
import { createPool } from './adapters/postgres/pool.ts';
import { keepWorking } from './application/loop.ts';
import { monitorConfig } from './config.ts';

const config = monitorConfig();
const logger = new ConsoleLogger('Monitor', { json: true });
const pool = createPool(config.databaseUrl, { ca: config.databaseCa, max: 2, statementTimeoutMs: 60_000 });
const monitor = new PostgresMonitor(pool);
const metrics = new LedgerMetrics();
const server = serveMetrics(metrics.registry, config.metricsPort);
const stop = new AbortController();

pool.on('error', (error) => logger.error(error));
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => stop.abort());

const every = (seconds: number, check: () => Promise<void>) =>
  keepWorking(
    async () => {
      await check();
      return false;
    },
    stop.signal,
    {
      idleMs: seconds * 1_000,
      backoffMs: 1_000,
      maxBackoffMs: 10_000,
      onError: (error) => logger.warn(`Could not check the ledger: ${error}`),
    },
  );

logger.log('Checking the ledger');
await Promise.all([
  every(5, async () => metrics.queuesChecked(await monitor.checkQueues())),
  every(60, async () => metrics.booksChecked(await monitor.checkBooks())),
]);
server.close();
await pool.end();
