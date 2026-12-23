export const ownerUrl = process.env.TEST_DATABASE_URL ?? 'postgres://ledger:ledger@localhost:5432/ledger';

/** The same database, as the user the API runs with. */
export const appUrl = (() => {
  const url = new URL(ownerUrl);
  url.username = 'ledger_app';
  url.password = 'ledger_app';
  return url.href;
})();
