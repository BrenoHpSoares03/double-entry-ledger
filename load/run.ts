// Loads the running system, stops Kafka for a while, and then checks every cent and every event.
// Usage: npm run load [transfers] [clients] [seconds without Kafka]
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { verify } from './verify.ts';

const [transfers = '100000', clients = '200', outageSeconds = '60'] = process.argv.slice(2);

async function compose(...args: string[]): Promise<number> {
  const [code] = await once(spawn('docker', ['compose', ...args], { stdio: 'inherit' }), 'exit');
  return code;
}

const payments = compose(
  'run',
  '--rm',
  `--env=TRANSFERS=${transfers}`,
  `--env=CLIENTS=${clients}`,
  'k6',
  'run',
  '--quiet',
  '/load/transfers.js',
);
await wait(20_000);
await compose('stop', 'kafka');
await wait(Number(outageSeconds) * 1_000);
await compose('up', '--detach', '--no-recreate', '--wait', 'kafka');

const thresholdsMissed = (await payments) !== 0;
const correct = await verify();
process.exitCode = correct && !thresholdsMissed ? 0 : 1;
