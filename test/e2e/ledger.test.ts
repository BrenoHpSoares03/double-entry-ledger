import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { balanceOf, call, customerWith, type Entry, move, openAccount, transfer } from './client.ts';

describe('the running API', () => {
  it('follows a payment from deposit to refund', async () => {
    const ana = await customerWith(10_000);
    const bruno = await openAccount('Bruno');
    const fees = await openAccount('Fees');

    const payment = await transfer('Order 42', [
      { accountId: ana, amount: '-10000' },
      { accountId: bruno, amount: '9800' },
      { accountId: fees, amount: '200' },
    ]);
    expect(payment.status).toBe(201);
    expect([await balanceOf(ana), await balanceOf(bruno), await balanceOf(fees)]).toEqual([
      '0',
      '9800',
      '200',
    ]);

    const refund = await call('POST', `/transfers/${payment.body.id}/reversal`);
    expect(refund).toMatchObject({ status: 201, body: { reversesId: payment.body.id } });
    expect([await balanceOf(ana), await balanceOf(bruno), await balanceOf(fees)]).toEqual([
      '10000',
      '0',
      '0',
    ]);

    const statement = await call('GET', `/accounts/${bruno}/entries`);
    expect(statement.body.entries.map((entry: Entry) => entry.amount)).toEqual(['-9800', '9800']);
  });

  it('moves the money once when a client repeats its request', async () => {
    const ana = await customerWith(1_000);
    const bruno = await openAccount('Bruno');
    const key = randomUUID();

    const answers = await Promise.all(
      Array.from({ length: 20 }, () => transfer('Payment', move(ana, bruno, 100), key)),
    );

    expect(answers.filter(({ status }) => status === 201)).toHaveLength(1);
    expect(answers.filter(({ status }) => status === 200)).toHaveLength(19);
    expect(new Set(answers.map(({ body }) => body.id)).size).toBe(1);
    expect(await balanceOf(bruno)).toBe('100');
  });

  it('stops paying when the money runs out', async () => {
    const ana = await customerWith(500);
    const bruno = await openAccount('Bruno');

    const answers = await Promise.all(
      Array.from({ length: 20 }, () => transfer('Payment', move(ana, bruno, 100))),
    );

    expect(answers.filter(({ status }) => status === 201)).toHaveLength(5);
    const refused = answers.filter(({ status }) => status !== 201);
    for (const answer of refused) {
      expect(answer).toMatchObject({ status: 422, body: { error: 'insufficient_funds' } });
    }
    expect([await balanceOf(ana), await balanceOf(bruno)]).toEqual(['0', '500']);
  });

  it('explains why it refuses a request', async () => {
    const ana = await openAccount('Ana');
    const bruno = await openAccount('Bruno');
    const unbalanced = [
      { accountId: ana, amount: '-100' },
      { accountId: bruno, amount: '99' },
    ];
    expect(await transfer('Lost cent', unbalanced)).toMatchObject({
      status: 422,
      body: { error: 'invalid_transfer' },
    });
    expect(
      await call('POST', '/transfers', { description: 'No key', entries: move(ana, bruno, 1) }),
    ).toMatchObject({ status: 400, body: { error: 'invalid_request' } });
    expect(await call('GET', `/accounts/${randomUUID()}`)).toMatchObject({ status: 404 });
  });
});
