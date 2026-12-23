import { afterAll, describe } from 'vitest';
import { createPool } from '../../src/adapters/postgres/pool.ts';
import { appUrl } from '../database.ts';
import { transferSpecs } from '../specs/transfers.ts';
import { ledgerOn } from '../support.ts';

const pool = createPool(appUrl);
afterAll(() => pool.end());

describe('transfers in PostgreSQL', () => transferSpecs(ledgerOn(pool)));
