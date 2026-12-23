import { type DynamicModule, Module, StandardSchemaValidationPipe } from '@nestjs/common';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import type { AccountRegistry, LedgerReader, TransactionRunner } from '../../application/ports.ts';
import { AccountsController } from './accounts.controller.ts';
import { ErrorFilter } from './error.filter.ts';
import { HealthController } from './health.controller.ts';
import { InvalidRequest } from './invalid-request.ts';
import { ACCOUNTS, READER, READINESS, type ReadinessCheck, TRANSACTIONS } from './tokens.ts';
import { TransfersController } from './transfers.controller.ts';

export type LedgerPorts = {
  accounts: AccountRegistry;
  reader: LedgerReader;
  transactions: TransactionRunner;
  checkReady: ReadinessCheck;
};

const validation = new StandardSchemaValidationPipe({
  exceptionFactory: (issues) => new InvalidRequest(issues),
});

@Module({})
export class HttpModule {}

/** The HTTP API on top of these ports. Tests pass an in-memory ledger, and the server passes PostgreSQL. */
export function httpModule({ accounts, reader, transactions, checkReady }: LedgerPorts): DynamicModule {
  return {
    module: HttpModule,
    controllers: [AccountsController, TransfersController, HealthController],
    providers: [
      { provide: ACCOUNTS, useValue: accounts },
      { provide: READER, useValue: reader },
      { provide: TRANSACTIONS, useValue: transactions },
      { provide: READINESS, useValue: checkReady },
      { provide: APP_PIPE, useValue: validation },
      { provide: APP_FILTER, useClass: ErrorFilter },
    ],
  };
}
