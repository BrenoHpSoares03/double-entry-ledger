import { LedgerUnavailable } from '../../application/ports.ts';

const TEMPORARY = new Set([
  '55P03', // lock_not_available
  '57014', // query_canceled, by statement_timeout
  '57P01', // admin_shutdown
  '57P02', // crash_shutdown
  '57P03', // cannot_connect_now
  '53300', // too_many_connections
  '25P03', // idle_in_transaction_session_timeout
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
]);

// These come from the pg driver, which gives them no code.
const DRIVER_MESSAGES = ['timeout exceeded when trying to connect', 'Connection terminated'];

/** Turns outages and timeouts into LedgerUnavailable, and leaves every other error as it is. */
export async function reportingOutages<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const { code, message } = error as { code?: string; message?: string };
    const temporary =
      (code !== undefined && (TEMPORARY.has(code) || code.startsWith('08'))) ||
      DRIVER_MESSAGES.some((known) => message?.startsWith(known));
    throw temporary ? new LedgerUnavailable(error) : error;
  }
}
