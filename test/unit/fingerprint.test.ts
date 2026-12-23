import { expect, it } from 'vitest';
import { fingerprint } from '../../src/application/fingerprint.ts';

const entries = [
  { accountId: 'ana', amount: -5n },
  { accountId: 'bruno', amount: 5n },
];

it('ignores the order of the entries', () => {
  expect(fingerprint('Rent', entries.toReversed())).toBe(fingerprint('Rent', entries));
});

it('changes with the description and with the amounts', () => {
  const doubled = entries.map((entry) => ({ ...entry, amount: entry.amount * 2n }));
  const prints = [fingerprint('Rent', entries), fingerprint('Loan', entries), fingerprint('Rent', doubled)];
  expect(new Set(prints).size).toBe(3);
});
