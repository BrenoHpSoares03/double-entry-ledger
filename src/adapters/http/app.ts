import Fastify, { type FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { LedgerUnavailable } from '../../application/ports.ts';
import { LedgerError, type LedgerErrorCode } from '../../domain/errors.ts';
import { type LedgerPorts, registerRoutes } from './routes.ts';

const STATUS: Record<LedgerErrorCode, number> = {
  account_not_found: 404,
  transfer_not_found: 404,
  invalid_transfer: 422,
  currency_mismatch: 422,
  insufficient_funds: 422,
  balance_out_of_range: 422,
  idempotency_key_reused: 409,
  reversal_not_reversible: 409,
};

export function buildApp(ports: LedgerPorts, options: { logger?: boolean } = {}): FastifyInstance {
  const app = Fastify({ logger: options.logger ?? false });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof LedgerError) {
      return reply.code(STATUS[error.code]).send({ error: error.code, message: error.message });
    }
    if (error instanceof ZodError) {
      const issues = error.issues.map(({ path, message }) => ({ path: path.join('.'), message }));
      return reply.code(400).send({ error: 'invalid_request', message: 'The request is not valid', issues });
    }
    if (error instanceof LedgerUnavailable) {
      request.log.warn(error);
      return reply
        .code(503)
        .header('retry-after', '1')
        .send({ error: 'unavailable', message: `${error.message}. Repeat the request with the same key.` });
    }
    const { statusCode, message } = error as { statusCode?: number; message: string };
    if (statusCode && statusCode < 500) {
      return reply.code(statusCode).send({ error: 'invalid_request', message });
    }
    request.log.error(error);
    return reply.code(500).send({ error: 'internal_error', message: 'Something went wrong' });
  });

  registerRoutes(app, ports);
  return app;
}
