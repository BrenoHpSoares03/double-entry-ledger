import { afterAll, describe } from 'vitest';
import { createPool } from '../../src/adapters/postgres/pool.ts';
import { appUrl } from '../database.ts';
import { httpSpecs } from '../specs/http.ts';
import { ledgerOn } from '../support.ts';

const pool = createPool(appUrl);
afterAll(() => pool.end());

describe('HTTP API on PostgreSQL', () => httpSpecs(ledgerOn(pool)));
