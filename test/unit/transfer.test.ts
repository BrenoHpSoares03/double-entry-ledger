import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { AccountState } from '../../src/domain/account.ts';
import { LedgerError } from '../../src/domain/errors.ts';
import { Money } from '../../src/domain/money.ts';
import { applyEntries, assertBalanced, type Entry, reversalOf } from '../../src/domain/transfer.ts';

const account = (id: string, balance: bigint, currency = 'BRL', allowNegative = false): AccountState => ({
  id,
  allowNegative,
  balance: new Money(balance, currency),
});
const byId = (...accounts: AccountState[]) => new Map(accounts.map((state) => [state.id, state]));

const move = (amount: bigint): Entry[] => [
  { accountId: 'ana', amount: -amount },
  { accountId: 'bruno', amount },
];

/** Any transfer that balances: random entries, plus one that takes the rest. */
const balancedEntries = fc
  .array(fc.bigInt({ min: -1_000_000n, max: 1_000_000n }), { minLength: 1, maxLength: 20 })
  .map((amounts) => [...amounts, -amounts.reduce((sum, amount) => sum + amount, 0n)])
  .filter((amounts) => amounts.every((amount) => amount !== 0n))
  .map((amounts) => amounts.map((amount, i): Entry => ({ accountId: `account-${i}`, amount })));

describe('assertBalanced', () => {
  it('accepts every set of entries that sums to zero', () => {
    fc.assert(fc.property(balancedEntries, (entries) => assertBalanced(entries)));
  });

  it('rejects every set of entries that is off by any amount', () => {
    fc.assert(
      fc.property(balancedEntries, fc.bigInt({ min: 1n, max: 1_000n }), (entries, error) => {
        const [first, ...rest] = entries as [Entry, ...Entry[]];
        const wrong = [{ ...first, amount: first.amount + error }, ...rest];
        expect(() => assertBalanced(wrong)).toThrow(LedgerError);
      }),
    );
  });

  it.each([
    ['one entry', [{ accountId: 'ana', amount: 1n }]],
    ['a zero entry', move(0n)],
    [
      'the same account twice',
      [
        { accountId: 'ana', amount: -1n },
        { accountId: 'ana', amount: 1n },
      ],
    ],
  ])('rejects %s', (_name, entries) => {
    expect(() => assertBalanced(entries)).toThrow(expect.objectContaining({ code: 'invalid_transfer' }));
  });
});

describe('applyEntries', () => {
  it('never creates or destroys money, and never overdraws a protected account', () => {
    const balances = fc.array(fc.bigInt({ min: 0n, max: 2_000_000n }), { minLength: 21, maxLength: 21 });
    fc.assert(
      fc.property(balancedEntries, balances, (entries, funds) => {
        const before = entries.map(({ accountId }, i) => account(accountId, funds[i] as bigint));
        const overdraws = entries.some(({ amount }, i) => (funds[i] as bigint) + amount < 0n);
        if (overdraws) {
          expect(() => applyEntries(entries, byId(...before))).toThrow(
            expect.objectContaining({ code: 'insufficient_funds' }),
          );
          return;
        }
        const after = [...applyEntries(entries, byId(...before)).values()];
        const total = (amounts: bigint[]) => amounts.reduce((sum, amount) => sum + amount, 0n);
        expect(total(after.map((money) => money.amount))).toBe(total(before.map((a) => a.balance.amount)));
      }),
    );
  });

  it('changes nothing when there are no entries', () => {
    expect(applyEntries([], new Map()).size).toBe(0);
  });

  it('lets an account spend down to exactly zero', () => {
    const after = applyEntries(move(100n), byId(account('ana', 100n), account('bruno', 0n)));
    expect(after.get('ana')?.amount).toBe(0n);
  });

  it('lets an account go below zero when it is allowed to', () => {
    const after = applyEntries(move(100n), byId(account('ana', 0n, 'BRL', true), account('bruno', 0n)));
    expect(after.get('ana')?.amount).toBe(-100n);
  });

  it.each([
    ['insufficient_funds', 101n, [account('ana', 100n), account('bruno', 0n)]],
    ['account_not_found', 1n, [account('ana', 100n)]],
    ['currency_mismatch', 1n, [account('ana', 100n), account('bruno', 0n, 'USD')]],
    ['balance_out_of_range', 1n, [account('ana', 1n), account('bruno', 2n ** 63n - 1n)]],
  ] as const)('reports %s', (code, amount, accounts) => {
    expect(() => applyEntries(move(amount), byId(...accounts))).toThrow(expect.objectContaining({ code }));
  });
});

describe('reversalOf', () => {
  const transfer = {
    id: 't1',
    description: 'Rent',
    reversesId: null,
    entries: move(5n),
    createdAt: new Date(),
  };

  it('sends every entry back', () => {
    expect(reversalOf(transfer)).toEqual(move(-5n));
  });

  it('refuses to reverse a reversal', () => {
    expect(() => reversalOf({ ...transfer, reversesId: 't0' })).toThrow(
      expect.objectContaining({ code: 'reversal_not_reversible' }),
    );
  });
});
