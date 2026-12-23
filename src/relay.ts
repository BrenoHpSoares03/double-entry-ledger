import { ConsoleLogger } from '@nestjs/common';
import { KafkaPublisher } from './adapters/kafka/kafka-publisher.ts';
import { PostgresOutbox } from './adapters/postgres/outbox.ts';
import { createPool } from './adapters/postgres/pool.ts';
import { runRelay } from './application/relay.ts';
import { relayConfig } from './config.ts';

const config = relayConfig();
const logger = new ConsoleLogger('Relay', { json: true });
const pool = createPool(config.databaseUrl, { max: 2 });
const publisher = new KafkaPublisher(config.brokers, config.topic);
const stop = new AbortController();

pool.on('error', (error) => logger.error(error));
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => stop.abort());

logger.log(`Publishing to ${config.topic}`);
await runRelay(new PostgresOutbox(pool), publisher, stop.signal, {
  batchSize: 500,
  idleMs: 200,
  backoffMs: 250,
  maxBackoffMs: 5_000,
  onError: (error) => logger.warn(`Events are waiting: ${error}`),
});
await publisher.close();
await pool.end();
