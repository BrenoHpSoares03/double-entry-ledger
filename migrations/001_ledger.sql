CREATE TABLE accounts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name           text NOT NULL,
  currency       text NOT NULL CHECK (currency ~ '^[A-Z]{3,5}$'),
  allow_negative boolean NOT NULL DEFAULT false,
  -- Sum of the account's entries, kept in the same transaction that writes them.
  balance        bigint NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT accounts_not_overdrawn CHECK (allow_negative OR balance >= 0)
);

CREATE TABLE transfers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text UNIQUE,
  request_hash    text,
  reverses_id     uuid UNIQUE REFERENCES transfers (id),
  description     text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  -- A client identifies a transfer by its key. A reversal is identified by what it reverses.
  CONSTRAINT transfers_one_identity CHECK (
    (idempotency_key IS NOT NULL AND request_hash IS NOT NULL AND reverses_id IS NULL)
    OR (idempotency_key IS NULL AND request_hash IS NULL AND reverses_id IS NOT NULL)
  )
);

CREATE TABLE entries (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  transfer_id uuid NOT NULL REFERENCES transfers (id),
  account_id  uuid NOT NULL REFERENCES accounts (id),
  amount      bigint NOT NULL CHECK (amount <> 0),
  UNIQUE (transfer_id, account_id)
);

CREATE INDEX entries_by_account ON entries (account_id, id);

-- Runs at commit, once every entry of the transfer is in place.
CREATE FUNCTION check_transfer_balances() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  checked_id uuid := CASE TG_TABLE_NAME WHEN 'transfers' THEN to_jsonb(NEW) ->> 'id'
                                        ELSE to_jsonb(NEW) ->> 'transfer_id' END;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM entries WHERE transfer_id = checked_id) THEN
    RAISE EXCEPTION 'transfer % has no entries', checked_id USING ERRCODE = 'check_violation';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM entries e JOIN accounts a ON a.id = e.account_id
    WHERE e.transfer_id = checked_id
    GROUP BY a.currency
    HAVING sum(e.amount) <> 0
  ) THEN
    RAISE EXCEPTION 'transfer % does not sum to zero', checked_id USING ERRCODE = 'check_violation';
  END IF;

  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER transfers_balance AFTER INSERT ON transfers
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_transfer_balances();
CREATE CONSTRAINT TRIGGER entries_balance AFTER INSERT ON entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_transfer_balances();

CREATE FUNCTION reject_history_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;

CREATE TRIGGER transfers_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON transfers
  FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();
CREATE TRIGGER entries_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON entries
  FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();
