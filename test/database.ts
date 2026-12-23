export const ownerUrl = process.env.TEST_DATABASE_URL ?? 'postgres://ledger:ledger@localhost:5432/ledger';

/** The same database, as the users the API and the relay run with. */
export const appUrl = as('ledger_app');
export const relayUrl = as('ledger_relay');

function as(role: string): string {
  const url = new URL(ownerUrl);
  url.username = role;
  url.password = role;
  return url.href;
}
