# double-entry-ledger

A double-entry ledger API that keeps balances exact under concurrent and repeated requests.

This first step has the data model and the [rules PostgreSQL enforces](docs/adr/0002-rules-in-the-database-too.md).

## Develop

Needs Node.js 22.18 or newer. Node runs the TypeScript files directly, so there is no build step.

```sh
npm ci
cp .env.example .env
docker compose up --detach
npm run migrate
npm test
```
