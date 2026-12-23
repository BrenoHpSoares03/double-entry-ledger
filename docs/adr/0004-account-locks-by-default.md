# 4. Lock accounts by default, and keep serializable isolation as an option

**Status:** accepted

## Context

Two transfers over the same account must not both decide on the same balance. PostgreSQL offers two ways to
prevent it, and both are implemented behind `TransactionRunner` and pass the same tests:

- **Locks:** `SELECT … ORDER BY id FOR NO KEY UPDATE` in Read Committed. Rivals wait in line.
- **Serializable:** nothing is locked up front. PostgreSQL cancels a transaction that conflicts, and the whole
  transaction runs again after a random, growing wait, up to 10 attempts.

## Measurements

`npm run bench:concurrency`, with 50 clients, 20 connections, 4 seconds per run and three rounds. The clients,
the API code and PostgreSQL 16 shared one machine with 4 virtual CPUs, so compare the rows with each other and
not with other systems. Each cell has the lowest and highest of the three rounds.

| Scenario                            | Strategy     | Transfers/s    | p95           | p99           | Refused after 10 attempts |
| ----------------------------------- | ------------ | -------------- | ------------- | ------------- | ------------------------- |
| Spread over 2,000 accounts          | Locks        | 3,095 to 3,341 | 19 to 22 ms   | 23 to 31 ms   | None                      |
| Spread over 2,000 accounts          | Serializable | 2,948 to 3,196 | 22 to 25 ms   | 34 to 38 ms   | None                      |
| Every transfer pays one fee account | Locks        | 636 to 748     | 110 to 131 ms | 139 to 167 ms | None                      |
| Every transfer pays one fee account | Serializable | 585 to 672     | 54 to 144 ms  | 446 to 471 ms | 11% to 12%                |

Latency only counts transfers that succeeded, which flatters serializable in the last row.

## Decision

Locks are the default. `CONCURRENCY=serializable` selects the other strategy.

When accounts rarely collide, the two perform about the same. When they do collide, which is normal for a fee
account, locks finish every transfer, while serializable wastes work on retries and gives up on more than one in ten.

## Consequences

- Locks only protect the rows that are locked. A future rule that spans rows a transfer does not lock, such as a
  limit per customer over several accounts, would need its own lock or serializable isolation.
- Locks must always be taken in id order. Skipping that brings deadlocks back.
- One busy account still limits throughput to a fraction of the rest, unless [its balance is split](0007-split-busy-balances.md).
