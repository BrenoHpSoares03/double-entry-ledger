import { LedgerError } from './errors.ts';

/** An amount in minor units, such as cents, that cannot be mixed with another currency. */
export class Money {
  readonly amount: bigint;
  readonly currency: string;

  constructor(amount: bigint, currency: string) {
    this.amount = amount;
    this.currency = currency;
  }

  plus(other: Money): Money {
    if (other.currency !== this.currency) {
      throw new LedgerError('currency_mismatch', `Cannot add ${other.currency} to ${this.currency}`);
    }
    return new Money(this.amount + other.amount, this.currency);
  }
}
