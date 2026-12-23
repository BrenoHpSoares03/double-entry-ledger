import { Controller, Get, HttpStatus, Inject, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { READINESS, type ReadinessCheck } from './tokens.ts';

@Controller('health')
export class HealthController {
  readonly #checkReady: ReadinessCheck;

  constructor(@Inject(READINESS) checkReady: ReadinessCheck) {
    this.#checkReady = checkReady;
  }

  @Get('live')
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready(@Res({ passthrough: true }) reply: FastifyReply) {
    try {
      await this.#checkReady();
      return { status: 'ok' };
    } catch {
      reply.status(HttpStatus.SERVICE_UNAVAILABLE);
      return { status: 'unavailable' };
    }
  }
}
