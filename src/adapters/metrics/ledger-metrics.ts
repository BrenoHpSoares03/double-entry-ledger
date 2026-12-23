import { Gauge, Registry } from 'prom-client';

type Books = { imbalance: { currency: string; amount: number }[]; accountsOutOfBalance: number };
type Queues = {
  eventsWaiting: number;
  oldestEventSeconds: number;
  transfersUnsealed: number;
  oldestUnsealedSeconds: number;
  blocks: number;
};

/** What the monitor finds in the database. */
export class LedgerMetrics {
  readonly registry = new Registry();
  readonly #imbalance = this.#gauge('ledger_imbalance', 'Sum of all balances, which must be zero', [
    'currency',
  ]);
  readonly #outOfBalance = this.#gauge(
    'ledger_accounts_out_of_balance',
    'Accounts whose balance is not the sum of their entries',
  );
  readonly #events = this.#gauge('ledger_events_waiting', 'Events not published to Kafka yet');
  readonly #eventAge = this.#gauge('ledger_oldest_waiting_event_seconds', 'Age of the oldest waiting event');
  readonly #unsealed = this.#gauge('ledger_transfers_unsealed', 'Transfers that are not in a block yet');
  readonly #unsealedAge = this.#gauge(
    'ledger_oldest_unsealed_transfer_seconds',
    'Age of the oldest transfer that is not in a block',
  );
  readonly #blocks = this.#gauge('ledger_blocks', 'Blocks in the chain');
  readonly #checked = this.#gauge('ledger_checked_timestamp_seconds', 'When a check last succeeded', [
    'check',
  ]);

  booksChecked({ imbalance, accountsOutOfBalance }: Books): void {
    for (const { currency, amount } of imbalance) this.#imbalance.set({ currency }, amount);
    this.#outOfBalance.set(accountsOutOfBalance);
    this.#checked.setToCurrentTime({ check: 'books' });
  }

  queuesChecked(queues: Queues): void {
    this.#events.set(queues.eventsWaiting);
    this.#eventAge.set(queues.oldestEventSeconds);
    this.#unsealed.set(queues.transfersUnsealed);
    this.#unsealedAge.set(queues.oldestUnsealedSeconds);
    this.#blocks.set(queues.blocks);
    this.#checked.setToCurrentTime({ check: 'queues' });
  }

  #gauge(name: string, help: string, labelNames: string[] = []): Gauge {
    return new Gauge({ name, help, labelNames, registers: [this.registry] });
  }
}
