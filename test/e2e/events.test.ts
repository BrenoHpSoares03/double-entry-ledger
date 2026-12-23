import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { Consumer, stringDeserializers } from '@platformatic/kafka';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { customerWith, move, openAccount, transfer } from './client.ts';

const compose = (...args: string[]) => promisify(execFile)('docker', ['compose', ...args]);

type Event = {
  id: string;
  type: string;
  version: number;
  data: { transferId: string; entries: { accountId: string; amount: string }[] };
};

/** Follows the topic as another system would: it remembers event ids and ignores repeats. */
class EventLog {
  readonly events = new Map<string, Event>();
  readonly #consumer = new Consumer({
    clientId: 'e2e',
    groupId: `e2e-${randomUUID()}`,
    bootstrapBrokers: [process.env.KAFKA_BROKERS ?? 'localhost:9092'],
    deserializers: stringDeserializers,
  });

  /** Reads until it has seen every one of these transfers. */
  async waitFor(transferIds: string[]): Promise<Event[]> {
    const missing = new Set(transferIds);
    const messages = await this.#consumer.consume({ topics: ['ledger.transfers'], mode: 'earliest' });
    for await (const { value } of messages) {
      const event: Event = JSON.parse(value);
      this.events.set(event.id, event);
      missing.delete(event.data.transferId);
      if (missing.size === 0) break;
    }
    return [...this.events.values()].filter(({ data }) => transferIds.includes(data.transferId));
  }

  close = () => this.#consumer.close(true);
}

describe('events from the running system', () => {
  let ana: string;
  let bruno: string;
  beforeAll(async () => {
    ana = await customerWith(10_000);
    bruno = await openAccount('Bruno');
  });

  const logs: EventLog[] = [];
  const openLog = () => {
    const log = new EventLog();
    logs.push(log);
    return log;
  };
  afterAll(() => Promise.all(logs.map((log) => log.close())));

  it('publishes a transfer to Kafka', async () => {
    const { body } = await transfer('Order 42', move(ana, bruno, 100));
    const [event] = await openLog().waitFor([body.id]);
    expect(event).toMatchObject({
      type: 'TransferPosted',
      version: 1,
      data: { transferId: body.id, currency: 'BRL', entries: move(ana, bruno, 100) },
    });
  });

  it('seals transfers into a chain that shows tampering', async () => {
    const verify = () => compose('exec', '-T', 'sealer', 'node', 'dist/verify.js');
    const sql = (statement: string) =>
      compose('exec', '-T', 'postgres', 'psql', '-U', 'ledger', '-qAtc', statement);
    const describeAs = (id: string, description: string) =>
      sql(`ALTER TABLE transfers DISABLE TRIGGER USER;
           UPDATE transfers SET description = '${description}' WHERE id = '${id}';
           ALTER TABLE transfers ENABLE TRIGGER USER`);

    const { body } = await transfer('Order 43', move(ana, bruno, 100));
    await expect
      .poll(
        async () => (await sql(`SELECT height FROM block_transfers WHERE transfer_id = '${body.id}'`)).stdout,
        {
          timeout: 10_000,
        },
      )
      .toMatch(/\d/);
    expect((await verify()).stdout).toMatch(/^\d+ blocks with \d+ transfers are intact/);

    await describeAs(body.id, 'Order 44');
    try {
      await expect(verify()).rejects.toMatchObject({
        code: 1,
        stderr: expect.stringMatching(/^Block \d+ does not match its transfers/),
      });
    } finally {
      await describeAs(body.id, 'Order 43');
    }
  });

  it('keeps moving money while Kafka is down, and loses no event', { timeout: 90_000 }, async () => {
    await compose('stop', 'kafka');
    let answers: Awaited<ReturnType<typeof transfer>>[];
    try {
      answers = await Promise.all(
        Array.from({ length: 200 }, () => transfer('While Kafka is down', move(ana, bruno, 1))),
      );
    } finally {
      await compose('up', '--detach', '--no-recreate', '--wait', 'kafka');
    }

    expect(answers.map(({ status }) => status)).toEqual(Array(200).fill(201));
    const ids = answers.map(({ body }) => body.id);
    const events = await openLog().waitFor(ids);
    expect(events.map(({ data }) => data.transferId).toSorted()).toEqual(ids.toSorted());
  });
});
