import { Body, Controller, Get, Inject, Param, Post, Query } from '@nestjs/common';
import type { AccountRegistry, LedgerReader } from '../../application/ports.ts';
import { getAccount, getStatement } from '../../application/queries.ts';
import { presentAccount, presentStatement } from './presenters.ts';
import { id, type NewAccountBody, newAccount, type PageQuery, page } from './schemas.ts';
import { ACCOUNTS, READER } from './tokens.ts';

@Controller('accounts')
export class AccountsController {
  readonly #accounts: AccountRegistry;
  readonly #reader: LedgerReader;

  constructor(@Inject(ACCOUNTS) accounts: AccountRegistry, @Inject(READER) reader: LedgerReader) {
    this.#accounts = accounts;
    this.#reader = reader;
  }

  @Post()
  async open(@Body({ schema: newAccount }) body: NewAccountBody) {
    return presentAccount(await this.#accounts.openAccount(body));
  }

  @Get(':id')
  async show(@Param('id', { schema: id }) accountId: string) {
    return presentAccount(await getAccount(this.#reader, accountId));
  }

  @Get(':id/entries')
  async statement(@Param('id', { schema: id }) accountId: string, @Query({ schema: page }) query: PageQuery) {
    return presentStatement(await getStatement(this.#reader, accountId, query));
  }
}
