import { LedgerError } from '../domain/errors.ts';
import { applyEntries, assertBalanced, type Entry, reversalOf, type Transfer } from '../domain/transfer.ts';
import { fingerprint } from './fingerprint.ts';
import type { LedgerTransaction, TransactionRunner } from './ports.ts';

/** `replayed` is true when the transfer already existed and nothing moved this time. */
export type TransferResult = { transfer: Transfer; replayed: boolean };

/** Moves money once per idempotency key. */
export async function createTransfer(
  transactions: TransactionRunner,
  command: { idempotencyKey: string; description: string; entries: Entry[] },
): Promise<TransferResult> {
  const { idempotencyKey, description, entries } = command;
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
    await post(transaction, claim.transferId, entries);
    return { transfer: await existing(transaction, claim.transferId), replayed: false };
  });
}

/** Undoes a transfer with a new one. Asking twice returns the same reversal. */
export async function reverseTransfer(transactions: TransactionRunner, id: string): Promise<TransferResult> {
  return transactions.run(async (transaction) => {
    const entries = reversalOf(await existing(transaction, id));
    const claim = await transaction.claimReversal(id, `Reversal of ${id}`);
    if (claim.claimed) await post(transaction, claim.transferId, entries);
    return { transfer: await existing(transaction, claim.transferId), replayed: !claim.claimed };
  });
}

async function post(transaction: LedgerTransaction, transferId: string, entries: Entry[]): Promise<void> {
  const accounts = await transaction.accountsForUpdate(entries.map((entry) => entry.accountId));
  await transaction.record(transferId, entries, applyEntries(entries, accounts));
}

async function existing(transaction: LedgerTransaction, id: string): Promise<Transfer> {
  const transfer = await transaction.findTransfer(id);
  if (!transfer) throw new LedgerError('transfer_not_found', `Transfer ${id} does not exist`);
  return transfer;
}
