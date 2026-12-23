import { ConsoleLogger } from '@nestjs/common';
import { KafkaPublisher } from './adapters/kafka/kafka-publisher.ts';
import { TOPICS } from './adapters/kafka/topics.ts';
import { PostgresOutbox } from './adapters/postgres/outbox.ts';
import { createPool } from './adapters/postgres/pool.ts';
import { keepWorking } from './application/loop.ts';
import { relayConfig } from './config.ts';

const BATCH_SIZE = 500;

const config = relayConfig();
const logger = new ConsoleLogger('Relay', { json: true });
const pool = createPool(config.databaseUrl, { ca: config.databaseCa, max: 2 });
const outbox = new PostgresOutbox(pool);
const publisher = new KafkaPublisher(config.kafka, TOPICS);
const stop = new AbortController();

pool.on('error', (error) => logger.error(error));
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => stop.abort());

logger.log(`Publishing to ${Object.values(TOPICS).join(' and ')}`);
const publishBatch = () =>
  outbox.deliver(BATCH_SIZE, async (events) => {
    await publisher.publish(events);
    for (const { id: eventId, type, key, payload } of events) {
      logger.log({ eventId, type, key, requestId: (payload as { requestId?: string }).requestId });
    }
  });
await keepWorking(async () => (await publishBatch()) === BATCH_SIZE, stop.signal, {
  idleMs: 200,
  backoffMs: 250,
  maxBackoffMs: 5_000,
  onError: (error) => logger.warn(`Events are waiting: ${error}`),
});
await publisher.close();
await pool.end();
