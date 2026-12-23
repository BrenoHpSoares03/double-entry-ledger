import { type AccountState, balanceAfter } from './account.ts';
import { LedgerError } from './errors.ts';
import { Money } from './money.ts';

/** Money moving into (positive) or out of (negative) one account, in minor units such as cents. */
export type Entry = { accountId: string; amount: bigint };

export type Transfer = {
  id: string;
  description: string;
  reversesId: string | null;
  entries: Entry[];
  createdAt: Date;
};

export function assertBalanced(entries: Entry[]): void {
  if (entries.length < 2) {
    throw new LedgerError('invalid_transfer', 'A transfer needs at least two entries');
  }
  if (new Set(entries.map((entry) => entry.accountId)).size !== entries.length) {
    throw new LedgerError('invalid_transfer', 'Each account can appear only once in a transfer');
  }
  if (entries.some((entry) => entry.amount === 0n)) {
    throw new LedgerError('invalid_transfer', 'An entry cannot be zero');
  }
  const total = entries.reduce((sum, entry) => sum + entry.amount, 0n);
  if (total !== 0n) {
    throw new LedgerError('invalid_transfer', `Entries must sum to zero, but they sum to ${total}`);
  }
}

/**
 * Works out the balance of every account after the transfer, or refuses the transfer as a whole.
 * The answer only holds while nobody else can change those accounts.
 */
export function applyEntries(entries: Entry[], accounts: Map<string, AccountState>): Map<string, Money> {
  const states = entries.map(({ accountId }) => {
    const account = accounts.get(accountId);
    if (!account) throw new LedgerError('account_not_found', `Account ${accountId} does not exist`);
    return account;
  });
  // A transfer has the currency of its accounts, so they must all share one.
  const currency = states[0]?.balance.currency ?? '';
  return new Map(
    entries.map(({ accountId, amount }, i) => [
      accountId,
      balanceAfter(states[i] as AccountState, new Money(amount, currency)),
    ]),
  );
}

export function reversalOf(original: Transfer): Entry[] {
  if (original.reversesId) {
    throw new LedgerError('reversal_not_reversible', 'A reversal cannot be reversed; create a new transfer');
  }
  return original.entries.map(({ accountId, amount }) => ({ accountId, amount: -amount }));
}
