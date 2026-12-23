# 1. One service, with the domain behind ports

**Status:** accepted

## Context

A transfer changes several accounts and must change all of them or none. The rules about money need to be
testable without a network or a database, and two concurrency strategies will be compared later.

## Decision

The ledger is a single service in three layers. Dependencies point inwards.

- `src/domain` holds the rules. It imports nothing from outside.
- `src/application` holds the use cases and the ports they need, such as `TransactionRunner`.
- `src/adapters` implements the ports with PostgreSQL and exposes the use cases over HTTP.

A port exists only where there is an external boundary or more than one implementation. `test/unit/architecture.test.ts`
fails when a layer imports something it should not.

## Consequences

- Each transfer is one local database transaction, so no distributed transaction or saga is needed.
- A concurrency strategy can be replaced without touching a use case.
- Reads and writes scale together. Splitting them is not worth its cost at this size.
