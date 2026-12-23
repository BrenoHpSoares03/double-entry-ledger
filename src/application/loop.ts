import { setTimeout as wait } from 'node:timers/promises';

export type LoopOptions = {
  /** How long to rest when there is nothing left to do. */
  idleMs: number;
  /** The first wait after a failure. It doubles each time, up to `maxBackoffMs`. */
  backoffMs: number;
  maxBackoffMs: number;
  onError: (error: unknown) => void;
};

/** Repeats `work` until `signal` aborts. `work` answers whether there is more to do right away. */
export async function keepWorking(
  work: () => Promise<boolean>,
  signal: AbortSignal,
  { idleMs, backoffMs, maxBackoffMs, onError }: LoopOptions,
): Promise<void> {
  let failures = 0;
  while (!signal.aborted) {
    let rest = 0;
    try {
      const more = await work();
      failures = 0;
      if (!more) rest = idleMs;
    } catch (error) {
      onError(error);
      rest = Math.min(maxBackoffMs, backoffMs * 2 ** failures++);
    }
    // Aborting cuts the wait short, and the loop then ends.
    await wait(rest, undefined, { signal }).catch(() => {});
  }
}
