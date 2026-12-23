// Ports are interfaces, which do not exist at run time, so Nest finds their implementations by these names.
export const ACCOUNTS = Symbol('AccountRegistry');
export const READER = Symbol('LedgerReader');
export const TRANSACTIONS = Symbol('TransactionRunner');
export const READINESS = Symbol('ReadinessCheck');

/** Resolves when the ledger can serve requests, and rejects when it cannot. */
export type ReadinessCheck = () => Promise<unknown>;
