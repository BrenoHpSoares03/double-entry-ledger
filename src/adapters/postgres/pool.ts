import pg from 'pg';

export type Pool = pg.Pool;
export type Client = pg.PoolClient;

export type PoolLimits = {
  max: number;
  /** How long a request may wait for a free connection. */
  acquireTimeoutMs: number;
  lockTimeoutMs: number;
  statementTimeoutMs: number;
};

const DEFAULTS: PoolLimits = {
  max: 20,
  acquireTimeoutMs: 2_000,
  lockTimeoutMs: 3_000,
  statementTimeoutMs: 5_000,
};

export function createPool(connectionString: string, limits: Partial<PoolLimits> = {}): Pool {
  const { max, acquireTimeoutMs, lockTimeoutMs, statementTimeoutMs } = { ...DEFAULTS, ...limits };
  return new pg.Pool({
    connectionString,
    max,
    connectionTimeoutMillis: acquireTimeoutMs,
    lock_timeout: lockTimeoutMs,
    statement_timeout: statementTimeoutMs,
    idle_in_transaction_session_timeout: 10_000,
  });
}

export async function withTransaction<T>(
  pool: Pool,
  work: (client: Client) => Promise<T>,
  begin: 'BEGIN' | 'BEGIN ISOLATION LEVEL SERIALIZABLE' = 'BEGIN',
): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  // Without a listener, a connection lost between two queries would crash the process.
  const onError = (error: Error) => {
    broken = error;
  };
  client.on('error', onError);
  try {
    await client.query(begin);
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    // A query on a lost connection fails with a generic error; the loss itself says what happened.
    const cause = broken ?? error;
    // If even the rollback fails, drop the connection instead of returning it to the pool.
    await client.query('ROLLBACK').catch(onError);
    throw cause;
  } finally {
    client.off('error', onError);
    client.release(broken);
  }
}
