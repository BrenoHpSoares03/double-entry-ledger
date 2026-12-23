// Runs inside k6. Customers pay each other, and every payment also pays one fee account.
// By default each client sends its next payment as soon as it gets an answer, which finds the limit of the system.
// With RATE, payments arrive at a steady number per second instead, however long the answers take.

import { check, fail, sleep } from 'k6';
import exec from 'k6/execution';
import http from 'k6/http';

const API = __ENV.API_URL;
const CLIENTS = Number(__ENV.CLIENTS);
const CUSTOMERS = 1000;
const FUNDS = 1_000_000_000_000;

const TRANSFERS = Number(__ENV.TRANSFERS);
const RATE = Number(__ENV.RATE || 0);

const asFastAsPossible = {
  executor: 'shared-iterations',
  vus: CLIENTS,
  iterations: TRANSFERS,
  maxDuration: '1h',
};
const steady = {
  executor: 'constant-arrival-rate',
  rate: RATE,
  duration: `${Math.ceil(TRANSFERS / RATE)}s`,
  preAllocatedVUs: CLIENTS,
};

export const options = {
  scenarios: { payments: RATE ? steady : asFastAsPossible },
  setupTimeout: '2m',
  summaryTrendStats: ['med', 'p(95)', 'p(99)', 'max'],
  thresholds: {
    checks: ['rate==1'],
    'http_req_duration{name:transfer}': ['p(95)<100'],
    dropped_iterations: ['count==0'],
  },
};

const post = (path, body, params = {}) =>
  http.post(`${API}${path}`, JSON.stringify(body), {
    ...params,
    headers: { 'content-type': 'application/json', ...params.headers },
  });

function openAccount(name, allowNegative = false) {
  const response = post('/accounts', { name, currency: 'BRL', allowNegative });
  if (response.status !== 201) fail(`Could not open an account: ${response.status} ${response.body}`);
  return response.json('id');
}

export function setup() {
  const run = `${Date.now()}`;
  const bank = openAccount('Bank', true);
  const fees = openAccount('Fees', true);
  const customers = Array.from({ length: CUSTOMERS }, (_, i) => openAccount(`Customer ${i}`));
  // A transfer has at most 100 entries, and one of them is the bank's.
  for (let i = 0; i < CUSTOMERS; i += 99) {
    const funded = customers.slice(i, i + 99);
    const entries = [
      { accountId: bank, amount: `${-FUNDS * funded.length}` },
      ...funded.map((accountId) => ({ accountId, amount: `${FUNDS}` })),
    ];
    const headers = { 'idempotency-key': `${run}-funds-${i}` };
    const response = post('/transfers', { description: 'Funds', entries }, { headers });
    if (response.status !== 201) fail(`Could not fund the customers: ${response.status} ${response.body}`);
  }
  return { run, fees, customers };
}

export default function pay({ run, fees, customers }) {
  const from = Math.floor(Math.random() * CUSTOMERS);
  const to = (from + 1 + Math.floor(Math.random() * (CUSTOMERS - 1))) % CUSTOMERS;
  const body = {
    description: 'Payment',
    entries: [
      { accountId: customers[from], amount: '-10000' },
      { accountId: customers[to], amount: '9800' },
      { accountId: fees, amount: '200' },
    ],
  };
  const params = {
    headers: { 'idempotency-key': `${run}-${exec.scenario.iterationInTest}` },
    tags: { name: 'transfer' },
  };

  let response = post('/transfers', body, params);
  // A 503 is safe to repeat with the same key, so a real client would.
  for (let attempt = 1; response.status === 503 && attempt < 5; attempt++) {
    sleep(attempt * 0.2);
    response = post('/transfers', body, params);
  }
  check(response, { 'transfer accepted': ({ status }) => status === 201 });
}
