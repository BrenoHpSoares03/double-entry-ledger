import { LedgerError } from '../domain/errors.ts';
import type { Money } from '../domain/money.ts';
import { applyEntries, assertBalanced, type Entry, reversalOf, type Transfer } from '../domain/transfer.ts';
import { transferPosted } from './events.ts';
import { fingerprint } from './fingerprint.ts';
import type { LedgerTransaction, TransactionRunner } from './ports.ts';

/** `replayed` is true when the transfer already existed and nothing moved this time. */
export type TransferResult = { transfer: Transfer; replayed: boolean };

/** Moves money once per idempotency key. */
export async function createTransfer(
  transactions: TransactionRunner,
  command: {
    idempotencyKey: string;
    description: string;
    entries: Entry[];
    requestId?: string | undefined;
  },
): Promise<TransferResult> {
  const { idempotencyKey, description, entries, requestId } = command;
  assertBalanced(entries);
  const hash = fingerprint(description, entries);

  return transactions.run(async (transaction) => {
    const claim = await transaction.claimKey(idempotencyKey, hash, description);
    if (!claim.claimed) {
      if (claim.requestHash !== hash) {
        throw new LedgerError('idempotency_key_reused', 'This key was already used for a different transfer');
      }
      return { transfer: await existing(transaction, claim.transferId), replayed: true };
    }
    const { transferId: id, createdAt } = claim;
    const transfer = { id, description, reversesId: null, entries, createdAt };
    await post(transaction, transfer, requestId);
    return { transfer, replayed: false };
  });
}

/** Undoes a transfer with a new one. Asking twice returns the same reversal. */
export async function reverseTransfer(
  transactions: TransactionRunner,
  id: string,
  requestId?: string,
): Promise<TransferResult> {
  return transactions.run(async (transaction) => {
    const entries = reversalOf(await existing(transaction, id));
    const description = `Reversal of ${id}`;
    const claim = await transaction.claimReversal(id, description);
    if (!claim.claimed) {
      return { transfer: await existing(transaction, claim.transferId), replayed: true };
    }
    const { transferId, createdAt } = claim;
    const transfer = { id: transferId, description, reversesId: id, entries, createdAt };
    await post(transaction, transfer, requestId);
    return { transfer, replayed: false };
  });
}

async function post(transaction: LedgerTransaction, transfer: Transfer, requestId?: string): Promise<void> {
  const { entries } = transfer;
  const accounts = await transaction.accountsForUpdate(entries.map((entry) => entry.accountId));
  const balances = applyEntries(entries, accounts);
  await transaction.record(transfer.id, entries, balances);

  const [{ currency }] = [...balances.values()] as [Money];
  await transaction.enqueue(transferPosted(transfer, currency, requestId));
}

async function existing(transaction: LedgerTransaction, id: string): Promise<Transfer> {
  const transfer = await transaction.findTransfer(id);
  if (!transfer) throw new LedgerError('transfer_not_found', `Transfer ${id} does not exist`);
  return transfer;
}
