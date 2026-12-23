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
