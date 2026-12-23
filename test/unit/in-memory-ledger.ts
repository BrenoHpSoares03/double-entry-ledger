import { randomUUID } from 'node:crypto';
import type { Block } from '../../src/application/chain.ts';
import type { EventMessage } from '../../src/application/events.ts';
import type {
  AccountRegistry,
  ChainReader,
  ChainTransaction,
  ChainWriter,
  Claim,
  LedgerReader,
  LedgerTransaction,
  NewAccount,
  Outbox,
  Statement,
  TransactionRunner,
} from '../../src/application/ports.ts';
import type { Account } from '../../src/domain/account.ts';
import { Money } from '../../src/domain/money.ts';
import type { Entry, Transfer } from '../../src/domain/transfer.ts';

type StoredTransfer = Transfer & { key: string | null; requestHash: string | null };
type State = {
  accounts: Map<string, Account>;
  transfers: Map<string, StoredTransfer>;
  events: EventMessage[];
  unsealed: string[];
  blocks: { block: Block; transferIds: string[] }[];
};

/**
 * The ledger's ports without a database. It runs one transaction at a time on a copy of the data, and keeps
 * the copy only if the work succeeds. The specs in test/specs hold it to the same behaviour as PostgreSQL.
 */
export class InMemoryLedger
  implements AccountRegistry, LedgerReader, TransactionRunner, Outbox, ChainWriter, ChainReader
{
  #state: State = { accounts: new Map(), transfers: new Map(), events: [], unsealed: [], blocks: [] };
  #last: Promise<unknown> = Promise.resolve();

  async openAccount({ name, currency, allowNegative }: NewAccount): Promise<Account> {
    const account = {
      id: randomUUID(),
      name,
      allowNegative,
      balance: new Money(0n, currency),
      createdAt: new Date(),
    };
    this.#state.accounts.set(account.id, account);
    return account;
  }

  async findAccount(id: string): Promise<Account | undefined> {
    return this.#state.accounts.get(id);
  }

  async findTransfer(id: string): Promise<Transfer | undefined> {
    return withoutKey(this.#state.transfers.get(id));
  }

  async readStatement(accountId: string, page: { limit: number; before?: bigint }): Promise<Statement> {
    const entries = [...this.#state.transfers.values()]
      .flatMap(({ id, description, createdAt, entries }) =>
        entries.map((entry) => ({ ...entry, transferId: id, description, createdAt })),
      )
      .map(({ accountId, ...entry }, i) => ({ accountId, line: { id: BigInt(i + 1), ...entry } }))
      .filter((entry) => entry.accountId === accountId)
      .map(({ line }) => line)
      .filter(({ id }) => page.before === undefined || id < page.before);
    return { entries: entries.toReversed().slice(0, page.limit) };
  }

  async deliver(limit: number, send: (events: EventMessage[]) => Promise<void>): Promise<number> {
    const batch = this.#state.events.slice(0, limit);
    if (batch.length === 0) return 0;
    await send(batch);
    this.#state.events = this.#state.events.filter((event) => !batch.includes(event));
    return batch.length;
  }

  async readBlocks(afterHeight: number, limit: number): Promise<{ block: Block; transfers: Transfer[] }[]> {
    return this.#state.blocks.slice(afterHeight, afterHeight + limit).map(({ block, transferIds }) => ({
      block,
      transfers: transferIds.map((id) => withoutKey(this.#state.transfers.get(id)) as Transfer),
    }));
  }

  async countUnsealed(): Promise<{ waiting: number; missing: number }> {
    return { waiting: this.#state.unsealed.length, missing: 0 };
  }

  run<T>(work: (transaction: LedgerTransaction) => Promise<T>): Promise<T> {
    return this.#inTurn(work);
  }

  extend<T>(work: (transaction: ChainTransaction) => Promise<T>): Promise<T> {
    return this.#inTurn(work);
  }

  #inTurn<T>(work: (transaction: InMemoryTransaction) => Promise<T>): Promise<T> {
    const result = this.#last.then(async () => {
      const copy = {
        accounts: new Map(this.#state.accounts),
        transfers: new Map(this.#state.transfers),
        events: [...this.#state.events],
        unsealed: [...this.#state.unsealed],
        blocks: [...this.#state.blocks],
      };
      const answer = await work(new InMemoryTransaction(copy));
      this.#state = copy;
      return answer;
    });
    this.#last = result.catch(() => {});
    return result;
  }
}

class InMemoryTransaction implements LedgerTransaction, ChainTransaction {
  readonly #state: State;

  constructor(state: State) {
    this.#state = state;
  }

  async claimKey(key: string, requestHash: string, description: string): Promise<Claim> {
    return this.#claim((transfer) => transfer.key === key, {
      key,
      requestHash,
      description,
      reversesId: null,
    });
  }

  async claimReversal(originalId: string, description: string): Promise<Claim> {
    return this.#claim((transfer) => transfer.reversesId === originalId, {
      key: null,
      requestHash: null,
      description,
      reversesId: originalId,
    });
  }

  async accountsForUpdate(ids: string[]): Promise<Map<string, Account>> {
    return new Map([...this.#state.accounts].filter(([id]) => ids.includes(id)));
  }

  async record(transferId: string, entries: Entry[], balances: Map<string, Money>): Promise<void> {
    const transfer = this.#state.transfers.get(transferId) as StoredTransfer;
    this.#state.transfers.set(transferId, { ...transfer, entries });
    for (const [id, balance] of balances) {
      this.#state.accounts.set(id, { ...(this.#state.accounts.get(id) as Account), balance });
    }
  }

  async findTransfer(id: string): Promise<Transfer | undefined> {
    return withoutKey(this.#state.transfers.get(id));
  }

  async enqueue(event: EventMessage): Promise<void> {
    this.#state.events.push(event);
  }

  async takeUnsealed(limit: number): Promise<Transfer[]> {
    const ids = this.#state.unsealed.splice(0, limit);
    return ids.map((id) => withoutKey(this.#state.transfers.get(id)) as Transfer);
  }

  async lastBlock(): Promise<Block | undefined> {
    return this.#state.blocks.at(-1)?.block;
  }

  async append(block: Block, transferIds: string[]): Promise<void> {
    this.#state.blocks.push({ block, transferIds });
  }

  #claim(
    isSame: (transfer: StoredTransfer) => boolean,
    fields: Pick<StoredTransfer, 'key' | 'requestHash' | 'description' | 'reversesId'>,
  ): Claim {
    const found = [...this.#state.transfers.values()].find(isSame);
    if (found) return { claimed: false, transferId: found.id, requestHash: found.requestHash };
    const id = randomUUID();
    const createdAt = new Date();
    this.#state.transfers.set(id, { id, ...fields, entries: [], createdAt });
    this.#state.unsealed.push(id);
    return { claimed: true, transferId: id, createdAt };
  }
}

function withoutKey(stored: StoredTransfer | undefined): Transfer | undefined {
  if (!stored) return undefined;
  const { key: _key, requestHash: _hash, ...transfer } = stored;
  return transfer;
}
