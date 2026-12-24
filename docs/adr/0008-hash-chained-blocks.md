# 8. Hash-chained blocks

**Status:** accepted

## Context

Triggers and permissions stop the API from rewriting history, but an administrator can turn them off. The ledger
should at least show that it happened.

## Decision

A separate process, the sealer, groups recorded transfers into blocks of up to 1,000. The SHA-256 hash of a block
covers its transfers, with their entries, and the hash of the block before it. Changing an old transfer therefore
breaks its block, and hiding that means sealing every later block again.

- **No transfer is left out.** A trigger puts each one in a queue inside its own transaction. The sealer empties the
  queue instead of reading ids above the last one, for the same reason as [the relay](0006-events-through-an-outbox.md).
- **One block at a time.** An advisory lock held by the transaction keeps two sealers from following the same block.
- **Payments do not wait.** Sealing happens after the transfer commits, usually within a second or two.
- **The hash also leaves the database.** Each block is announced on the Kafka topic `ledger.blocks`, which keeps its
  messages forever.

`npm run verify` works out every hash again and names the first block that does not match. It also compares the
blocks with the hashes in Kafka, where the first hash published for a block is the one that counts. A block that is
more than five minutes old and has no hash in Kafka is reported too.

## Consequences

- Transfers per second did not change in short load tests: about 1,100 before and after.
- Until a transfer is sealed, a change to it leaves no trace. `verify` says how many are waiting.
- Someone who controls the database **and** Kafka can still rewrite everything. A stronger setup would publish the
  hashes where nobody in the company can change them.
- The hash covers what moved: accounts, amounts, description, date and reversed transfer. It does not cover the
  idempotency key or the names of accounts.
- This is not a distributed blockchain. There is a single writer, so there are no participants to agree and no
  consensus.
