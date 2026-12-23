import type { EventMessage } from '../../application/events.ts';
import type { Outbox } from '../../application/ports.ts';
import { type Client, type Pool, withTransaction } from './pool.ts';
import { reportingOutages } from './unavailable.ts';

export async function insertEvent(client: Client, { id, type, key, payload }: EventMessage): Promise<void> {
  await client.query({
    name: 'insert-event',
    text: 'INSERT INTO outbox (event_id, type, key, payload) VALUES ($1, $2, $3, $4)',
    values: [id, type, key, payload],
  });
}

export class PostgresOutbox implements Outbox {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  /**
   * Looks for unpublished rows instead of ids above the last one seen. Ids are handed out before commit, so a
   * lower id can appear after a higher one, and a relay that remembers the last id would skip it for good.
   */
  deliver(limit: number, send: (events: EventMessage[]) => Promise<void>): Promise<number> {
    return reportingOutages(() =>
      withTransaction(this.#pool, async (client) => {
        const { rows } = await client.query<EventMessage & { position: string }>(
          `SELECT id AS position, event_id AS id, type, key, payload FROM outbox
           WHERE published_at IS NULL ORDER BY outbox.id LIMIT $1 FOR UPDATE SKIP LOCKED`,
          [limit],
        );
        if (rows.length === 0) return 0;

        await send(rows.map(({ id, type, key, payload }) => ({ id, type, key, payload })));
        await client.query('UPDATE outbox SET published_at = now() WHERE id = ANY ($1::bigint[])', [
          rows.map((row) => row.position),
        ]);
        return rows.length;
      }),
    );
  }
}
