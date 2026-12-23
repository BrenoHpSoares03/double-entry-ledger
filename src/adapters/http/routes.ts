import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AccountRegistry, LedgerReader, TransactionRunner } from '../../application/ports.ts';
import { getAccount, getStatement, getTransfer } from '../../application/queries.ts';
import { createTransfer, reverseTransfer } from '../../application/transfers.ts';
import { presentAccount, presentStatement, presentTransfer } from './presenters.ts';

export type LedgerPorts = {
  accounts: AccountRegistry;
  reader: LedgerReader;
  transactions: TransactionRunner;
  /** Resolves when the ledger can serve requests, and rejects when it cannot. */
  checkReady: () => Promise<unknown>;
};

// JSON numbers lose precision above 2^53, so money travels as a string of minor units.
// PostgreSQL's bigint holds any 18-digit value.
const amount = z
  .string()
  .regex(/^-?[1-9]\d{0,17}$/, 'Use a whole number of minor units, such as "-1050"')
  .transform(BigInt);

// PostgreSQL returns uuids in lower case, and accounts are matched by id.
const id = z.uuid().toLowerCase();
const byId = z.object({ id });

const newAccount = z.strictObject({
  name: z.string().trim().min(1).max(200),
  currency: z.string().regex(/^[A-Z]{3,5}$/, 'Use a code such as BRL or USDT'),
  allowNegative: z.boolean().default(false),
});

const newTransfer = z.strictObject({
  description: z.string().trim().min(1).max(500),
  entries: z
    .array(z.strictObject({ accountId: id, amount }))
    .min(2)
    .max(100),
});

const transferHeaders = z.object({ 'idempotency-key': z.string().min(1).max(200) });

const page = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  before: z
    .string()
    .regex(/^\d{1,18}$/)
    .transform(BigInt)
    .optional(),
});

export function registerRoutes(app: FastifyInstance, ports: LedgerPorts): void {
  const { accounts, reader, transactions, checkReady } = ports;

  app.get('/health/live', async () => ({ status: 'ok' }));

  app.get('/health/ready', async (_request, reply) => {
    try {
      await checkReady();
      return { status: 'ok' };
    } catch {
      return reply.code(503).send({ status: 'unavailable' });
    }
  });

  app.post('/accounts', async (request, reply) => {
    const account = await accounts.openAccount(newAccount.parse(request.body));
    return reply.code(201).send(presentAccount(account));
  });

  app.get('/accounts/:id', async (request) =>
    presentAccount(await getAccount(reader, byId.parse(request.params).id)),
  );

  app.get('/accounts/:id/entries', async (request) =>
    presentStatement(await getStatement(reader, byId.parse(request.params).id, page.parse(request.query))),
  );

  app.post('/transfers', async (request, reply) => {
    const { 'idempotency-key': idempotencyKey } = transferHeaders.parse(request.headers);
    const body = newTransfer.parse(request.body);
    const { transfer, replayed } = await createTransfer(transactions, { idempotencyKey, ...body });
    return reply.code(replayed ? 200 : 201).send(presentTransfer(transfer));
  });

  app.get('/transfers/:id', async (request) =>
    presentTransfer(await getTransfer(reader, byId.parse(request.params).id)),
  );

  app.post('/transfers/:id/reversal', async (request, reply) => {
    const { transfer, replayed } = await reverseTransfer(transactions, byId.parse(request.params).id);
    return reply.code(replayed ? 200 : 201).send(presentTransfer(transfer));
  });
}
