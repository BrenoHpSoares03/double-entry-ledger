-- A security review found three ways around rules that PostgreSQL is meant to enforce for every user.

-- 1. Without a fixed search_path, a temporary table named entries answered in place of the real one, and entries that
--    do not sum to zero passed the check. No process needs temporary tables either.
ALTER FUNCTION check_transfer_balances() SET search_path = public, pg_temp;
DO $$
BEGIN
  EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database());
END $$;

-- 2. Anyone could attach this function to a table of their own, and queue a transfer that is already in a block.
--    The sealer would then fail on it forever. The trigger on transfers does not need this permission.
REVOKE EXECUTE ON FUNCTION queue_for_sealing() FROM PUBLIC;
ALTER TABLE unsealed_transfers ADD UNIQUE (transfer_id);

-- 3. Entries that sum to zero could still be added to a transfer recorded long ago.
CREATE FUNCTION reject_late_entries() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM added JOIN transfers t ON t.id = added.transfer_id
    -- xmin is the transaction that wrote the row.
    WHERE t.xmin <> pg_current_xact_id()::xid
  ) THEN
    RAISE EXCEPTION 'the transfer was already recorded' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER entries_with_their_transfer AFTER INSERT ON entries REFERENCING NEW TABLE AS added
  FOR EACH STATEMENT EXECUTE FUNCTION reject_late_entries();
