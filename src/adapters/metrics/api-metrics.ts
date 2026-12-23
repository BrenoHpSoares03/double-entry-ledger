import { Counter, collectDefaultMetrics, Gauge, Histogram, Registry } from 'prom-client';

type PoolUsage = { totalCount: number; idleCount: number; waitingCount: number };

/** What the API knows about itself. */
export class ApiMetrics {
  readonly registry = new Registry();
  readonly #requests = new Histogram({
    name: 'http_request_duration_seconds',
    help: 'Time to answer a request',
    labelNames: ['method', 'route', 'status'],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [this.registry],
  });
  readonly #locks = new Histogram({
    name: 'ledger_account_lock_seconds',
    help: 'Time a transfer took to lock its accounts, including the wait for rivals',
    buckets: [0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 3],
    registers: [this.registry],
  });
  readonly #retries = new Counter({
    name: 'ledger_transaction_retries_total',
    help: 'Serializable transactions that ran again after a conflict',
    registers: [this.registry],
  });

  constructor(pool: PoolUsage) {
    collectDefaultMetrics({ register: this.registry });
    new Gauge({
      name: 'ledger_database_connections',
      help: 'Connections in use or idle, and requests waiting for one',
      labelNames: ['state'],
      registers: [this.registry],
      collect() {
        this.set({ state: 'busy' }, pool.totalCount - pool.idleCount);
        this.set({ state: 'idle' }, pool.idleCount);
        this.set({ state: 'waiting' }, pool.waitingCount);
      },
    });
  }

  /** `route` is the pattern, such as /accounts/:id. Real paths would create one series per account. */
  requestAnswered({ method, route, status, seconds }: RequestSummary): void {
    this.#requests.observe({ method, route, status }, seconds);
  }

  accountsLocked = (seconds: number): void => this.#locks.observe(seconds);

  transactionRetried = (): void => this.#retries.inc();
}

type RequestSummary = { method: string; route: string; status: number; seconds: number };
