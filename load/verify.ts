import { setTimeout as wait } from 'node:timers/promises';
import { Consumer, stringDeserializers } from '@platformatic/kafka';
import pg from 'pg';

const DATABASE_URL = process.env.MIGRATION_DATABASE_URL ?? 'postgres://ledger:ledger@localhost:5432/ledger';
const BROKERS = (process.env.KAFKA_BROKERS ?? 'localhost:9092').split(',');
const TOPIC = 'ledger.transfers';

/** Compares balances with entries, and transfers with events. Prints the numbers and says if they all agree. */
export async function verify(): Promise<boolean> {
  const db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  const one = async (sql: string) => Number(Object.values((await db.query(sql)).rows[0])[0]);

  const waiting = 'SELECT count(*) FROM outbox WHERE published_at IS NULL';
  const started = Date.now();
  const backlog = await one(waiting);
  while ((await one(waiting)) > 0) await wait(500);
  const drainSeconds = (Date.now() - started) / 1_000;

  const result = {
    transfers: await one('SELECT count(*) FROM transfers'),
    'sum of all balances': await one('SELECT sum(balance) FROM account_balances'),
    'balances that differ from their entries': await one(
      `SELECT count(*)
       FROM (SELECT account_id, sum(balance) AS total FROM account_balances GROUP BY account_id) b
       LEFT JOIN (SELECT account_id, sum(amount) AS total FROM entries GROUP BY account_id) e USING (account_id)
       WHERE b.total <> coalesce(e.total, 0)`,
    ),
    'events waiting when the load ended': backlog,
    'seconds to publish them': drainSeconds,
    ...(await compareWithKafka((await db.query('SELECT id FROM transfers')).rows.map(({ id }) => id))),
  };
  await db.end();
  console.table(result);
  return (
    result['sum of all balances'] === 0 &&
    result['balances that differ from their entries'] === 0 &&
    result['transfers without an event'] === 0
  );
}

async function compareWithKafka(transferIds: string[]) {
  const missing = new Set(transferIds);
  const seen = new Set<string>();
  let repeated = 0;
  const consumer = new Consumer({
    clientId: 'load-check',
    groupId: `load-check-${Date.now()}`,
    bootstrapBrokers: BROKERS,
    deserializers: stringDeserializers,
  });
  const stream = await consumer.consume({ topics: [TOPIC], mode: 'earliest' });
  // The topic never ends, so stop once nothing new arrives for a while.
  let idle = setTimeout(() => stream.close(), 15_000);
  for await (const { key, headers } of stream) {
    clearTimeout(idle);
    idle = setTimeout(() => stream.close(), 5_000);
    const id = headers.get('id') as string;
    if (seen.has(id)) repeated++;
    seen.add(id);
    missing.delete(key);
  }
  await consumer.close(true);
  return { 'transfers without an event': missing.size, 'events published twice': repeated };
}
