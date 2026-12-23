import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { getAccount, getStatement, getTransfer } from '../../src/application/queries.ts';
import { reverseTransfer } from '../../src/application/transfers.ts';
import { fundedAccount, type Ledger, pay } from '../support.ts';

/** What every implementation of the ledger's ports must do. */
export function transferSpecs(ledger: Ledger): void {
  const { reader, transactions } = ledger;
  const balanceOf = async (id: string) => (await getAccount(reader, id)).balance.amount;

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
    expect((await getStatement(reader, bruno, { limit: 10 })).entries).toEqual([]);
    // The refused request did not use up its key.
    expect((await pay(transactions, { from: ana, to: bruno, amount: 1n, key })).replayed).toBe(false);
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

  it('answers a repeated key with the original transfer, and refuses it for a different one', async () => {
    const ana = await fundedAccount(ledger, 100n);
    const bruno = await fundedAccount(ledger, 0n);
    const key = randomUUID();

    const first = await pay(transactions, { from: ana, to: bruno, amount: 40n, key });
    const second = await pay(transactions, { from: ana, to: bruno, amount: 40n, key });
    const different = pay(transactions, { from: ana, to: bruno, amount: 41n, key });

    expect([first.replayed, second.replayed]).toEqual([false, true]);
    expect(second.transfer).toEqual(first.transfer);
    await expect(different).rejects.toMatchObject({ code: 'idempotency_key_reused' });
    expect(await balanceOf(bruno)).toBe(40n);
  });

  it('reverses a transfer once, however often it is asked to', async () => {
    const ana = await fundedAccount(ledger, 100n);
    const bruno = await fundedAccount(ledger, 0n);
    const { transfer } = await pay(transactions, { from: ana, to: bruno, amount: 40n });

    const first = await reverseTransfer(transactions, transfer.id);
    const second = await reverseTransfer(transactions, transfer.id);

    expect([first.replayed, second.replayed]).toEqual([false, true]);
    expect(second.transfer).toEqual(first.transfer);
    expect(first.transfer.reversesId).toBe(transfer.id);
    expect([await balanceOf(ana), await balanceOf(bruno)]).toEqual([100n, 0n]);
    await expect(reverseTransfer(transactions, first.transfer.id)).rejects.toMatchObject({
      code: 'reversal_not_reversible',
    });
  });

  it('never spends the same money twice when payments arrive together', async () => {
    const ana = await fundedAccount(ledger, 50n);
    const bruno = await fundedAccount(ledger, 0n);

    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => pay(transactions, { from: ana, to: bruno, amount: 10n })),
    );

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(5);
    expect([await balanceOf(ana), await balanceOf(bruno)]).toEqual([0n, 50n]);
  });

  it('reports accounts and transfers that do not exist', async () => {
    const ana = await fundedAccount(ledger, 1n);
    const nobody = randomUUID();
    const accountNotFound = { code: 'account_not_found' };
    const transferNotFound = { code: 'transfer_not_found' };

    await expect(pay(transactions, { from: ana, to: nobody, amount: 1n })).rejects.toMatchObject(
      accountNotFound,
    );
    await expect(getAccount(reader, nobody)).rejects.toMatchObject(accountNotFound);
    await expect(getStatement(reader, nobody, { limit: 1 })).rejects.toMatchObject(accountNotFound);
    await expect(getTransfer(reader, nobody)).rejects.toMatchObject(transferNotFound);
    await expect(reverseTransfer(transactions, nobody)).rejects.toMatchObject(transferNotFound);
  });
}
