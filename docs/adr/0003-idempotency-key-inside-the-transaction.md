# 3. The idempotency key is claimed inside the transfer's transaction

**Status:** accepted

## Context

A client that gets no answer cannot know whether its transfer happened. It must be able to repeat the request
without moving the money twice, even when both requests arrive at the same moment.

## Decision

The key is a unique column of `transfers`, and inserting that row is the first step of the transaction. A
second request with the same key waits on the unique index until the first one ends:

- if the first commits, the second returns the same transfer with status 200 instead of 201;
- if the first fails, its row disappears and the second is judged on its own.

A hash of the request is stored with the key. The same key with different content gets a 409.

## Consequences

- There is no separate cache to keep in sync, and no window between recording the key and moving the money.
- A refused transfer does not use up its key, so the client can retry after adding funds.
- Keys never expire, because they are part of the history.
