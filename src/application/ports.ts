import type { Account, AccountState } from '../domain/account.ts';
import type { Money } from '../domain/money.ts';
import type { Entry, Transfer } from '../domain/transfer.ts';
import type { Block } from './chain.ts';
import type { EventMessage } from './events.ts';

export type NewAccount = { name: string; currency: string; allowNegative: boolean };

export type Statement = {
  entries: { id: bigint; transferId: string; description: string; amount: bigint; createdAt: Date }[];
};

/** Everything that only reads. It cannot move money. */
export interface LedgerReader {
  findAccount(id: string): Promise<Account | undefined>;
  findTransfer(id: string): Promise<Transfer | undefined>;
  /** Newest first. Pass the last id of a page as `before` to read the next one. */
  readStatement(accountId: string, page: { limit: number; before?: bigint | undefined }): Promise<Statement>;
}

export interface AccountRegistry {
  openAccount(account: NewAccount): Promise<Account>;
}

/** Either this caller now owns the transfer id, or someone already recorded that transfer. */
export type Claim =
  | { claimed: true; transferId: string; createdAt: Date }
  | { claimed: false; transferId: string; requestHash: string | null };

/** The steps of one atomic unit of work. */
export interface LedgerTransaction {
  /** A second caller with the same key waits here until the first one commits or fails. */
  claimKey(key: string, requestHash: string, description: string): Promise<Claim>;
  claimReversal(originalId: string, description: string): Promise<Claim>;
  /**
   * The balances returned cannot be changed by anyone else until the transaction ends. An account that may go
   * negative can come with only part of its balance, because no rule depends on the whole.
   */
  accountsForUpdate(ids: string[]): Promise<Map<string, AccountState>>;
  record(transferId: string, entries: Entry[], balances: Map<string, Money>): Promise<void>;
  findTransfer(id: string): Promise<Transfer | undefined>;
  /** The event leaves only if the transaction commits. */
  enqueue(event: EventMessage): Promise<void>;
}

export interface TransactionRunner {
  /** Commits when `work` resolves. If it throws, nothing it wrote remains. */
  run<T>(work: (transaction: LedgerTransaction) => Promise<T>): Promise<T>;
}

/** Events that are committed and still waiting to be published. */
export interface Outbox {
  /**
   * Hands over up to `limit` events, and marks them as published once `send` resolves. If `send` rejects, or the
   * process dies before the mark, they are handed over again. Events are never lost, but they can repeat.
   */
  deliver(limit: number, send: (events: EventMessage[]) => Promise<void>): Promise<number>;
}

export interface EventPublisher {
  publish(events: EventMessage[]): Promise<void>;
}

/** The steps of adding one block. */
export interface ChainTransaction {
  /** Oldest first. They leave the queue only if the transaction commits. */
  takeUnsealed(limit: number): Promise<Transfer[]>;
  lastBlock(): Promise<Block | undefined>;
  append(block: Block, transferIds: string[]): Promise<void>;
  enqueue(event: EventMessage): Promise<void>;
}

export interface ChainWriter {
  /** Runs one `work` at a time, across every process. */
  extend<T>(work: (transaction: ChainTransaction) => Promise<T>): Promise<T>;
}

export interface ChainReader {
  /** In order of height, with the transfers of each block in the order they were sealed. */
  readBlocks(afterHeight: number, limit: number): Promise<{ block: Block; transfers: Transfer[] }[]>;
  /** `missing` counts the transfers that are neither in a block nor waiting for one. */
  countUnsealed(): Promise<{ waiting: number; missing: number }>;
}

/** The copy of the block hashes that is kept outside the database. */
export interface PublishedBlocks {
  hashesByHeight(): Promise<Map<number, string>>;
}

/** The ledger could not answer in time. Repeating the request with the same key is safe. */
export class LedgerUnavailable extends Error {
  constructor(cause: unknown) {
    super('The ledger is temporarily unavailable', { cause });
    this.name = 'LedgerUnavailable';
  }
}
