import { z } from 'zod';

/** Migrations run as the owner of the tables. The API's own user cannot change them. */
export function migrationConfig() {
  const { MIGRATION_DATABASE_URL } = z.object({ MIGRATION_DATABASE_URL: z.url() }).parse(process.env);
  return { databaseUrl: MIGRATION_DATABASE_URL };
}
