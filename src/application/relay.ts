import { setTimeout as wait } from 'node:timers/promises';
import type { EventPublisher, Outbox } from './ports.ts';

export type RelayOptions = {
  batchSize: number;
  /** How long to rest when there is nothing left to publish. */
  idleMs: number;
  /** The first wait after a failure. It doubles each time, up to `maxBackoffMs`. */
  backoffMs: number;
  maxBackoffMs: number;
  onError: (error: unknown) => void;
};

/** Publishes waiting events until `signal` aborts. A failure leaves them waiting for the next attempt. */
export async function runRelay(
  outbox: Outbox,
  publisher: EventPublisher,
  signal: AbortSignal,
  { batchSize, idleMs, backoffMs, maxBackoffMs, onError }: RelayOptions,
): Promise<void> {
  let failures = 0;
  while (!signal.aborted) {
    let rest = 0;
    try {
      const delivered = await outbox.deliver(batchSize, (events) => publisher.publish(events));
      failures = 0;
      if (delivered < batchSize) rest = idleMs;
    } catch (error) {
      onError(error);
      rest = Math.min(maxBackoffMs, backoffMs * 2 ** failures++);
    }
    // Aborting cuts the wait short, and the loop then ends.
    await wait(rest, undefined, { signal }).catch(() => {});
  }
}
