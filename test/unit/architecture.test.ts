import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SOURCE = path.resolve(import.meta.dirname, '../../src');

/** What each layer may import. Dependencies point inwards, towards the domain. */
const ALLOWED: Record<string, string[]> = {
  domain: ['domain'],
  application: ['domain', 'application', 'node:crypto', 'node:timers/promises'],
  'adapters/kafka': ['application', 'adapters/kafka', '@platformatic/kafka'],
  'adapters/metrics': ['adapters/metrics', 'prom-client', 'node:http'],
  'adapters/postgres': [
    'domain',
    'application',
    'adapters/postgres',
    'pg',
    'node:crypto',
    'node:fs/promises',
    'node:timers/promises',
  ],
  'adapters/http': [
    'domain',
    'application',
    'adapters/http',
    'zod',
    'node:crypto',
    'node:http',
    'fastify',
    'reflect-metadata',
    '@nestjs/common',
    '@nestjs/core',
    '@nestjs/platform-fastify',
  ],
};

function importsOf(file: string): string[] {
  const specifiers = [...readFileSync(file, 'utf8').matchAll(/(?:from|import)\s*\(?\s*'([^']+)'/g)];
  return specifiers.map(([, specifier]) => {
    if (!specifier?.startsWith('.')) return specifier as string;
    return path.relative(SOURCE, path.dirname(path.resolve(path.dirname(file), specifier)));
  });
}

describe('layers', () => {
  it.each(Object.entries(ALLOWED))('%s only imports what it may', (layer, allowed) => {
    const files = globSync(`${SOURCE}/${layer}/**/*.ts`);
    const forbidden = files.flatMap((file) =>
      importsOf(file)
        .filter((imported) => !allowed.includes(imported))
        .map((imported) => `${path.relative(SOURCE, file)} imports ${imported}`),
    );
    expect(files).not.toHaveLength(0);
    expect(forbidden).toEqual([]);
  });
});
