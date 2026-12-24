import pg from 'pg';

export type Pool = pg.Pool;
export type Client = pg.PoolClient;

export type PoolOptions = {
  /** The authority that signed the server's certificate. With it, the connection must be encrypted. */
  ca?: string | undefined;
  max: number;
  /** How long a request may wait for a free connection. */
  acquireTimeoutMs: number;
  lockTimeoutMs: number;
  statementTimeoutMs: number;
};

const DEFAULTS = {
  max: 20,
  acquireTimeoutMs: 2_000,
  lockTimeoutMs: 3_000,
  statementTimeoutMs: 5_000,
};

/** What the pg driver says when a query runs into `query_timeout`. */
export const NO_ANSWER = 'Query read timeout';

export function createPool(connectionString: string, options: Partial<PoolOptions> = {}): Pool {
  const { ca, max, acquireTimeoutMs, lockTimeoutMs, statementTimeoutMs }: PoolOptions = {
    ...DEFAULTS,
    ...options,
  };
  return new pg.Pool({
    connectionString,
    ...(ca && { ssl: { ca } }),
    max,
    connectionTimeoutMillis: acquireTimeoutMs,
    lock_timeout: lockTimeoutMs,
    statement_timeout: statementTimeoutMs,
    // A server that vanished cannot cancel anything, so the client also stops waiting. Zero means no limit in both.
    query_timeout: statementTimeoutMs && statementTimeoutMs + 1_000,
    keepAlive: true,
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
    // The query may still be running, so nothing else can use this connection.
    if ((error as Error).message === NO_ANSWER) broken = error as Error;
    // If even the rollback fails, drop the connection instead of returning it to the pool.
    if (!broken) await client.query('ROLLBACK').catch(onError);
    throw cause;
  } finally {
    client.off('error', onError);
    client.release(broken);
  }
}
