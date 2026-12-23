-- Events wait here, written in the same transaction as the transfer they announce.
CREATE TABLE outbox (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id     uuid NOT NULL UNIQUE,
  type         text NOT NULL,
  key          text NOT NULL,
  payload      jsonb NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);

-- Stays small however many events were already published.
CREATE INDEX outbox_pending ON outbox (id) WHERE published_at IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ledger_relay') THEN
    CREATE ROLE ledger_relay NOLOGIN;
  END IF;
END $$;

-- The API can only add events. The relay can only read them and mark them as published.
GRANT INSERT (event_id, type, key, payload) ON outbox TO ledger_app;
GRANT SELECT, UPDATE (published_at) ON outbox TO ledger_relay;
