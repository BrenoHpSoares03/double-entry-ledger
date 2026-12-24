import { z } from 'zod';

// JSON numbers lose precision above 2^53, so money travels as a string of minor units.
// PostgreSQL's bigint holds any 18-digit value.
const amount = z
  .string()
  .regex(/^-?[1-9]\d{0,17}$/, 'Use a whole number of minor units, such as "-1050"')
  .transform(BigInt);

/** Text that PostgreSQL can store: no null character, and no half of a surrogate pair. */
const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => value.isWellFormed() && !value.includes('\0'), 'Use only valid Unicode characters');

// PostgreSQL returns uuids in lower case, and accounts are matched by id.
export const id = z.uuid().toLowerCase();

export const newAccount = z.strictObject({
  name: text(200),
  currency: z.string().regex(/^[A-Z]{3,5}$/, 'Use a code such as BRL or USDT'),
  allowNegative: z.boolean().default(false),
});
export type NewAccountBody = z.output<typeof newAccount>;

export const newTransfer = z.strictObject({
  description: text(500),
  entries: z
    .array(z.strictObject({ accountId: id, amount }))
    .min(2)
    .max(100),
});
export type NewTransferBody = z.output<typeof newTransfer>;

export const transferHeaders = z.object({ 'idempotency-key': z.string().min(1).max(200) });

export const page = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  before: z
    .string()
    .regex(/^\d{1,18}$/)
    .transform(BigInt)
    .optional(),
});
export type PageQuery = z.output<typeof page>;
