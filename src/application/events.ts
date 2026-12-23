import { randomUUID } from 'node:crypto';
import type { Transfer } from '../domain/transfer.ts';

/** An event as other systems receive it. `id` never changes, so a consumer can discard repeats. */
export type EventMessage = { id: string; type: string; key: string; payload: object };

/**
 * The public contract of a posted transfer. Adding a field is safe. Removing or changing one needs a new
 * version, because other systems depend on this shape.
 */
export function transferPosted(transfer: Transfer, currency: string): EventMessage {
  const id = randomUUID();
  const type = 'TransferPosted';
  return {
    id,
    type,
    key: transfer.id,
    payload: {
      id,
      type,
      version: 1,
      occurredAt: transfer.createdAt.toISOString(),
      data: {
        transferId: transfer.id,
        description: transfer.description,
        reversesId: transfer.reversesId,
        currency,
        entries: transfer.entries.map(({ accountId, amount }) => ({ accountId, amount: amount.toString() })),
      },
    },
  };
}
