import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { type AddressInfo, connect, createServer, type Socket } from 'node:net';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/adapters/http/app.ts';
import { createPool } from '../../src/adapters/postgres/pool.ts';
import { getAccount } from '../../src/application/queries.ts';
import { createTransfer } from '../../src/application/transfers.ts';
import { appUrl, ownerUrl } from '../database.ts';
import { fundedAccount, ledgerOn, pay } from '../support.ts';

const owner = createPool(ownerUrl);
const applicationName = `outages-${randomUUID()}`;
const pool = createPool(`${appUrl}?application_name=${applicationName}`, {
  max: 2,
  acquireTimeoutMs: 200,
  lockTimeoutMs: 200,
});
const ledger = ledgerOn(pool);
const { reader, transactions } = ledger;
const app = await buildApp({ ...ledger, checkReady: () => pool.query('SELECT 1') });
await app.init();
afterAll(async () => {
  await app.close();
  await Promise.all([owner.end(), pool.end()]);
});

const payOverHttp = (from: string, to: string, key: string) =>
  app.inject({
    method: 'POST',
    url: '/transfers',
    headers: { 'idempotency-key': key },
    payload: {
      description: 'Payment',
      entries: [
        { accountId: from, amount: '-1' },
        { accountId: to, amount: '1' },
      ],
    },
  });

describe('when PostgreSQL misbehaves', () => {
  it('leaves nothing behind when the connection drops halfway, and the same key works again', async () => {
    const ana = await fundedAccount(ledger, 100n);
    const bruno = await fundedAccount(ledger, 0n);
    const key = randomUUID();
    const command = {
      idempotencyKey: key,
      description: 'Payment',
      entries: [
        { accountId: ana, amount: -40n },
        { accountId: bruno, amount: 40n },
      ],
    };

    const cutHalfway = createTransfer(
      {
        run: (work) =>
          transactions.run((transaction) =>
            work({
              claimKey: (...args) => transaction.claimKey(...args),
              claimReversal: (...args) => transaction.claimReversal(...args),
              accountsForUpdate: (ids) => transaction.accountsForUpdate(ids),
              findTransfer: (id) => transaction.findTransfer(id),
              enqueue: (event) => transaction.enqueue(event),
              record: async (...args) => {
                await transaction.record(...args);
                // Everything is written, but not committed yet.
                await owner.query(
                  `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
                   WHERE application_name = $1 AND state = 'idle in transaction'`,
                  [applicationName],
                );
              },
            }),
          ),
      },
      command,
    );

    await expect(cutHalfway).rejects.toMatchObject({ name: 'LedgerUnavailable' });
    expect((await getAccount(reader, ana)).balance.amount).toBe(100n);

    expect((await createTransfer(transactions, command)).replayed).toBe(false);
    expect((await getAccount(reader, bruno)).balance.amount).toBe(40n);
  });

  it('answers 503 instead of waiting forever for a locked account', async () => {
    const ana = await fundedAccount(ledger, 1n);
    const bruno = await fundedAccount(ledger, 0n);
    const key = randomUUID();
    const holder = await owner.connect();
    await holder.query('BEGIN');
    await holder.query('SELECT 1 FROM accounts WHERE id = $1 FOR UPDATE', [ana]);

    const blocked = await payOverHttp(ana, bruno, key);
    await holder.query('ROLLBACK');
    holder.release();
    const retried = await payOverHttp(ana, bruno, key);

    expect(blocked.statusCode).toBe(503);
    expect(blocked.headers['retry-after']).toBe('1');
    expect(retried.statusCode).toBe(201);
  });

  it('answers 503 when every connection is busy', async () => {
    const busy = await Promise.all([pool.connect(), pool.connect()]);
    const [read, ready, live] = await Promise.all([
      app.inject(`/accounts/${randomUUID()}`),
      app.inject('/health/ready'),
      app.inject('/health/live'),
    ]);
    for (const client of busy) client.release();

    expect([read.statusCode, ready.statusCode, live.statusCode]).toEqual([503, 503, 200]);
  });

  it.each(['127.0.0.1:1', 'no-such-host.invalid'])('answers 503 when %s cannot be reached', async (host) => {
    const unreachable = createPool(`postgres://nobody:nothing@${host}/none`);
    await expect(
      pay(ledgerOn(unreachable).transactions, { from: randomUUID(), to: randomUUID(), amount: 1n }),
    ).rejects.toMatchObject({ name: 'LedgerUnavailable' });
    await unreachable.end();
  });

  it('gives up on a database that stops answering without closing the connection', async () => {
    const ana = await fundedAccount(ledger, 2n);
    const bruno = await fundedAccount(ledger, 0n);
    const network = await networkTo(appUrl);
    const cutOff = createPool(network.url, { max: 1, statementTimeoutMs: 100 });
    const { transactions } = ledgerOn(cutOff);
    try {
      await pay(transactions, { from: ana, to: bruno, amount: 1n });
      network.freeze();
      await expect(pay(transactions, { from: ana, to: bruno, amount: 1n })).rejects.toMatchObject({
        name: 'LedgerUnavailable',
      });
      expect(cutOff.totalCount).toBe(0);
    } finally {
      network.close();
      await cutOff.end();
    }
  });
});

/** A path to the database that can go silent, as when a machine loses its network. */
async function networkTo(database: string) {
  const { hostname, port } = new URL(database);
  const sockets: Socket[] = [];
  const proxy = createServer((client) => {
    const server = connect(Number(port), hostname);
    client.pipe(server).pipe(client);
    for (const socket of [client, server]) sockets.push(socket.on('error', () => {}));
  }).listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const url = new URL(database);
  url.host = `127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  return {
    url: url.href,
    freeze: () => {
      for (const socket of sockets) socket.unpipe().pause();
    },
    close: () => {
      for (const socket of sockets) socket.destroy();
      proxy.close();
    },
  };
}
