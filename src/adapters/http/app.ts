import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import 'reflect-metadata';
import { ConsoleLogger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { httpModule, type LedgerPorts } from './http.module.ts';
import { isForgeable } from './same-origin.ts';

/** What is worth recording about a request. It leaves out anything a client wrote, except the id it chose. */
export type RequestSummary = {
  requestId: string;
  method: string;
  /** The pattern, such as /accounts/:id. */
  route: string;
  status: number;
  seconds: number;
};

export async function buildApp(
  ports: LedgerPorts,
  {
    logger = false,
    onAnswered = () => {},
  }: { logger?: boolean; onAnswered?: (request: RequestSummary) => void } = {},
): Promise<NestFastifyApplication> {
  const adapter = new FastifyAdapter({ genReqId: requestIdOf });
  adapter
    .getInstance()
    .addHook('onRequest', async (request, reply) => {
      reply.header('x-request-id', request.id);
      if (!isForgeable(request.method, request.headers)) return;
      return reply
        .status(403)
        .send({ error: 'cross_origin_request', message: 'Only pages of this site can change the ledger' });
    })
    .addHook('onResponse', async (request, reply) => {
      onAnswered({
        requestId: request.id,
        method: request.method,
        route: request.routeOptions.url ?? 'unknown',
        status: reply.statusCode,
        seconds: reply.elapsedTime / 1_000,
      });
    });
  return NestFactory.create<NestFastifyApplication>(httpModule(ports), adapter, {
    // Fastify reads JSON by itself. Nest would add a parser for HTML forms.
    bodyParser: false,
    logger: logger ? new ConsoleLogger({ json: true }) : false,
    abortOnError: false,
  });
}

/** Keeps the id a gateway already gave to the request, so its logs and ours can be matched. */
function requestIdOf({ headers }: Pick<IncomingMessage, 'headers'>): string {
  const received = headers['x-request-id'];
  return typeof received === 'string' && /^[\w-]{1,64}$/.test(received) ? received : randomUUID();
}
