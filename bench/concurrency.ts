// Compares the two concurrency strategies. Usage: npm run bench:concurrency [seconds per run] [rounds]
import { randomInt, randomUUID } from 'node:crypto';
import { PostgresAccountRegistry } from '../src/adapters/postgres/account-registry.ts';
import { LockingTransactions } from '../src/adapters/postgres/locking-transactions.ts';
import { createPool } from '../src/adapters/postgres/pool.ts';
import { SerializableTransactions } from '../src/adapters/postgres/serializable-transactions.ts';
import { LedgerUnavailable, type TransactionRunner } from '../src/application/ports.ts';
import { createTransfer } from '../src/application/transfers.ts';
import { serverConfig } from '../src/config.ts';

const seconds = Number(process.argv[2] ?? 4);
const rounds = Number(process.argv[3] ?? 3);
const CLIENTS = 50;
const ACCOUNTS = 2_000;

const pool = createPool(serverConfig().databaseUrl, { max: 20, acquireTimeoutMs: 10_000 });
const registry = new PostgresAccountRegistry(pool);
const open = async () =>
  (await registry.openAccount({ name: 'Bench', currency: 'BRL', allowNegative: true })).id;

const accounts = await Promise.all(Array.from({ length: ACCOUNTS }, open));
const fees = await open();
const anyAccount = () => accounts[randomInt(ACCOUNTS)] as string;

const scenarios = {
  'spread over 2,000 accounts': () => {
    const from = anyAccount();
    let to = anyAccount();
    while (to === from) to = anyAccount();
    return [
      { accountId: from, amount: -100n },
      { accountId: to, amount: 100n },
    ];
  },
  'every transfer pays one fee account': () => [
    { accountId: anyAccount(), amount: -100n },
    { accountId: fees, amount: 100n },
  ],
};

let retries = 0;
const strategies: Record<string, TransactionRunner> = {
  locks: new LockingTransactions(pool),
  serializable: new SerializableTransactions(pool, { onRetry: () => retries++ }),
};

async function measure(
  transactions: TransactionRunner,
  entries: () => { accountId: string; amount: bigint }[],
) {
  retries = 0;
  let gaveUp = 0;
  const latencies: number[] = [];
  const started = performance.now();
  const client = async () => {
    while (performance.now() - started < seconds * 1_000) {
      const sent = performance.now();
      try {
        await createTransfer(transactions, {
          idempotencyKey: randomUUID(),
          description: 'Benchmark',
          entries: entries(),
        });
        latencies.push(performance.now() - sent);
      } catch (error) {
        if (!(error instanceof LedgerUnavailable)) throw error;
        gaveUp++;
      }
    }
  };
  await Promise.all(Array.from({ length: CLIENTS }, client));
  const elapsed = (performance.now() - started) / 1_000;
  latencies.sort((a, b) => a - b);
  const percentile = (share: number) => Math.round(latencies[Math.floor(latencies.length * share)] ?? 0);
  return {
    'transfers/s': Math.round(latencies.length / elapsed),
    'p50 ms': percentile(0.5),
    'p95 ms': percentile(0.95),
    'p99 ms': percentile(0.99),
    'retries per transfer': Number((retries / latencies.length).toFixed(2)),
    'gave up': gaveUp,
  };
}

const results = [];
for (let round = 1; round <= rounds; round++) {
  for (const [scenario, entries] of Object.entries(scenarios)) {
    for (const [strategy, transactions] of Object.entries(strategies)) {
      results.push({ scenario, strategy, round, ...(await measure(transactions, entries)) });
    }
  }
}
console.table(results);
await pool.end();
