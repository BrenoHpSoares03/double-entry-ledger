import type { Account } from '../domain/account.ts';
import { LedgerError } from '../domain/errors.ts';
import type { Transfer } from '../domain/transfer.ts';
import type { LedgerReader, Statement } from './ports.ts';

export async function getAccount(reader: LedgerReader, id: string): Promise<Account> {
  const account = await reader.findAccount(id);
  if (!account) throw new LedgerError('account_not_found', `Account ${id} does not exist`);
  return account;
}

export async function getTransfer(reader: LedgerReader, id: string): Promise<Transfer> {
  const transfer = await reader.findTransfer(id);
  if (!transfer) throw new LedgerError('transfer_not_found', `Transfer ${id} does not exist`);
  return transfer;
}

export async function getStatement(
  reader: LedgerReader,
  accountId: string,
  page: { limit: number; before?: bigint | undefined },
): Promise<Statement> {
  await getAccount(reader, accountId);
  return reader.readStatement(accountId, page);
}
