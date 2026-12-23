import { describe } from 'vitest';
import { transferSpecs } from '../specs/transfers.ts';
import { InMemoryLedger } from './in-memory-ledger.ts';

const ledger = new InMemoryLedger();
describe('transfer use cases', () =>
  transferSpecs({ accounts: ledger, reader: ledger, transactions: ledger }));
