import { randomUUID } from 'node:crypto';
import { Admin, Consumer, stringDeserializers } from '@platformatic/kafka';
import { expect, it } from 'vitest';
import { KafkaPublisher } from '../../src/adapters/kafka/kafka-publisher.ts';

const brokers = (process.env.TEST_KAFKA_BROKERS ?? 'localhost:9092').split(',');

it('delivers events to Kafka with their key, id and content', async () => {
  const topic = `test-${randomUUID()}`;
  const admin = new Admin({ clientId: 'test', bootstrapBrokers: brokers });
  await admin.createTopics({ topics: [topic], partitions: 3, replicas: 1 });
  const events = Array.from({ length: 20 }, (_, i) => ({
    id: randomUUID(),
    type: 'TransferPosted',
    key: `transfer-${i}`,
    payload: { version: 1, amount: `${i}` },
  }));

  const publisher = new KafkaPublisher(brokers, topic);
  await publisher.publish(events);
  await publisher.close();

  const consumer = new Consumer({
    clientId: 'test',
    groupId: topic,
    bootstrapBrokers: brokers,
    deserializers: stringDeserializers,
  });
  const received = [];
  for await (const { key, value, headers } of await consumer.consume({ topics: [topic], mode: 'earliest' })) {
    received.push({ id: headers.get('id'), type: headers.get('type'), key, payload: JSON.parse(value) });
    if (received.length === events.length) break;
  }
  await consumer.close(true);
  await admin.deleteTopics({ topics: [topic] });
  await admin.close();

  const byId = (a: { id?: string | undefined }, b: { id?: string | undefined }) =>
    `${a.id}`.localeCompare(`${b.id}`);
  expect(received.toSorted(byId)).toEqual(events.toSorted(byId));
});

it('rejects when Kafka cannot be reached, so the events stay in the outbox', async () => {
  const publisher = new KafkaPublisher(['127.0.0.1:1'], 'nowhere', { deadlineMs: 300 });
  const event = { id: randomUUID(), type: 'TransferPosted', key: 'x', payload: {} };
  await expect(publisher.publish([event])).rejects.toThrow();
  await publisher.close();
});
