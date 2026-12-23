import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import type { EventMessage } from '../../src/application/events.ts';
import type { Outbox } from '../../src/application/ports.ts';
import { reverseTransfer } from '../../src/application/transfers.ts';
import { fundedAccount, type Ledger, pay } from '../support.ts';

/** Takes everything that is waiting. */
export async function drain(outbox: Outbox): Promise<EventMessage[]> {
  const events: EventMessage[] = [];
  while (
    (await outbox.deliver(500, async (batch) => {
      events.push(...batch);
    })) > 0
  );
  return events;
}

/** How events must reach the outbox and leave it, whatever stores them. */
export function outboxSpecs(ledger: Ledger, outbox: Outbox): void {
  const { transactions } = ledger;

  it('announces a transfer with everything a consumer needs', async () => {
    const ana = await fundedAccount(ledger, 100n);
    const bruno = await fundedAccount(ledger, 0n);
    const { transfer } = await pay(transactions, { from: ana, to: bruno, amount: 30n });

    const event = (await drain(outbox)).find(({ key }) => key === transfer.id);
    expect(event).toEqual({
      id: expect.any(String),
      type: 'TransferPosted',
      key: transfer.id,
      payload: {
        id: event?.id,
        type: 'TransferPosted',
        version: 1,
        occurredAt: transfer.createdAt.toISOString(),
        data: {
          transferId: transfer.id,
          description: 'Payment',
          reversesId: null,
          currency: 'BRL',
          entries: [
            { accountId: ana, amount: '-30' },
            { accountId: bruno, amount: '30' },
          ],
        },
      },
    });
  });

  it('announces a repeated request and a repeated reversal only once', async () => {
    const ana = await fundedAccount(ledger, 100n);
    const bruno = await fundedAccount(ledger, 0n);
    const key = randomUUID();
    const { transfer } = await pay(transactions, { from: ana, to: bruno, amount: 30n, key });
    await pay(transactions, { from: ana, to: bruno, amount: 30n, key });
    const reversal = await reverseTransfer(transactions, transfer.id);
    await reverseTransfer(transactions, transfer.id);

    const keys = (await drain(outbox)).map((event) => event.key);
    expect(keys.filter((id) => id === transfer.id)).toHaveLength(1);
    expect(keys.filter((id) => id === reversal.transfer.id)).toHaveLength(1);
  });

  it('announces nothing when a transfer is refused', async () => {
    const ana = await fundedAccount(ledger, 1n);
    const bruno = await fundedAccount(ledger, 0n);
    await drain(outbox);

    await expect(pay(transactions, { from: ana, to: bruno, amount: 2n })).rejects.toThrow();

    const mentioned = JSON.stringify((await drain(outbox)).map((event) => event.payload));
    expect(mentioned).not.toContain(ana);
  });

  it('hands over the same event again when publishing it failed', async () => {
    const ana = await fundedAccount(ledger, 1n);
    const bruno = await fundedAccount(ledger, 0n);
    await drain(outbox);
    const { transfer } = await pay(transactions, { from: ana, to: bruno, amount: 1n });

    const attempted: EventMessage[] = [];
    const failing = outbox.deliver(500, async (batch) => {
      attempted.push(...batch);
      throw new Error('Kafka is down');
    });
    await expect(failing).rejects.toThrow('Kafka is down');

    const byKey = ({ key }: EventMessage) => key === transfer.id;
    expect((await drain(outbox)).find(byKey)).toEqual(attempted.find(byKey));
    expect((await drain(outbox)).some(byKey)).toBe(false);
  });
}
