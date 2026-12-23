import { createHash } from 'node:crypto';
import type { Entry } from '../domain/transfer.ts';

/** Identifies the content of a request, whatever the order of its entries. */
export function fingerprint(description: string, entries: Entry[]): string {
  const lines = entries.map(({ accountId, amount }) => `${accountId}:${amount}`).sort();
  return createHash('sha256')
    .update(JSON.stringify([description, lines]))
    .digest('hex');
}
