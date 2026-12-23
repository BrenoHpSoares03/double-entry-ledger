import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../../src/adapters/http/app.ts';
import { LedgerUnavailable } from '../../src/application/ports.ts';
import { httpSpecs } from '../specs/http.ts';
import { InMemoryLedger } from './in-memory-ledger.ts';

const ledger = new InMemoryLedger();
const ports = { accounts: ledger, reader: ledger, transactions: ledger, checkReady: async () => {} };

describe('HTTP API', () => httpSpecs(ports));

describe('HTTP API when something fails', () => {
  const failingWith = (error: Error) => {
    const fail = () => Promise.reject(error);
    return buildApp({
      ...ports,
      reader: { findAccount: fail, findTransfer: fail, readStatement: fail },
      checkReady: fail,
    });
  };

  it('answers 503 and says the request can be repeated when the ledger is unavailable', async () => {
    const app = failingWith(new LedgerUnavailable(new Error('ECONNREFUSED')));
    const response = await app.inject(`/accounts/${randomUUID()}`);
    expect(response.statusCode).toBe(503);
    expect(response.headers['retry-after']).toBe('1');
    expect(response.json()).toMatchObject({ error: 'unavailable' });
  });

  it('answers 500 without revealing what went wrong inside', async () => {
    const app = failingWith(new Error('password for ledger_app is wrong'));
    const response = await app.inject(`/accounts/${randomUUID()}`);
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({ error: 'internal_error', message: 'Something went wrong' });
  });

  it('stays alive but not ready while the database is down', async () => {
    const app = failingWith(new Error('down'));
    const [live, ready] = await Promise.all([app.inject('/health/live'), app.inject('/health/ready')]);
    expect([live.statusCode, ready.statusCode]).toEqual([200, 503]);
  });

  it('answers 400 to a body that is not JSON', async () => {
    const response = await buildApp(ports).inject({
      method: 'POST',
      url: '/accounts',
      headers: { 'content-type': 'application/json' },
      payload: '{"name":',
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: 'invalid_request' });
  });

  it('reports ready when the ledger can serve requests', async () => {
    expect((await buildApp(ports).inject('/health/ready')).statusCode).toBe(200);
  });
});
