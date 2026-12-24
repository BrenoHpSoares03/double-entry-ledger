import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { LedgerUnavailable } from '../../application/ports.ts';
import { LedgerError, type LedgerErrorCode } from '../../domain/errors.ts';
import { InvalidRequest } from './invalid-request.ts';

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

/** The one place that turns errors into answers, so the rest of the code never mentions HTTP statuses. */
@Catch()
export class ErrorFilter implements ExceptionFilter {
  readonly #logger = new Logger(ErrorFilter.name);

  catch(error: unknown, host: ArgumentsHost): void {
    const reply = host.switchToHttp().getResponse<FastifyReply>();

    if (error instanceof LedgerError) {
      reply.status(STATUS[error.code]).send({ error: error.code, message: error.message });
    } else if (error instanceof InvalidRequest) {
      reply.status(400).send({ error: 'invalid_request', message: error.message, issues: error.issues });
    } else if (error instanceof LedgerUnavailable) {
      this.#logger.warn(`${error.message}: ${error.cause}`);
      reply
        .status(503)
        .header('retry-after', '1')
        .send({
          error: 'unavailable',
          message: `${error.message}. A transfer can be repeated safely with the same key.`,
        });
    } else {
      const status = statusOf(error);
      if (status < 500) {
        reply.status(status).send({ error: 'invalid_request', message: (error as Error).message });
      } else {
        // The other fields of a PostgreSQL error can quote what the client wrote.
        const { message, code, constraint, stack } = error as Error & { code?: string; constraint?: string };
        this.#logger.error({ message, code, constraint, stack });
        reply.status(500).send({ error: 'internal_error', message: 'Something went wrong' });
      }
    }
  }
}

/** Nest and Fastify each report a bad request, such as broken JSON or an unknown route, in their own way. */
function statusOf(error: unknown): number {
  if (error instanceof HttpException) return error.getStatus();
  return (error as { statusCode?: number }).statusCode ?? 500;
}
