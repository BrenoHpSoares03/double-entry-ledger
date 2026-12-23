import { describe, expect, it } from 'vitest';
import type { EventMessage } from '../../src/application/events.ts';
import { keepWorking } from '../../src/application/loop.ts';
import { outboxSpecs } from '../specs/outbox.ts';
import { fundedAccount, pay } from '../support.ts';
import { InMemoryLedger } from './in-memory-ledger.ts';

function newLedger() {
  const memory = new InMemoryLedger();
  return { memory, ledger: { accounts: memory, reader: memory, transactions: memory } };
}

describe('outbox', () => {
  const { memory, ledger } = newLedger();
  outboxSpecs(ledger, memory);
});

describe('a loop that keeps working', () => {
  const options = { idleMs: 1, backoffMs: 1, maxBackoffMs: 4 };

  it('publishes everything, in batches, and survives failures on the way', async () => {
    const { memory, ledger } = newLedger();
    const ana = await fundedAccount(ledger, 100n);
    const bruno = await fundedAccount(ledger, 0n);
    for (let i = 0; i < 6; i++) await pay(memory, { from: ana, to: bruno, amount: 1n });

    const stop = new AbortController();
    const published: EventMessage[] = [];
    const errors: unknown[] = [];
    let calls = 0;
    const publish = async (events: EventMessage[]) => {
      calls++;
      if (calls === 2 || calls === 3) throw new Error(`Failure ${calls}`);
      expect(events.length).toBeLessThanOrEqual(2);
      published.push(...events);
      if (published.length === 7) stop.abort();
    };
    await keepWorking(async () => (await memory.deliver(2, publish)) === 2, stop.signal, {
      ...options,
      onError: (error) => errors.push(error),
    });

    expect(new Set(published.map(({ id }) => id)).size).toBe(7);
    expect(errors).toHaveLength(2);
  });

  it('stops at once while it rests', async () => {
    const stop = new AbortController();
    const loop = keepWorking(async () => false, stop.signal, {
      ...options,
      idleMs: 60_000,
      onError: () => {},
    });
    setTimeout(() => stop.abort(), 10);
    await expect(loop).resolves.toBeUndefined();
  });
});
