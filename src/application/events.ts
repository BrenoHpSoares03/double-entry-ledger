import { randomUUID } from 'node:crypto';
import type { Transfer } from '../domain/transfer.ts';
import type { Block } from './chain.ts';

/** An event as other systems receive it. `id` never changes, so a consumer can discard repeats. */
export type EventMessage = { id: string; type: string; key: string; payload: object };

/**
 * The public contracts of the ledger. Adding a field is safe. Removing or changing one needs a new version, because
 * other systems depend on these shapes.
 */
export function transferPosted(transfer: Transfer, currency: string, requestId?: string): EventMessage {
  const message = event('TransferPosted', transfer.id, transfer.createdAt, {
    transferId: transfer.id,
    description: transfer.description,
    reversesId: transfer.reversesId,
    currency,
    entries: transfer.entries.map(({ accountId, amount }) => ({ accountId, amount: amount.toString() })),
  });
  // Links the event to the request that caused it, across the logs of every service.
  return { ...message, payload: { ...message.payload, ...(requestId && { requestId }) } };
}

/** Keeps a copy of the block's hash outside the database, where whoever can rewrite one cannot rewrite the other. */
export function blockSealed({ height, previousHash, hash, transferCount, sealedAt }: Block): EventMessage {
  return event('BlockSealed', `${height}`, sealedAt, { height, previousHash, hash, transferCount });
}

function event(type: string, key: string, occurredAt: Date, data: object): EventMessage {
  const id = randomUUID();
  return { id, type, key, payload: { id, type, version: 1, occurredAt: occurredAt.toISOString(), data } };
}
