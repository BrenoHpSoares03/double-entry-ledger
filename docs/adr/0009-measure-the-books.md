# 9. Measure the books, not only the service

**Status:** accepted

## Context

An API can answer quickly and without errors while a balance is wrong or events have stopped. Watching only requests
would miss the failures that matter most to a ledger.

## Decision

A separate process, the monitor, checks the ledger from the outside. Its database user can read amounts and dates, and
no descriptions, keys or event contents.

- Every 5 seconds it reads how many events and transfers wait, and how old the oldest is.
- Every minute it compares every balance with its entries, and the sum of each currency with zero.

The API reports its own numbers: requests, time to lock accounts, retries and database connections. Metrics have
their own port, so a gateway in front of the API never exposes them. Prometheus collects them, and Grafana has the
dashboard and five alarms, all of them files in `observability/`:

| Alarm                            | Fires when                                                    | What was done to see it fire            |
| -------------------------------- | ------------------------------------------------------------- | --------------------------------------- |
| The books do not balance         | Balances do not add up to zero, or do not match their entries | A balance was changed by hand           |
| Events are not reaching Kafka    | The oldest event waits for more than 30 seconds               | Kafka was stopped                       |
| Transfers are not being sealed   | The oldest transfer waits for more than a minute              | The sealer was stopped                  |
| Many requests are failing        | More than 5% of the answers are 5xx                           | The balances were locked for 75 seconds |
| The ledger is not being measured | The API or the monitor is down, or its checks stopped         | The monitor was stopped                 |

Logs are one JSON object per line. Each request has an id, taken from `x-request-id` or created, which also travels
in the event. Searching for it shows the request in the API and the event in the relay. Logs leave out
descriptions, names and idempotency keys.

## Consequences

- The minute check reads every entry, so it takes longer as the ledger grows. A very large ledger should compare only
  the entries added since the last check.
- A log line per request cost about 10% of the highest throughput in short load tests.
- The alarms have nobody to notify yet. Each installation has to add its own contact point in Grafana.
