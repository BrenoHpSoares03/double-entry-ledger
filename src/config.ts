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

const brokers = z
  .string()
  .min(1)
  .transform((list) => list.split(','));

export function relayConfig() {
  const { RELAY_DATABASE_URL, KAFKA_BROKERS } = z
    .object({ RELAY_DATABASE_URL: z.url(), KAFKA_BROKERS: brokers })
    .parse(process.env);
  return { databaseUrl: RELAY_DATABASE_URL, brokers: KAFKA_BROKERS };
}

export function sealerConfig() {
  const { SEALER_DATABASE_URL } = z.object({ SEALER_DATABASE_URL: z.url() }).parse(process.env);
  return { databaseUrl: SEALER_DATABASE_URL };
}

/** The sealer's user can read the whole chain, and cannot change what is already in it. */
export function verifyConfig() {
  const { SEALER_DATABASE_URL, KAFKA_BROKERS } = z
    .object({ SEALER_DATABASE_URL: z.url(), KAFKA_BROKERS: brokers.optional() })
    .parse(process.env);
  return { databaseUrl: SEALER_DATABASE_URL, brokers: KAFKA_BROKERS };
}
