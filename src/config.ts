import { z } from 'zod';

// Every process reads only the settings it needs, and refuses to start without them.
const read = <Shape extends z.ZodRawShape>(shape: Shape) => z.object(shape).parse(process.env);

const databaseCa = { DATABASE_CA: z.string().optional() };
const metricsPort = { METRICS_PORT: z.coerce.number().int().positive().default(9464) };
const kafka = {
  KAFKA_BROKERS: z.string().min(1),
  KAFKA_TLS: z.enum(['true', 'false']).default('false'),
};

export function serverConfig() {
  const env = read({
    ...databaseCa,
    ...metricsPort,
    DATABASE_URL: z.url(),
    PORT: z.coerce.number().int().positive().default(3000),
    CONCURRENCY: z.enum(['locking', 'serializable']).default('locking'),
  });
  return {
    databaseUrl: env.DATABASE_URL,
    databaseCa: env.DATABASE_CA,
    port: env.PORT,
    metricsPort: env.METRICS_PORT,
    concurrency: env.CONCURRENCY,
  };
}

/** Migrations run as the owner of the tables. The API's own user cannot change them. */
export function migrationConfig() {
  const env = read({
    ...databaseCa,
    MIGRATION_DATABASE_URL: z.url(),
    ROLE_PASSWORDS: z
      .string()
      .default('{}')
      .transform((text) => JSON.parse(text))
      .pipe(z.record(z.string(), z.string().min(1))),
  });
  return {
    databaseUrl: env.MIGRATION_DATABASE_URL,
    databaseCa: env.DATABASE_CA,
    passwords: env.ROLE_PASSWORDS,
  };
}

export function relayConfig() {
  const env = read({ ...databaseCa, ...kafka, RELAY_DATABASE_URL: z.url() });
  return { databaseUrl: env.RELAY_DATABASE_URL, databaseCa: env.DATABASE_CA, kafka: kafkaFrom(env) };
}

export function sealerConfig() {
  const env = read({ ...databaseCa, SEALER_DATABASE_URL: z.url() });
  return { databaseUrl: env.SEALER_DATABASE_URL, databaseCa: env.DATABASE_CA };
}

export function monitorConfig() {
  const env = read({ ...databaseCa, ...metricsPort, MONITOR_DATABASE_URL: z.url() });
  return {
    databaseUrl: env.MONITOR_DATABASE_URL,
    databaseCa: env.DATABASE_CA,
    metricsPort: env.METRICS_PORT,
  };
}

/** The sealer's user can read the whole chain, and cannot change what is already in it. */
export function verifyConfig() {
  return { ...sealerConfig(), kafka: process.env.KAFKA_BROKERS ? kafkaFrom(read(kafka)) : undefined };
}

function kafkaFrom(env: { KAFKA_BROKERS: string; KAFKA_TLS: 'true' | 'false' }) {
  return { brokers: env.KAFKA_BROKERS.split(','), tls: env.KAFKA_TLS === 'true' };
}
