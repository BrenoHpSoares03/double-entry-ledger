import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { ApiMetrics } from '../../src/adapters/metrics/api-metrics.ts';
import { LedgerMetrics } from '../../src/adapters/metrics/ledger-metrics.ts';
import { serveMetrics } from '../../src/adapters/metrics/metrics-server.ts';

describe('metrics', () => {
  it('counts requests by route, and shows how the database connections are used', async () => {
    const metrics = new ApiMetrics({ totalCount: 5, idleCount: 2, waitingCount: 7 });
    metrics.requestAnswered({ method: 'POST', route: '/transfers', status: 201, seconds: 0.02 });
    metrics.accountsLocked(0.003);
    metrics.transactionRetried();

    const text = await metrics.registry.metrics();
    expect(text).toContain(
      'http_request_duration_seconds_count{method="POST",route="/transfers",status="201"} 1',
    );
    expect(text).toContain('ledger_account_lock_seconds_bucket{le="0.005"} 1');
    expect(text).toContain('ledger_transaction_retries_total 1');
    expect(text).toContain('ledger_database_connections{state="busy"} 3');
    expect(text).toContain('ledger_database_connections{state="idle"} 2');
    expect(text).toContain('ledger_database_connections{state="waiting"} 7');
  });

  it('serves what the monitor found, and nothing else', async () => {
    const metrics = new LedgerMetrics();
    metrics.booksChecked({ imbalance: [{ currency: 'BRL', amount: -5 }], accountsOutOfBalance: 1 });
    metrics.queuesChecked({
      eventsWaiting: 3,
      oldestEventSeconds: 1.5,
      transfersUnsealed: 4,
      oldestUnsealedSeconds: 2.5,
      blocks: 9,
    });
    const server = serveMetrics(metrics.registry, 0);
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const text = await (await fetch(`${url}/metrics`)).text();
    expect(text).toContain('ledger_imbalance{currency="BRL"} -5');
    expect(text).toContain('ledger_accounts_out_of_balance 1');
    expect(text).toContain('ledger_events_waiting 3');
    expect(text).toContain('ledger_oldest_waiting_event_seconds 1.5');
    expect(text).toContain('ledger_transfers_unsealed 4');
    expect(text).toContain('ledger_oldest_unsealed_transfer_seconds 2.5');
    expect(text).toContain('ledger_blocks 9');
    expect(text).toMatch(/ledger_checked_timestamp_seconds\{check="books"\} \d/);
    expect((await fetch(url)).status).toBe(404);
    server.close();
  });
});
