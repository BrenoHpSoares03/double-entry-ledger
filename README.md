# double-entry-ledger

A ledger API that keeps every balance exact, even when requests arrive together, arrive twice, or lose the database
halfway. Written in TypeScript with NestJS, PostgreSQL and Kafka.

Every transfer is a set of entries that sum to zero. A payment of 100.00 with a 2.00 fee is one transfer with
three entries: -100.00 from the payer, +98.00 to the recipient and +2.00 to the platform.

It was tested with [one million transfers](#under-load) from 200 clients, with Kafka stopped for a minute on the way. No
cent and no event was lost.

## How it works

```mermaid
flowchart LR
  client([Client]) -->|HTTP| api[API]
  api -->|"entries, balances and event<br>in one transaction"| db[(PostgreSQL)]
  db --> relay[Relay] -->|events| kafka[[Kafka]]
  db <--> sealer[Sealer] -->|block hashes| kafka
  db --> monitor[Monitor]
  api & monitor -.->|metrics| grafana[Prometheus and Grafana]
```

- **API:** checks a transfer, locks its accounts and records it.
- **Relay:** publishes the events that the API left in the database, so a transfer never waits for Kafka.
- **Sealer:** links transfers in a chain of hashes that shows whether the history was changed. It is not a blockchain
  network, because one organisation runs it all and nobody votes.
- **Monitor:** adds up all the money every minute, and raises an alarm when a cent is missing.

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
| `POST /accounts`                           | Opens an account. A repeated request opens another one             |
| `GET /accounts/:id`                        | Shows an account and its balance                                   |
| `GET /accounts/:id/entries?limit=&before=` | Lists entries, newest first                                        |
| `POST /transfers`                          | Moves money. Needs an `Idempotency-Key` header                     |
| `GET /transfers/:id`                       | Shows a transfer                                                   |
| `POST /transfers/:id/reversal`             | Undoes a transfer with a new one                                   |
| `GET /health/live`, `GET /health/ready`    | Tells whether the process is up, and whether it can serve requests |

## Events

Every transfer is announced on the Kafka topic `ledger.transfers`, at `localhost:9092`:

```json
{
  "id": "<event id>",
  "type": "TransferPosted",
  "version": 1,
  "occurredAt": "2026-12-23T12:00:00.000Z",
  "requestId": "<x-request-id of the request>",
  "data": {
    "transferId": "<transfer id>",
    "description": "Deposit",
    "reversesId": null,
    "currency": "BRL",
    "entries": [
      { "accountId": "<bank id>", "amount": "-10000" },
      { "accountId": "<customer id>", "amount": "10000" }
    ]
  }
}
```

The hash of each [sealed block](docs/adr/0008-hash-chained-blocks.md) goes to `ledger.blocks` in the same way, as `BlockSealed`.

An event can arrive more than once and out of order, so consumers must ignore an `id` they have already processed.

## Check the history

```sh
docker compose exec sealer node dist/verify.js
```

It works out the hash of every block again, compares it with the one published to Kafka, and names the first block that
does not match.

## Watch it

Grafana is at `http://localhost:3001`, with a dashboard and alarms for the money, the events and the API.
[ADR 9](docs/adr/0009-measure-the-books.md) lists the alarms and how each one was made to fire.

![The dashboard during a load of 400 transfers per second](docs/dashboard.png)

Every answer has an `x-request-id` header. The same id is in the logs of the API, in the event, and in the logs of the
relay.

## What can go wrong, and what stops it

| Situation                                | Defence                                                                                                                                           | Test                                                |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| Two payments spend the same balance      | Accounts are locked before their balance is read                                                                                                  | [concurrency](test/integration/concurrency.test.ts) |
| Ana pays Bruno while Bruno pays Ana      | Locks are always taken in id order, so there is no deadlock                                                                                       | [concurrency](test/integration/concurrency.test.ts) |
| The same request arrives twice           | A unique key [claimed inside the transaction](docs/adr/0003-idempotency-key-inside-the-transaction.md)                                            | [concurrency](test/integration/concurrency.test.ts) |
| A bug writes entries that do not add up  | [PostgreSQL checks the sum at commit](docs/adr/0002-rules-in-the-database-too.md)                                                                 | [database](test/integration/database.test.ts)       |
| Someone edits the history                | Triggers, and a database user without that permission                                                                                             | [database](test/integration/database.test.ts)       |
| The connection drops halfway             | Everything is one transaction, so nothing remains                                                                                                 | [outages](test/integration/outages.test.ts)         |
| The database is slow or full             | Bounded waits, then a 503 that is safe to retry                                                                                                   | [outages](test/integration/outages.test.ts)         |
| Kafka is down                            | Events wait in [an outbox](docs/adr/0006-events-through-an-outbox.md), and transfers go on                                                        | [events](test/e2e/events.test.ts)                   |
| The relay dies after publishing          | The event is sent again with the same id                                                                                                          | [outbox](test/integration/outbox.test.ts)           |
| One account takes part in every transfer | [Its balance is split](docs/adr/0007-split-busy-balances.md) into parts with their own locks                                                      | [concurrency](test/integration/concurrency.test.ts) |
| An administrator rewrites the history    | [Transfers are sealed in hash-chained blocks](docs/adr/0008-hash-chained-blocks.md), and `npm run verify` names the first one that does not match | [chain](test/integration/chain.test.ts)             |

Account locks are the default. Serializable isolation is also implemented, passes the same tests, and
[was measured against them](docs/adr/0004-account-locks-by-default.md).

## Good practices, and where to find them

| Practice                  | Where                                                                                                                                                        | Proof                                                                                                                                        |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Hexagonal architecture    | [Ports](src/application/ports.ts) that PostgreSQL, Kafka and HTTP plug into ([ADR 1](docs/adr/0001-one-service-with-ports.md))                               | A [test](test/unit/architecture.test.ts) fails if a rule imports a framework or a database                                                   |
| Domain-driven design      | [Transfer](src/domain/transfer.ts) as an aggregate, [Money](src/domain/money.ts) as a value object, and the same words in the code, the database and the API | [Rules tested](test/unit/transfer.test.ts) with random transfers                                                                             |
| SOLID                     | Small ports for reading, writing and publishing. Two concurrency strategies replace each other without changes to the use cases                              | [The same specs](test/specs) run against the in-memory ledger and both strategies                                                            |
| ACID transactions         | [One transaction](src/adapters/postgres/ledger-transaction.ts) for entries, balances and event                                                               | [Connection cut halfway](test/integration/outages.test.ts)                                                                                   |
| Race conditions           | [Locks in id order](src/adapters/postgres/locking-transactions.ts), measured against [serializable isolation](docs/adr/0004-account-locks-by-default.md)     | [Simultaneous transfers](test/integration/concurrency.test.ts)                                                                               |
| Idempotency               | [A key claimed inside the transaction](docs/adr/0003-idempotency-key-inside-the-transaction.md)                                                              | [50 equal requests](test/integration/concurrency.test.ts) move the money once                                                                |
| CAP theorem               | [Consistency before availability](#when-something-is-unreachable) for money, and eventual consistency for events                                             | [Outages](test/integration/outages.test.ts) answer 503 and lose nothing                                                                      |
| Optimised queries         | An index for each question asked often, [one of them partial](migrations/003_outbox.sql), and [split balances](docs/adr/0007-split-busy-balances.md)         | Query plans [checked](test/integration/outbox.test.ts) [in tests](test/integration/database.test.ts), and [the load test](docs/load-test.md) |
| Event-driven architecture | [Transactional outbox](docs/adr/0006-events-through-an-outbox.md) and Kafka                                                                                  | [Kafka stopped](test/e2e/events.test.ts) while transfers go on                                                                               |
| Security                  | A [database user per process](migrations) with the least it needs, [strict input](src/adapters/http/schemas.ts), TLS                                         | [Refused permissions](test/integration/database.test.ts) and [invalid input](test/specs/http.ts)                                             |
| Observability             | Metrics, JSON logs with a request id, [a dashboard and five alarms](docs/adr/0009-measure-the-books.md)                                                      | Every alarm was made to fire                                                                                                                 |
| Infrastructure as code    | [Terraform](docs/adr/0010-terraform-local-first.md) for Docker, and a design for AWS                                                                         | CI [creates the local one](.github/workflows/ci.yml) and tests both                                                                          |
| Test pyramid              | [Unit](test/unit), [integration](test/integration) and [end-to-end](test/e2e) tests                                                                          | CI requires 100% coverage of the rules and use cases, and 95% of the code                                                                    |
| Documented decisions      | [Ten decision records](docs/adr)                                                                                                                             | Each has its costs, and its measurements where they decided it                                                                               |

## When something is unreachable

Money and events make opposite choices when the network fails, which is what the CAP theorem is about:

- **Money chooses consistency.** Without the database the API answers 503 and records nothing. The client repeats the
  request with the same key, and the money moves once.
- **Events choose availability.** Without Kafka transfers go on, and other systems hear about them later.

## Under load

One million transfers from 200 clients, with Kafka stopped for a minute on the way, on a machine with 4 virtual CPUs:

- No cent and no event was lost.
- 853 transfers per second, with the clients, the API, PostgreSQL and Kafka on that same machine.
- 95% of transfers took less than 345 ms with the machine full, and less than 30 ms at a steady 500 to 700 per second.
- Splitting the fee account's balance raised its limit from about 560 to about 1,950 transfers per second, measured
  without HTTP.

[How it was measured](docs/load-test.md), including the goal it missed.

## How it is organised

`src/domain` has the rules, `src/application` the use cases, and `src/adapters` everything that talks to
PostgreSQL, Kafka or HTTP. Dependencies [point inwards](docs/adr/0001-one-service-with-ports.md), and a test enforces it.
NestJS serves the HTTP adapter, and [stays out of the rules](docs/adr/0005-nestjs-at-the-edge-only.md). `src/server.ts` starts the API,
`src/relay.ts` the process that publishes events, `src/sealer.ts` the one that seals blocks, and `src/monitor.ts` the one
that checks the books.

## Infrastructure

`infra/local` creates the same containers with Terraform:

```sh
terraform -chdir=infra/local init
terraform -chdir=infra/local apply
```

`infra/aws` is a design for AWS: ECS, RDS, MSK and nothing reachable from the internet. CI validates it, scans it and
tests it, but [it was never deployed](docs/adr/0010-terraform-local-first.md). Its tests need no AWS account:

```sh
terraform -chdir=infra/aws init
terraform -chdir=infra/aws test
```

To run it on one server, use [docker-compose.prod.yml](docker-compose.prod.yml) behind a reverse proxy that adds HTTPS and
a password. It limits memory and logs, runs the ledger's own containers read-only and without privileges, and opens
ports only to the proxy.

## Develop

Needs Node.js 22.18 or newer. `npm run dev` compiles to `dist` and restarts the API on every change.
After `npm run build`, `npm run relay` publishes events, `npm run sealer` seals blocks and `npm run monitor` checks
the books.

```sh
npm ci
cp .env.example .env
docker compose up --detach postgres create-topic
npm run migrate
npm run dev
```

## Test

| Command                 | What it runs                                                                                     | Needs                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| `npm run test:unit`     | Rules, use cases and HTTP answers on an in-memory ledger                                         | Nothing                                                                |
| `npm test`              | The unit tests, and the same specs plus concurrency, outages and Kafka                           | `docker compose up -d --wait postgres kafka`                           |
| `npm run test:coverage` | The same as `npm test`, with coverage                                                            | `docker compose up -d --wait postgres kafka`                           |
| `npm run test:e2e`      | A client's journey through the running containers, over HTTP and Kafka, including a Kafka outage | `docker compose up --build -d --wait api relay sealer monitor grafana` |

`npm run load` runs the load test against the running containers.

The build fails when unit tests alone cover less than 100% of the domain and use cases, or when all tests cover less
than 95% of the code. The in-memory ledger and PostgreSQL pass [the same specs](test/specs), so the fast tests
do not drift from the real database.

## Not included

There is no authentication. Run the API behind a gateway that handles it. If that gateway asks a browser for a password,
the API still refuses changes requested by pages of [other sites](src/adapters/http/same-origin.ts).

## License

[MIT](LICENSE)
