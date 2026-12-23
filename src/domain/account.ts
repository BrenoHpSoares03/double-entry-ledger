import { LedgerError } from './errors.ts';
import type { Money } from './money.ts';

export type Account = {
  id: string;
  name: string;
  allowNegative: boolean;
  balance: Money;
  createdAt: Date;
};

/** The part of an account that decides whether money can move. */
export type AccountState = Pick<Account, 'id' | 'allowNegative' | 'balance'>;

// Balances are stored in a signed 64-bit column.
const MAX_BALANCE = 2n ** 63n - 1n;

export function balanceAfter(account: AccountState, change: Money): Money {
  const next = account.balance.plus(change);
  if (change.amount < 0n && next.amount < 0n && !account.allowNegative) {
    throw new LedgerError('insufficient_funds', `Account ${account.id} does not have enough funds`);
  }
  if (next.amount > MAX_BALANCE || next.amount < -MAX_BALANCE) {
    throw new LedgerError('balance_out_of_range', `Account ${account.id} would exceed the largest balance`);
  }
  return next;
}
