-- Every transfer waits here until it is sealed into a block. A trigger adds it, so none can be left out.
CREATE TABLE unsealed_transfers (
  position    bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  transfer_id uuid NOT NULL REFERENCES transfers (id)
);

CREATE FUNCTION queue_for_sealing() RETURNS trigger LANGUAGE plpgsql
  -- Runs as the owner, so the API needs no permission on the queue.
  SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO unsealed_transfers (transfer_id) VALUES (NEW.id);
  RETURN NULL;
END $$;

CREATE TRIGGER transfers_queue_for_sealing AFTER INSERT ON transfers
  FOR EACH ROW EXECUTE FUNCTION queue_for_sealing();

INSERT INTO unsealed_transfers (transfer_id) SELECT id FROM transfers ORDER BY created_at, id;

CREATE TABLE blocks (
  height         bigint PRIMARY KEY CHECK (height >= 1),
  previous_hash  text NOT NULL UNIQUE,
  hash           text NOT NULL UNIQUE,
  transfer_count integer NOT NULL CHECK (transfer_count > 0),
  sealed_at      timestamptz NOT NULL
);

CREATE TABLE block_transfers (
  transfer_id uuid PRIMARY KEY REFERENCES transfers (id),
  height      bigint NOT NULL REFERENCES blocks (height),
  position    integer NOT NULL,
  UNIQUE (height, position)
);

CREATE TRIGGER blocks_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON blocks
  FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();
CREATE TRIGGER block_transfers_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON block_transfers
  FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ledger_sealer') THEN
    CREATE ROLE ledger_sealer NOLOGIN;
  END IF;
END $$;

GRANT SELECT ON transfers, entries TO ledger_sealer;
GRANT SELECT, DELETE ON unsealed_transfers TO ledger_sealer;
GRANT SELECT, INSERT ON blocks, block_transfers TO ledger_sealer;
GRANT INSERT (event_id, type, key, payload) ON outbox TO ledger_sealer;
