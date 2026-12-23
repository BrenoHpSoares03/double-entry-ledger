import { afterAll, describe } from 'vitest';
import { createPool } from '../../src/adapters/postgres/pool.ts';
import { SerializableTransactions } from '../../src/adapters/postgres/serializable-transactions.ts';
import { appUrl } from '../database.ts';
import { transferSpecs } from '../specs/transfers.ts';
import { ledgerOn } from '../support.ts';

const pool = createPool(appUrl);
afterAll(() => pool.end());

describe('transfers with account locks', () => transferSpecs(ledgerOn(pool)));
describe('transfers with serializable isolation', () =>
  transferSpecs(ledgerOn(pool, new SerializableTransactions(pool))));
