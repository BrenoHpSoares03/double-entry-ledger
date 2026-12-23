import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { createPool } from '../../src/adapters/postgres/pool.ts';
import { getAccount, getStatement } from '../../src/application/queries.ts';
import { reverseTransfer } from '../../src/application/transfers.ts';
import { appUrl } from '../database.ts';
import { fundedAccount, ledgerOn, pay } from '../support.ts';

const pool = createPool(appUrl);
const ledger = ledgerOn(pool);
const { reader, transactions } = ledger;
afterAll(() => pool.end());

const balanceOf = async (id: string) => (await getAccount(reader, id)).balance.amount;

describe('transfers', () => {
  it('moves money and shows it in the statement', async () => {
    const ana = await fundedAccount(ledger, 100n);
    const bruno = await fundedAccount(ledger, 0n);

    const { transfer } = await pay(transactions, { from: ana, to: bruno, amount: 30n });

    expect([await balanceOf(ana), await balanceOf(bruno)]).toEqual([70n, 30n]);
    const { entries } = await getStatement(reader, bruno, { limit: 10 });
    expect(entries).toEqual([expect.objectContaining({ transferId: transfer.id, amount: 30n })]);
  });

  it('writes nothing when it refuses a transfer', async () => {
    const ana = await fundedAccount(ledger, 10n);
    const bruno = await fundedAccount(ledger, 0n);
    const key = randomUUID();

    await expect(pay(transactions, { from: ana, to: bruno, amount: 11n, key })).rejects.toMatchObject({
      code: 'insufficient_funds',
    });

    expect([await balanceOf(ana), await balanceOf(bruno)]).toEqual([10n, 0n]);
    const { rows } = await pool.query('SELECT 1 FROM transfers WHERE idempotency_key = $1', [key]);
    expect(rows).toEqual([]);
  });

  it('refuses to move money between currencies', async () => {
    const reais = await fundedAccount(ledger, 10n, 'BRL');
    const dollars = await fundedAccount(ledger, 0n, 'USD');
    await expect(pay(transactions, { from: reais, to: dollars, amount: 1n })).rejects.toMatchObject({
      code: 'currency_mismatch',
    });
  });

  it('cannot reverse a transfer once the money was spent', async () => {
    const ana = await fundedAccount(ledger, 50n);
    const bruno = await fundedAccount(ledger, 0n);
    const { transfer } = await pay(transactions, { from: ana, to: bruno, amount: 50n });
    await pay(transactions, { from: bruno, to: ana, amount: 1n });

    await expect(reverseTransfer(transactions, transfer.id)).rejects.toMatchObject({
      code: 'insufficient_funds',
    });
    expect(await balanceOf(bruno)).toBe(49n);
  });
});
