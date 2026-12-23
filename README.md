# double-entry-ledger

A double-entry ledger API that keeps balances exact under concurrent and repeated requests.

Every transfer is a set of entries that sum to zero. A payment of 100.00 with a 2.00 fee is one transfer with
three entries: -100.00 from the payer, +98.00 to the recipient and +2.00 to the platform.

## Run it

```sh
docker compose up --build
```

The API listens on `http://localhost:3000`.

```sh
curl localhost:3000/accounts -H 'content-type: application/json' \
  -d '{"name": "Bank", "currency": "BRL", "allowNegative": true}'

curl localhost:3000/transfers -H 'content-type: application/json' -H 'idempotency-key: deposit-1' \
  -d '{"description": "Deposit", "entries": [
        {"accountId": "<bank id>", "amount": "-10000"},
        {"accountId": "<customer id>", "amount": "10000"}]}'
```

Amounts are strings of minor units, such as cents, because JSON numbers lose precision above 2^53.

| Endpoint                                   | What it does                                                       |
| ------------------------------------------ | ------------------------------------------------------------------ |
| `POST /accounts`                           | Opens an account                                                   |
| `GET /accounts/:id`                        | Shows an account and its balance                                   |
| `GET /accounts/:id/entries?limit=&before=` | Lists entries, newest first                                        |
| `POST /transfers`                          | Moves money. Needs an `Idempotency-Key` header                     |
| `GET /transfers/:id`                       | Shows a transfer                                                   |
| `POST /transfers/:id/reversal`             | Undoes a transfer with a new one                                   |
| `GET /health/live`, `GET /health/ready`    | Tells whether the process is up, and whether it can serve requests |

## What can go wrong, and what stops it

| Situation                               | Defence                                                                                                | Test                                                |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| Two payments spend the same balance     | Accounts are locked before their balance is read                                                       | [concurrency](test/integration/concurrency.test.ts) |
| Ana pays Bruno while Bruno pays Ana     | Locks are always taken in id order, so there is no deadlock                                            | [concurrency](test/integration/concurrency.test.ts) |
| The same request arrives twice          | A unique key [claimed inside the transaction](docs/adr/0003-idempotency-key-inside-the-transaction.md) | [concurrency](test/integration/concurrency.test.ts) |
| A bug writes entries that do not add up | [PostgreSQL checks the sum at commit](docs/adr/0002-rules-in-the-database-too.md)                      | [database](test/integration/database.test.ts)       |
| Someone edits the history               | Triggers, and a database user without that permission                                                  | [database](test/integration/database.test.ts)       |
| The connection drops halfway            | Everything is one transaction, so nothing remains                                                      | [outages](test/integration/outages.test.ts)         |
| The database is slow or full            | Bounded waits, then a 503 that is safe to retry                                                        | [outages](test/integration/outages.test.ts)         |

Account locks are the default. Serializable isolation is also implemented, passes the same tests, and
[was measured against them](docs/adr/0004-account-locks-by-default.md).

## How it is organised

`src/domain` has the rules, `src/application` the use cases, and `src/adapters` everything that talks to
PostgreSQL or HTTP. Dependencies [point inwards](docs/adr/0001-one-service-with-ports.md), and a test enforces it.
NestJS serves the HTTP adapter, and [stays out of the rules](docs/adr/0005-nestjs-at-the-edge-only.md).

## Develop

Needs Node.js 22.18 or newer. `npm run dev` compiles to `dist` and restarts the API on every change.

```sh
npm ci
cp .env.example .env
docker compose up --detach postgres
npm run migrate
npm run dev
```

## Test

| Command                 | What it runs                                                                  | Needs                                     |
| ----------------------- | ----------------------------------------------------------------------------- | ----------------------------------------- |
| `npm run test:unit`     | Rules, use cases and HTTP answers on an in-memory ledger                      | Nothing                                   |
| `npm test`              | The unit tests, and the same specs plus concurrency and outages on PostgreSQL | `docker compose up -d postgres`           |
| `npm run test:coverage` | The same as `npm test`, with coverage                                         | `docker compose up -d postgres`           |
| `npm run test:e2e`      | A client's journey through the running containers, over HTTP only             | `docker compose up --build -d --wait api` |

The build fails when unit tests alone cover less than 100% of the domain and use cases, or when all tests cover less
than 95% of the code. The in-memory ledger and PostgreSQL pass [the same specs](test/specs), so the fast tests
do not drift from the real database.

## Not included

There is no authentication. Run the API behind a gateway that handles it.
