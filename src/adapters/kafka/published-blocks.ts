import { Consumer, stringDeserializers } from '@platformatic/kafka';
import type { PublishedBlocks } from '../../application/ports.ts';
import type { KafkaConnection } from './topics.ts';

/** Reads the block hashes that already left the database. */
export class KafkaPublishedBlocks implements PublishedBlocks {
  readonly #connection: KafkaConnection;
  readonly #topic: string;

  constructor(connection: KafkaConnection, topic: string) {
    this.#connection = connection;
    this.#topic = topic;
  }

  async hashesByHeight(): Promise<Map<number, string>> {
    const hashes = new Map<number, string>();
    const consumer = new Consumer({
      clientId: 'double-entry-ledger-verify',
      groupId: `verify-${crypto.randomUUID()}`,
      bootstrapBrokers: this.#connection.brokers,
      ...(this.#connection.tls && { tls: {} }),
      deserializers: stringDeserializers,
      connectTimeout: 5_000,
      retries: 1,
    });
    try {
      // The topic never ends, so read up to where it ends now. It has one partition, to keep blocks in order.
      const ends = await consumer.listOffsets({ topics: [this.#topic] });
      const end = ends.get(this.#topic)?.[0] ?? 0n;
      if (end === 0n) return hashes;

      const stream = await consumer.consume({ topics: [this.#topic], mode: 'earliest', autocommit: false });
      for await (const { value, offset } of stream) {
        const { height, hash } = JSON.parse(value).data;
        // The first hash published for a block is the one that counts. A later one may be a forgery.
        if (!hashes.has(height)) hashes.set(height, hash);
        if (offset >= end - 1n) break;
      }
      return hashes;
    } finally {
      await consumer.close(true);
    }
  }
}
