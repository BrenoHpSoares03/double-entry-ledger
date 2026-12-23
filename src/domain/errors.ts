export type LedgerErrorCode =
  | 'account_not_found'
  | 'transfer_not_found'
  | 'invalid_transfer'
  | 'currency_mismatch'
  | 'insufficient_funds'
  | 'balance_out_of_range'
  | 'idempotency_key_reused'
  | 'reversal_not_reversible';

/** A request the ledger understood and refused. Nothing was written. */
export class LedgerError extends Error {
  readonly code: LedgerErrorCode;

  constructor(code: LedgerErrorCode, message: string) {
    super(message);
    this.name = 'LedgerError';
    this.code = code;
  }
}
