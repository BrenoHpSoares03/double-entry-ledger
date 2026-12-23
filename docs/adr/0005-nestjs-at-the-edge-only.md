# 5. NestJS at the edge only

**Status:** accepted

## Context

The HTTP layer started as plain Fastify routes. NestJS is a common choice for Node.js backends, and it brings
dependency injection, request validation and error handling that a team will recognise. It also invites
decorators and framework types into every class, which would tie the money rules to it.

## Decision

NestJS lives in `src/adapters/http` and nowhere else, running on its Fastify adapter.

- Controllers translate HTTP into calls to the use cases. They hold no rules.
- Ports are injected by token, because TypeScript interfaces do not exist at run time.
- Zod schemas validate requests through Nest's `StandardSchemaValidationPipe`.
- One exception filter maps errors to statuses.
- The domain and the use cases stay plain TypeScript. `test/unit/architecture.test.ts` fails if they import Nest.

## Consequences

- Moving from Fastify routes to NestJS changed no file in `src/domain` or `src/application`, and the HTTP specs
  and the end-to-end tests kept every expectation they had.
- Decorators are not erasable syntax, so Node cannot run the source directly any more. `npm run build` compiles
  it to `dist`.
