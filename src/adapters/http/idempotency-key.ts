import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { InvalidRequest } from './invalid-request.ts';
import { transferHeaders } from './schemas.ts';

/** The request's Idempotency-Key header. Nest's own @Headers takes no schema, so this one checks it. */
export const IdempotencyKey = createParamDecorator((_data: undefined, context: ExecutionContext): string => {
  const result = transferHeaders.safeParse(context.switchToHttp().getRequest<FastifyRequest>().headers);
  if (!result.success) throw new InvalidRequest(result.error.issues);
  return result.data['idempotency-key'];
});
