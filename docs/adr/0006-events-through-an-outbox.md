# 6. Events through an outbox

**Status:** accepted

## Context

Other systems need to know when money moves. PostgreSQL and Kafka share no transaction, so writing to both can
fail in between: a transfer nobody hears about, or an event for a transfer that was rolled back.

## Decision

The use case writes a `TransferPosted` event to an `outbox` table, in the same transaction as the transfer. A
separate process, the relay, publishes waiting events to Kafka and then marks them.

- **At least once.** If the relay dies after Kafka confirms and before the mark commits, the event is sent again
  with the same `id`. Consumers must remember the ids they have processed.
- **Several relays can run.** `FOR UPDATE SKIP LOCKED` gives each one different rows.
- **The relay asks for unpublished rows, never for ids above the last one seen.** Ids are assigned before commit, so
  a lower id can become visible after a higher one, and would be skipped for good.
- **Kafka stays out of the request.** While it is down, transfers go on and events wait.
- **Its database user** can read events and mark them, and nothing else.

The client is `@platformatic/kafka`. `kafkajs` has had no release since 2023. `@confluentinc/kafka-javascript`
needs a native binary, and its dependencies failed `npm audit`. When no broker answers, the chosen client can wait
forever, so the publisher sets its own deadline.

## Consequences

- Events may arrive out of order, even for one account: the key is the transfer id, and relays work in parallel.
  Consumers must not derive a balance from the latest event alone. Adding up entries is safe in any order.
- Each batch holds a database transaction open until Kafka confirms, for 5 seconds at most.
- Published rows are kept. The partial index covers only waiting rows, so finding work stays cheap, but a
  busy installation needs a job that removes old ones.
- The Compose file runs one broker. It shows that events survive a Kafka outage, not the loss of a broker's disk.
  Production needs three brokers with `min.insync.replicas=2`.
