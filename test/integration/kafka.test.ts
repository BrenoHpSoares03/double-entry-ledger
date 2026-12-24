import { randomUUID } from 'node:crypto';
import { Admin, Consumer, stringDeserializers } from '@platformatic/kafka';
import { expect, it } from 'vitest';
import { KafkaPublisher } from '../../src/adapters/kafka/kafka-publisher.ts';
import { KafkaPublishedBlocks } from '../../src/adapters/kafka/published-blocks.ts';

const brokers = (process.env.TEST_KAFKA_BROKERS ?? 'localhost:9092').split(',');
const kafka = { brokers, tls: false };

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

  const publisher = new KafkaPublisher(kafka, { TransferPosted: topic });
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

it('delivers a backlog of large transfers, which together are more than Kafka takes at once', async () => {
  const topic = `test-${randomUUID()}`;
  const admin = new Admin({ clientId: 'test', bootstrapBrokers: brokers });
  await admin.createTopics({ topics: [topic], partitions: 1, replicas: 1 });
  const publisher = new KafkaPublisher(kafka, { TransferPosted: topic });

  await publisher.publish(
    Array.from({ length: 500 }, (_, i) => ({
      id: randomUUID(),
      type: 'TransferPosted',
      key: `${i}`,
      payload: { entries: 'x'.repeat(10_000) },
    })),
  );
  await publisher.close();

  const consumer = new Consumer({ clientId: 'test', groupId: topic, bootstrapBrokers: brokers });
  expect((await consumer.listOffsets({ topics: [topic] })).get(topic)).toEqual([500n]);
  await consumer.close(true);
  await admin.deleteTopics({ topics: [topic] });
  await admin.close();
});

it('rejects when Kafka cannot be reached, so the events stay in the outbox', async () => {
  const publisher = new KafkaPublisher(
    { brokers: ['127.0.0.1:1'], tls: false },
    { TransferPosted: 'nowhere' },
    { deadlineMs: 300 },
  );
  const event = { id: randomUUID(), type: 'TransferPosted', key: 'x', payload: {} };
  await expect(publisher.publish([event])).rejects.toThrow();
  await publisher.close();
});

it('refuses an event that has no topic', async () => {
  const publisher = new KafkaPublisher(kafka, {});
  const event = { id: randomUUID(), type: 'Unknown', key: 'x', payload: {} };
  await expect(publisher.publish([event])).rejects.toThrow('No topic for events of type Unknown');
  await publisher.close();
});

it('reads published block hashes, and trusts the first one of each block', async () => {
  const topic = `test-${randomUUID()}`;
  const admin = new Admin({ clientId: 'test', bootstrapBrokers: brokers });
  await admin.createTopics({ topics: [topic], partitions: 1, replicas: 1 });
  const published = new KafkaPublishedBlocks(kafka, topic);
  expect(await published.hashesByHeight()).toEqual(new Map());

  const publisher = new KafkaPublisher(kafka, { BlockSealed: topic });
  const sealed = (height: number, hash: string) => ({
    id: randomUUID(),
    type: 'BlockSealed',
    key: `${height}`,
    payload: { data: { height, hash } },
  });
  await publisher.publish([sealed(1, 'a'), sealed(2, 'b'), sealed(1, 'forged')]);
  await publisher.close();

  expect(await published.hashesByHeight()).toEqual(
    new Map([
      [1, 'a'],
      [2, 'b'],
    ]),
  );
  await admin.deleteTopics({ topics: [topic] });
  await admin.close();
});

it('does not fall back to an open connection when it was told to encrypt', async () => {
  const publisher = new KafkaPublisher(
    { brokers, tls: true },
    { TransferPosted: 'any' },
    { deadlineMs: 500 },
  );
  const event = { id: randomUUID(), type: 'TransferPosted', key: 'x', payload: {} };
  await expect(publisher.publish([event])).rejects.toThrow();
  await expect(new KafkaPublishedBlocks({ brokers, tls: true }, 'any').hashesByHeight()).rejects.toThrow();
});
