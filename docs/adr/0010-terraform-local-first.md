# 10. Terraform, applied locally and only designed for AWS

**Status:** accepted

## Context

The infrastructure should be code that anyone can review and run, and this project spends no money. Real AWS
resources for it, such as a database in two zones and three Kafka brokers, cost money every hour.

## Decision

Terraform describes two environments, and both run the same image:

- `infra/local` creates the whole ledger in Docker: 17 resources, from the network to the dashboard. CI creates it,
  checks that a second plan finds nothing to change, runs a client's journey against it, and removes it.
- `infra/aws` is a design. CI validates it, scans it with checkov, and plans it against an imitation of AWS, with no
  account. **It was never deployed.**

Terraform was chosen over AWS CDK because the same tool describes both. CDK would cover only the half that never runs.

In the AWS design:

- The network has no route to the internet, and every conversation between its parts is
  [on one list](../../infra/aws/network.tf).
- A transfer is confirmed when a second zone has it, and an event when two of three brokers have it. While the database
  changes zones the ledger refuses writes, instead of accepting one that it could lose.
- Everything is encrypted at rest. The load balancer, the database and Kafka refuse connections without TLS.
- Each process gets only its own database user. Its code has no AWS permission.
- Passwords never reach Terraform's state, because they are created as ephemeral, write-only values.

Four findings of the scanner are ignored, each with the reason next to the resource.

## Consequences

- Docker Compose remains the shortest way to start, so the local containers are described twice. The same end-to-end
  test runs against both.
- A plan does not prove that AWS accepts the design. Permissions, quotas and real start-up order would only show in
  a first deployment.
- Between the load balancer and the API, requests travel without TLS inside the private network. Encrypting that
  stretch needs a certificate in each container.
- Kafka accepts any client that its security group lets in. Signing in with AWS roles is the next step, and needs a
  library that signs the client's tokens.
- The alarms for AWS watch disks, processors and errors. The ones about money live in Grafana, and would need a managed
  Prometheus and Grafana that the design does not include.
