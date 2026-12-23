import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';

// Runs against a deployed API and knows nothing about its code. `docker compose up` provides one.
const API = process.env.API_URL ?? 'http://localhost:3000';

export type Entry = { accountId: string; amount: string };

export async function call(method: string, path: string, body?: object, key?: string) {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: {
      ...(body && { 'content-type': 'application/json' }),
      ...(key && { 'idempotency-key': key }),
    },
    ...(body && { body: JSON.stringify(body) }),
  });
  return {
    status: response.status,
    requestId: response.headers.get('x-request-id'),
    body: await response.json(),
  };
}

export async function openAccount(name: string, allowNegative = false): Promise<string> {
  const { status, body } = await call('POST', '/accounts', { name, currency: 'BRL', allowNegative });
  expect(status).toBe(201);
  return body.id;
}

export const transfer = (description: string, entries: Entry[], key: string = randomUUID()) =>
  call('POST', '/transfers', { description, entries }, key);

export const move = (from: string, to: string, amount: number): Entry[] => [
  { accountId: from, amount: `-${amount}` },
  { accountId: to, amount: `${amount}` },
];

export const balanceOf = async (id: string) => (await call('GET', `/accounts/${id}`)).body.balance;

export async function customerWith(amount: number): Promise<string> {
  const bank = await openAccount('Bank', true);
  const customer = await openAccount('Customer');
  expect((await transfer('Deposit', move(bank, customer, amount))).status).toBe(201);
  return customer;
}
