import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { call, customerWith, move, openAccount, transfer } from './client.ts';

const json = async (url: string, headers: Record<string, string> = {}) =>
  (await fetch(url, { headers })).json();
const admin = { authorization: `Basic ${btoa('admin:admin')}` };
const query = async (expression: string) => {
  const { data } = await json(`http://localhost:9090/api/v1/query?query=${encodeURIComponent(expression)}`);
  return data.result.map(({ value }: { value: [number, string] }) => Number(value[1]));
};

describe('observability', () => {
  it('collects metrics from the API and the monitor', async () => {
    await call('GET', '/accounts/not-an-id');
    await expect.poll(() => query('up'), { timeout: 20_000 }).toEqual([1, 1]);
    await expect
      .poll(() => query('sum(http_request_duration_seconds_count{route="/accounts/:id"})'), {
        timeout: 20_000,
      })
      .toEqual([expect.toSatisfy((count) => count > 0)]);
    await expect.poll(() => query('ledger_accounts_out_of_balance'), { timeout: 20_000 }).toEqual([0]);
  });

  it('has every alarm working in Grafana', async () => {
    const rules = async () => {
      const { data } = await json('http://localhost:3001/api/prometheus/grafana/api/v1/rules', admin);
      return data.groups.flatMap((group: { rules: { name: string; health: string }[] }) => group.rules);
    };
    await expect.poll(async () => (await rules()).length, { timeout: 30_000 }).toBe(5);
    await expect
      .poll(async () => (await rules()).filter(({ health }: { health: string }) => health !== 'ok'), {
        timeout: 30_000,
      })
      .toEqual([]);
  });

  it('follows one transfer through the logs of the API and the relay', async () => {
    const ana = await customerWith(100);
    const { requestId, body } = await transfer('Order 45', move(ana, await openAccount('Bruno'), 1));

    const messageAbout = async (service: string) => {
      const { stdout } = await promisify(execFile)(
        'docker',
        ['compose', 'logs', '--no-log-prefix', service],
        {
          maxBuffer: 100_000_000,
        },
      );
      const line = stdout.split('\n').find((line) => line.includes(`${requestId}`));
      return line && JSON.parse(line).message;
    };
    await expect
      .poll(() => messageAbout('api'))
      .toMatchObject({ requestId, method: 'POST', route: '/transfers', status: 201 });
    await expect
      .poll(() => messageAbout('relay'), { timeout: 20_000 })
      .toMatchObject({ requestId, type: 'TransferPosted', key: body.id });
  });
});
