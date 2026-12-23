import { ConsoleLogger } from '@nestjs/common';
import { PostgresChainWriter } from './adapters/postgres/chain-writer.ts';
import { createPool } from './adapters/postgres/pool.ts';
import { sealNextBlock } from './application/chain.ts';
import { keepWorking } from './application/loop.ts';
import { sealerConfig } from './config.ts';

const BLOCK_SIZE = 1_000;

const { databaseUrl, databaseCa } = sealerConfig();
const logger = new ConsoleLogger('Sealer', { json: true });
const pool = createPool(databaseUrl, { ca: databaseCa, max: 1 });
const chain = new PostgresChainWriter(pool);
const stop = new AbortController();

pool.on('error', (error) => logger.error(error));
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => stop.abort());

logger.log('Sealing transfers into blocks');
await keepWorking(async () => (await sealNextBlock(chain, BLOCK_SIZE)) === BLOCK_SIZE, stop.signal, {
  idleMs: 1_000,
  backoffMs: 250,
  maxBackoffMs: 5_000,
  onError: (error) => logger.warn(`Transfers are waiting: ${error}`),
});
await pool.end();
