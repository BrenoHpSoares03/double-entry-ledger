import { Producer, stringSerializers } from '@platformatic/kafka';
import type { EventMessage } from '../../application/events.ts';
import type { EventPublisher } from '../../application/ports.ts';
import type { KafkaConnection } from './topics.ts';

/** Kafka refuses a batch above 1 MB. This leaves room for keys and headers. */
const MAX_BATCH_BYTES = 500_000;

type StringProducer = Producer<string, string, string, string>;

export class KafkaPublisher implements EventPublisher {
  readonly #connection: KafkaConnection;
  readonly #topics: Record<string, string>;
  readonly #deadlineMs: number;
  #producer: StringProducer | undefined;

  /** `topics` has the topic of each type of event. */
  constructor(connection: KafkaConnection, topics: Record<string, string>, { deadlineMs = 5_000 } = {}) {
    this.#connection = connection;
    this.#topics = topics;
    this.#deadlineMs = deadlineMs;
  }

  /** Resolves only when Kafka has confirmed every event. */
  async publish(events: EventMessage[]): Promise<void> {
    this.#producer ??= this.#connect();
    const producer = this.#producer;
    const messages = events.map(({ id, type, key, payload }) => ({
      topic: this.#topicOf(type),
      key,
      value: JSON.stringify(payload),
      headers: { id, type },
    }));

    // With no broker to reach, the client can wait forever, and the outbox holds a transaction open meanwhile.
    const deadline = Promise.withResolvers<never>();
    const timer = setTimeout(
      () => deadline.reject(new Error(`Kafka did not confirm within ${this.#deadlineMs} ms`)),
      this.#deadlineMs,
    );
    try {
      for (const batch of batchesOf(messages)) {
        await Promise.race([producer.send({ messages: batch }), deadline.promise]);
      }
    } catch (error) {
      // Its connections and sequence numbers are in doubt now, so the next attempt starts with a new one.
      this.#producer = undefined;
      producer.close(true).catch(() => {});
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  #topicOf(type: string): string {
    const topic = this.#topics[type];
    if (!topic) throw new Error(`No topic for events of type ${type}`);
    return topic;
  }

  async close(): Promise<void> {
    await this.#producer?.close();
  }

  #connect(): StringProducer {
    return new Producer({
      clientId: 'double-entry-ledger',
      bootstrapBrokers: this.#connection.brokers,
      ...(this.#connection.tls && { tls: {} }),
      serializers: stringSerializers,
      // Wait for every in-sync replica, and let the broker drop a batch that the client had to resend.
      acks: -1,
      idempotent: true,
    });
  }
}

/** Splits messages, in order, so that a backlog of large ones still fits in what Kafka accepts at once. */
function batchesOf<Message extends { value: string }>(messages: Message[]): Message[][] {
  const batches: Message[][] = [[]];
  let bytes = 0;
  for (const message of messages) {
    const size = Buffer.byteLength(message.value);
    if (bytes + size > MAX_BATCH_BYTES && bytes > 0) {
      batches.push([]);
      bytes = 0;
    }
    batches.at(-1)?.push(message);
    bytes += size;
  }
  return batches;
}
