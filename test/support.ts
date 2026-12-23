import { randomUUID } from 'node:crypto';
import { PostgresAccountRegistry } from '../src/adapters/postgres/account-registry.ts';
import { PostgresLedgerReader } from '../src/adapters/postgres/ledger-reader.ts';
import { LockingTransactions } from '../src/adapters/postgres/locking-transactions.ts';
import type { Pool } from '../src/adapters/postgres/pool.ts';
import type { AccountRegistry, LedgerReader, TransactionRunner } from '../src/application/ports.ts';
import { createTransfer } from '../src/application/transfers.ts';

export type Ledger = {
  accounts: AccountRegistry;
  reader: LedgerReader;
  transactions: TransactionRunner;
};

export function ledgerOn(
  pool: Pool,
  transactions: TransactionRunner = new LockingTransactions(pool),
): Ledger {
  return {
    accounts: new PostgresAccountRegistry(pool),
    reader: new PostgresLedgerReader(pool),
    transactions,
  };
}

export function pay(
  transactions: TransactionRunner,
  payment: { from: string; to: string; amount: bigint; key?: string },
) {
  return createTransfer(transactions, {
    idempotencyKey: payment.key ?? randomUUID(),
    description: 'Payment',
    entries: [
      { accountId: payment.from, amount: -payment.amount },
      { accountId: payment.to, amount: payment.amount },
    ],
  });
}

/** Opens a customer account that already holds `funds`, paid in from an outside account. */
export async function fundedAccount(ledger: Ledger, funds: bigint, currency = 'BRL'): Promise<string> {
  const account = await ledger.accounts.openAccount({ name: 'Customer', currency, allowNegative: false });
  if (funds > 0n) {
    const outside = await ledger.accounts.openAccount({ name: 'Outside', currency, allowNegative: true });
    await pay(ledger.transactions, { from: outside.id, to: account.id, amount: funds });
  }
  return account.id;
}
