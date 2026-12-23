-- The monitor reads numbers, and never descriptions, keys or the content of events.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ledger_monitor') THEN
    CREATE ROLE ledger_monitor NOLOGIN;
  END IF;
END $$;

GRANT SELECT (id, currency) ON accounts TO ledger_monitor;
GRANT SELECT (account_id, balance) ON account_balances TO ledger_monitor;
GRANT SELECT (account_id, amount) ON entries TO ledger_monitor;
GRANT SELECT (id, created_at) ON transfers TO ledger_monitor;
GRANT SELECT (id, created_at, published_at) ON outbox TO ledger_monitor;
GRANT SELECT ON unsealed_transfers TO ledger_monitor;
GRANT SELECT (height) ON blocks TO ledger_monitor;
