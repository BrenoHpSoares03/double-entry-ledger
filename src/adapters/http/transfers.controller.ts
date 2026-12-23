import { Body, Controller, Get, HttpStatus, Inject, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { LedgerReader, TransactionRunner } from '../../application/ports.ts';
import { getTransfer } from '../../application/queries.ts';
import { createTransfer, reverseTransfer, type TransferResult } from '../../application/transfers.ts';
import { IdempotencyKey } from './idempotency-key.ts';
import { presentTransfer } from './presenters.ts';
import { id, type NewTransferBody, newTransfer } from './schemas.ts';
import { READER, TRANSACTIONS } from './tokens.ts';

@Controller('transfers')
export class TransfersController {
  readonly #transactions: TransactionRunner;
  readonly #reader: LedgerReader;

  constructor(@Inject(TRANSACTIONS) transactions: TransactionRunner, @Inject(READER) reader: LedgerReader) {
    this.#transactions = transactions;
    this.#reader = reader;
  }

  @Post()
  async create(
    @IdempotencyKey() idempotencyKey: string,
    @Body({ schema: newTransfer }) body: NewTransferBody,
    @Req() { id: requestId }: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    return answer(await createTransfer(this.#transactions, { idempotencyKey, ...body, requestId }), reply);
  }

  @Get(':id')
  async show(@Param('id', { schema: id }) transferId: string) {
    return presentTransfer(await getTransfer(this.#reader, transferId));
  }

  @Post(':id/reversal')
  async reverse(
    @Param('id', { schema: id }) transferId: string,
    @Req() { id: requestId }: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    return answer(await reverseTransfer(this.#transactions, transferId, requestId), reply);
  }
}

/** 201 when money moved now, and 200 when this repeats a transfer that already happened. */
function answer({ transfer, replayed }: TransferResult, reply: FastifyReply) {
  reply.status(replayed ? HttpStatus.OK : HttpStatus.CREATED);
  return presentTransfer(transfer);
}
