import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildApp, type RequestSummary } from '../../src/adapters/http/app.ts';
import type { LedgerPorts } from '../../src/adapters/http/http.module.ts';
import { LedgerUnavailable } from '../../src/application/ports.ts';
import { httpSpecs } from '../specs/http.ts';
import { drain } from '../specs/outbox.ts';
import { fundedAccount } from '../support.ts';
import { InMemoryLedger } from './in-memory-ledger.ts';

const ledger = new InMemoryLedger();
const ports = { accounts: ledger, reader: ledger, transactions: ledger, checkReady: async () => {} };

async function started(ports: LedgerPorts) {
  const app = await buildApp(ports);
  return app.init();
}

describe('HTTP API', () => httpSpecs(ports));

describe('HTTP API when something fails', () => {
  const failingWith = async (error: Error) => {
    const fail = () => Promise.reject(error);
    return started({
      ...ports,
      reader: { findAccount: fail, findTransfer: fail, readStatement: fail },
      checkReady: fail,
    });
  };

  it('answers 503 and says the request can be repeated when the ledger is unavailable', async () => {
    const app = await failingWith(new LedgerUnavailable(new Error('ECONNREFUSED')));
    const response = await app.inject(`/accounts/${randomUUID()}`);
    expect(response.statusCode).toBe(503);
    expect(response.headers['retry-after']).toBe('1');
    expect(response.json()).toMatchObject({ error: 'unavailable' });
  });

  it('answers 500 without revealing what went wrong inside', async () => {
    const app = await failingWith(new Error('password for ledger_app is wrong'));
    const response = await app.inject(`/accounts/${randomUUID()}`);
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({ error: 'internal_error', message: 'Something went wrong' });
  });

  it('stays alive but not ready while the database is down', async () => {
    const app = await failingWith(new Error('down'));
    const [live, ready] = await Promise.all([app.inject('/health/live'), app.inject('/health/ready')]);
    expect([live.statusCode, ready.statusCode]).toEqual([200, 503]);
  });

  it('answers 400 to a body that is not JSON', async () => {
    const response = await (await started(ports)).inject({
      method: 'POST',
      url: '/accounts',
      headers: { 'content-type': 'application/json' },
      payload: '{"name":',
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: 'invalid_request' });
  });

  it('answers 404 to a path it does not know', async () => {
    const response = await (await started(ports)).inject('/nothing-here');
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: 'invalid_request' });
  });

  it('reports ready when the ledger can serve requests', async () => {
    expect((await (await started(ports)).inject('/health/ready')).statusCode).toBe(200);
  });
});

describe('request ids', () => {
  const answered: RequestSummary[] = [];
  const appWithLog = async () => {
    const app = await buildApp(ports, { onAnswered: (request) => answered.push(request) });
    return app.init();
  };

  it('keeps the id of a gateway, and carries it to the summary and to the event', async () => {
    const app = await appWithLog();
    const ana = await fundedAccount({ ...ports }, 10n);
    const bruno = await fundedAccount({ ...ports }, 0n);
    const headers = { 'x-request-id': 'gateway-42' };
    const payload = {
      description: 'Payment',
      entries: [
        { accountId: ana, amount: '-1' },
        { accountId: bruno, amount: '1' },
      ],
    };
    const created = await app.inject({
      method: 'POST',
      url: '/transfers',
      headers: { ...headers, 'idempotency-key': randomUUID() },
      payload,
    });
    const reversed = await app.inject({
      method: 'POST',
      url: `/transfers/${created.json().id}/reversal`,
      headers,
    });

    expect(created.headers['x-request-id']).toBe('gateway-42');
    expect(answered).toEqual([
      {
        requestId: 'gateway-42',
        method: 'POST',
        route: '/transfers',
        status: 201,
        seconds: expect.any(Number),
      },
      {
        requestId: 'gateway-42',
        method: 'POST',
        route: '/transfers/:id/reversal',
        status: 201,
        seconds: expect.any(Number),
      },
    ]);
    const events = await drain(ledger);
    for (const { id } of [created.json(), reversed.json()]) {
      expect(events.find(({ key }) => key === id)?.payload).toMatchObject({ requestId: 'gateway-42' });
    }
  });

  it.each([undefined, 'has spaces', 'x'.repeat(65)])('makes its own id instead of %s', async (received) => {
    const app = await appWithLog();
    const response = await app.inject({
      url: '/nothing-here',
      headers: received ? { 'x-request-id': received } : {},
    });
    expect(response.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(answered.at(-1)).toMatchObject({ route: 'unknown', status: 404 });
  });
});
