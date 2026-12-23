import 'reflect-metadata';
import { ConsoleLogger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { httpModule, type LedgerPorts } from './http.module.ts';

export function buildApp(
  ports: LedgerPorts,
  options: { logger?: boolean } = {},
): Promise<NestFastifyApplication> {
  return NestFactory.create<NestFastifyApplication>(httpModule(ports), new FastifyAdapter(), {
    logger: options.logger ? new ConsoleLogger({ json: true }) : false,
    abortOnError: false,
  });
}
