-- The API connects as ledger_app, which can add to the history but never rewrite it.
-- It has no password here. The migration command sets the ones it receives in ROLE_PASSWORDS.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ledger_app') THEN
    CREATE ROLE ledger_app NOLOGIN;
  END IF;
END $$;

GRANT SELECT ON accounts, transfers, entries TO ledger_app;
GRANT INSERT (name, currency, allow_negative), UPDATE (balance) ON accounts TO ledger_app;
GRANT INSERT (idempotency_key, request_hash, reverses_id, description) ON transfers TO ledger_app;
GRANT INSERT (transfer_id, account_id, amount) ON entries TO ledger_app;
