import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildApp } from '../../src/adapters/http/app.ts';
import { fundedAccount, type Ledger } from '../support.ts';

/** What the API must answer, whatever stores the ledger. */
export function httpSpecs(ledger: Ledger): void {
  let app: NestFastifyApplication;
  beforeAll(async () => {
    app = await buildApp({ ...ledger, checkReady: async () => {} });
    await app.init();
  });
  afterAll(() => app.close());

  const post = (url: string, payload?: object, headers: Record<string, string> = {}) =>
    app.inject({ method: 'POST', url, headers, ...(payload && { payload }) });
  const transfer = (payload: object, key: string = randomUUID()) =>
    post('/transfers', payload, { 'idempotency-key': key });
  const get = async (url: string) => (await app.inject({ method: 'GET', url })).json();

  const payment = (from: string, to: string, amount: string) => ({
    description: 'Payment',
    entries: [
      { accountId: from, amount: `-${amount}` },
      { accountId: to, amount },
    ],
  });

  it('opens an account with a zero balance', async () => {
    const response = await post('/accounts', { name: 'Ana', currency: 'BRL' });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({
      id: expect.any(String),
      name: 'Ana',
      currency: 'BRL',
      allowNegative: false,
      balance: '0',
      createdAt: expect.any(String),
    });
  });

  it('splits a payment between a recipient and a fee', async () => {
    const ana = await fundedAccount(ledger, 10_000n);
    const bruno = await fundedAccount(ledger, 0n);
    const fees = await fundedAccount(ledger, 0n);

    const response = await transfer({
      description: 'Order 42',
      entries: [
        { accountId: ana, amount: '-10000' },
        { accountId: bruno, amount: '9800' },
        { accountId: fees, amount: '200' },
      ],
    });

    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ description: 'Order 42', reversesId: null });
    expect(await get(`/accounts/${ana}`)).toMatchObject({ balance: '0' });
    expect(await get(`/accounts/${bruno}`)).toMatchObject({ balance: '9800' });
    expect(await get(`/accounts/${fees}`)).toMatchObject({ balance: '200' });
    expect(await get(`/transfers/${response.json().id}`)).toEqual(response.json());
  });

  it('answers a repeated request with the original transfer', async () => {
    const ana = await fundedAccount(ledger, 500n);
    const bruno = await fundedAccount(ledger, 0n);
    const key = randomUUID();

    const first = await transfer(payment(ana, bruno, '500'), key);
    const second = await transfer(payment(ana, bruno, '500'), key);
    const different = await transfer(payment(ana, bruno, '400'), key);

    expect([first.statusCode, second.statusCode]).toEqual([201, 200]);
    expect(second.json()).toEqual(first.json());
    expect(different.statusCode).toBe(409);
    expect(different.json()).toMatchObject({ error: 'idempotency_key_reused' });
  });

  it('lets a refused key be used again once the money is there', async () => {
    const ana = await fundedAccount(ledger, 0n);
    const bruno = await fundedAccount(ledger, 100n);
    const key = randomUUID();

    const refused = await transfer(payment(ana, bruno, '100'), key);
    await transfer(payment(bruno, ana, '100'));
    const accepted = await transfer(payment(ana, bruno, '100'), key);

    expect(refused.statusCode).toBe(422);
    expect(refused.json()).toMatchObject({ error: 'insufficient_funds' });
    expect(accepted.statusCode).toBe(201);
  });

  it('reverses a transfer, but not a reversal', async () => {
    const ana = await fundedAccount(ledger, 300n);
    const bruno = await fundedAccount(ledger, 0n);
    const original = (await transfer(payment(ana, bruno, '300'))).json();

    const reversal = await post(`/transfers/${original.id}/reversal`);
    expect(reversal.statusCode).toBe(201);
    expect(reversal.json()).toMatchObject({ reversesId: original.id });
    expect(await get(`/accounts/${ana}`)).toMatchObject({ balance: '300' });

    const again = await post(`/transfers/${reversal.json().id}/reversal`);
    expect(again.statusCode).toBe(409);
  });

  it('pages through the entries of an account, newest first', async () => {
    const ana = await fundedAccount(ledger, 60n);
    const bruno = await fundedAccount(ledger, 0n);
    for (const amount of ['10', '20', '30']) await transfer(payment(ana, bruno, amount));

    const first = await get(`/accounts/${bruno}/entries?limit=2`);
    const second = await get(`/accounts/${bruno}/entries?limit=2&before=${first.entries[1].id}`);

    expect(first.entries.map((entry: { amount: string }) => entry.amount)).toEqual(['30', '20']);
    expect(second.entries.map((entry: { amount: string }) => entry.amount)).toEqual(['10']);
  });

  it('accepts account ids in upper case', async () => {
    const ana = await fundedAccount(ledger, 5n);
    const bruno = await fundedAccount(ledger, 0n);
    expect((await transfer(payment(ana.toUpperCase(), bruno, '5'))).statusCode).toBe(201);
  });

  it.each([
    ['a decimal amount', '10.50'],
    ['a leading zero', '010'],
    ['an amount beyond bigint', '9999999999999999999'],
  ])('rejects %s', async (_name, amount) => {
    expect((await transfer(payment(randomUUID(), randomUUID(), amount))).statusCode).toBe(400);
  });

  it('rejects a field it does not know', async () => {
    const response = await post('/accounts', { name: 'Ana', currency: 'BRL', balance: '1000000' });
    expect(response.statusCode).toBe(400);
  });

  it.each([
    ['a character that PostgreSQL cannot store', 'An\u0000a'],
    ['half of a character', 'Ana \ud83d'],
  ])('rejects text with %s', async (_name, text) => {
    const account = await post('/accounts', { name: text, currency: 'BRL' });
    const payment = { description: text, entries: [] };
    expect([account.statusCode, (await transfer(payment)).statusCode]).toEqual([400, 400]);
    expect((await transfer(payment)).json().issues).toContainEqual(
      expect.objectContaining({ path: 'description' }),
    );
  });

  it.each<[string, Record<string, string>]>([
    ['another site', { 'sec-fetch-site': 'cross-site' }],
    ['another subdomain', { 'sec-fetch-site': 'same-site' }],
    ['another site, in an old browser', { origin: 'https://evil.example', host: 'ledger.example' }],
    ['a page without an origin', { origin: 'null', host: 'ledger.example' }],
  ])('refuses to reverse a transfer from a page of %s', async (_name, headers) => {
    const ana = await fundedAccount(ledger, 300n);
    const bruno = await fundedAccount(ledger, 0n);
    const { id } = (await transfer(payment(ana, bruno, '300'))).json();

    const response = await post(`/transfers/${id}/reversal`, undefined, headers);

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ error: 'cross_origin_request' });
    expect(await get(`/accounts/${bruno}`)).toMatchObject({ balance: '300' });
  });

  it.each<Record<string, string>>([
    { 'sec-fetch-site': 'same-origin' },
    { 'sec-fetch-site': 'none' },
    { origin: 'https://ledger.example', host: 'ledger.example' },
  ])('accepts a request from its own origin: %o', async (headers) => {
    expect((await post('/accounts', { name: 'Ana', currency: 'BRL' }, headers)).statusCode).toBe(201);
  });

  it('lets another site link to a page that only reads', async () => {
    const response = await app.inject({ url: '/health/live', headers: { 'sec-fetch-site': 'cross-site' } });
    expect(response.statusCode).toBe(200);
  });

  it('does not read a form as if it were JSON', async () => {
    const form = { 'content-type': 'application/x-www-form-urlencoded' };
    const response = await app.inject({
      method: 'POST',
      url: '/accounts',
      headers: form,
      payload: 'name=Ana&currency=BRL',
    });
    expect(response.statusCode).toBe(415);
  });

  it('requires an idempotency key', async () => {
    const response = await post('/transfers', payment(randomUUID(), randomUUID(), '1'));
    expect(response.statusCode).toBe(400);
    expect(response.json().issues).toEqual([expect.objectContaining({ path: 'idempotency-key' })]);
  });

  it('answers 404 for an account and a transfer that do not exist', async () => {
    const [account, missing] = await Promise.all([
      app.inject(`/accounts/${randomUUID()}`),
      app.inject(`/transfers/${randomUUID()}`),
    ]);
    expect([account.statusCode, missing.statusCode]).toEqual([404, 404]);
  });
}
