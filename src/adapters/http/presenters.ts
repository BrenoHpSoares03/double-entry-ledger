import type { Statement } from '../../application/ports.ts';
import type { Account } from '../../domain/account.ts';
import type { Transfer } from '../../domain/transfer.ts';

export function presentAccount({ balance, ...account }: Account) {
  return { ...account, currency: balance.currency, balance: balance.amount.toString() };
}

export function presentTransfer({ entries, ...transfer }: Transfer) {
  return {
    ...transfer,
    entries: entries.map(({ accountId, amount }) => ({ accountId, amount: amount.toString() })),
  };
}

export function presentStatement({ entries }: Statement) {
  return {
    entries: entries.map((entry) => ({
      ...entry,
      id: entry.id.toString(),
      amount: entry.amount.toString(),
    })),
  };
}
