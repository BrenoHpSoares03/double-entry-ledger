# Load test

`npm run load -- 1000000` starts 200 clients that send payments through the HTTP API, each one as soon as its last
payment is answered. Every payment has three entries, and one of them always goes to the same fee account. After 20
seconds the test stops Kafka for a minute. When the payments end, it compares every balance with its entries, and
every transfer with the events in Kafka.

The clients, the API, the relay, PostgreSQL and Kafka shared one machine with 4 virtual CPUs, so another machine will
give other numbers. They come from before [blocks](adr/0008-hash-chained-blocks.md) existed, which did not change the
throughput of short runs.

## One million transfers

| What was checked                        | Result    |
| --------------------------------------- | --------- |
| Transfers accepted                      | 1,000,000 |
| Transfers refused or failed             | 0         |
| Sum of all balances                     | 0         |
| Balances that differ from their entries | 0         |
| Transfers without an event in Kafka     | 0         |
| Transfers per second                    | 853       |
| p95 of a transfer                       | 345 ms    |

The goal was a p95 under 100 ms with 200 clients, and **this machine misses it**. 200 clients that never pause always
fill the system, so their waiting time is set by its throughput: under 100 ms needs more than 2,000 transfers per
second. PostgreSQL was the largest user of CPU.

At a steady rate, with one million transfers already stored, the same machine answers well within the goal:

| Payments arriving per second | p95   | p99    |
| ---------------------------- | ----- | ------ |
| 500                          | 28 ms | 220 ms |
| 700                          | 14 ms | 32 ms  |

Each rate ran once for 20 seconds, and the 500 run came first, right after a pause, so its p99 may be a warm-up.
To repeat one, with the containers running:

```sh
docker compose run --rm -e RATE=700 -e TRANSFERS=14000 -e CLIENTS=200 k6 run /load/transfers.js
```

## What the test changed

- **Split balances.** The fee account limited throughput until [its balance was split](adr/0007-split-busy-balances.md).
- **Shorter transactions.** A transfer reads nothing back and writes entries and balances in one statement, so locks
  are held for less time.
- **Statements.** With a million transfers, the statement of the fee account took about 30 ms, because PostgreSQL
  walked an index shared by all accounts. Removing that index brought it to about 3 ms.
