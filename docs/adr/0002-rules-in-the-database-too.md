# 2. PostgreSQL enforces the accounting rules too

**Status:** accepted

## Context

The application checks every transfer before writing it. A bug, a script or a manual fix can still write to
the tables directly, and a ledger that silently stops adding up is very hard to repair.

## Decision

- Amounts are `bigint` minor units, never floating point.
- A deferred constraint trigger checks at commit that the entries of a transfer sum to zero in each currency.
- Triggers reject updates and deletes on `transfers` and `entries`. Mistakes are fixed with a reversal.
- The balance is stored next to the account, written in the same transaction as the entries, and has a check
  constraint against going negative.
- Entries are accepted only in the transaction that creates their transfer, so nothing can be added to an old one.
- The API connects as `ledger_app`, which has no permission to change history or an account's settings.

## Consequences

- Reading a balance does not add up the whole history.
- The trigger runs once per entry, which costs time on every write. Without it, throughput under
  full load was 6% to 18% higher in three comparisons. That is a fair price for books that cannot fail to balance.
- The owner of the tables can still disable a trigger. The [hash-chained history](0008-hash-chained-blocks.md) makes that
  detectable.
