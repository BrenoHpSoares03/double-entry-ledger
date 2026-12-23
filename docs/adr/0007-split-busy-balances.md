# 7. Split the balance of busy accounts

**Status:** accepted

## Context

A fee account takes part in almost every transfer. With one row per balance, all of them wait for the same lock.
[ADR 4](0004-account-locks-by-default.md) measured less than a quarter of the usual throughput.

## Decision

A balance is stored in `account_balances` as one or more parts, each with its own lock, and the account's balance is
their sum. An account that may go negative gets 64 parts, and each transfer works on a random one. Every other
account has a single part.

Only accounts that may go negative are split. The others must see their whole balance before paying, which would
mean locking every part again. The database refuses to split them.

The number of parts is stored on each account, so it can change for new accounts without touching old ones.

## Measurements

`npm run bench:concurrency -- 4 3`, on the same kind of machine as in ADR 4, but slower that day. Compare only the rows
below with each other. Each cell has the lowest and highest of three rounds.

| Scenario                       | Strategy     | Transfers/s    | p95           | Refused after 10 attempts |
| ------------------------------ | ------------ | -------------- | ------------- | ------------------------- |
| Spread over 2,000 accounts     | Locks        | 1,786 to 2,096 | 30 to 37 ms   | None                      |
| One fee account, whole balance | Locks        | 560 to 563     | 195 to 202 ms | None                      |
| One fee account, split balance | Locks        | 1,881 to 2,020 | 32 to 35 ms   | None                      |
| One fee account, whole balance | Serializable | 445 to 451     | 200 to 239 ms | About 15%                 |
| One fee account, split balance | Serializable | 1,667 to 1,774 | 52 to 55 ms   | None                      |

With a split balance, the fee account no longer slows transfers down: they are about as fast as when no account is
shared.

## Consequences

- Reading a split balance adds up 64 rows.
- A single part can be negative while the account is not. Only the sum means anything.
- The largest allowed balance applies to each part, not to the sum.
- A busy account that may not go negative, such as a large merchant, still has one lock.
