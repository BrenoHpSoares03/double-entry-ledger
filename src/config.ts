import { z } from 'zod';

export function serverConfig() {
  const { DATABASE_URL, PORT, CONCURRENCY } = z
    .object({
      DATABASE_URL: z.url(),
      PORT: z.coerce.number().int().positive().default(3000),
      CONCURRENCY: z.enum(['locking', 'serializable']).default('locking'),
    })
    .parse(process.env);
  return { databaseUrl: DATABASE_URL, port: PORT, concurrency: CONCURRENCY };
}

/** Migrations run as the owner of the tables. The API's own user cannot change them. */
export function migrationConfig() {
  const { MIGRATION_DATABASE_URL } = z.object({ MIGRATION_DATABASE_URL: z.url() }).parse(process.env);
  return { databaseUrl: MIGRATION_DATABASE_URL };
}

export function relayConfig() {
  const { RELAY_DATABASE_URL, KAFKA_BROKERS, KAFKA_TOPIC } = z
    .object({
      RELAY_DATABASE_URL: z.url(),
      KAFKA_BROKERS: z.string().min(1),
      KAFKA_TOPIC: z.string().min(1).default('ledger.transfers'),
    })
    .parse(process.env);
  return { databaseUrl: RELAY_DATABASE_URL, brokers: KAFKA_BROKERS.split(','), topic: KAFKA_TOPIC };
}
