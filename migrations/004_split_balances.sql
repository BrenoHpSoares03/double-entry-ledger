-- A balance is stored in one or more parts, each with its own lock. The account's balance is their sum.
-- Only an account that may go negative can be split: the others must see their whole balance before paying.
ALTER TABLE accounts
  ADD COLUMN parts smallint NOT NULL DEFAULT 1 CHECK (parts >= 1),
  ADD CONSTRAINT accounts_split_only_if_negative CHECK (parts = 1 OR allow_negative),
  ADD CONSTRAINT accounts_id_and_rule UNIQUE (id, allow_negative);

UPDATE accounts SET parts = 64 WHERE allow_negative;

CREATE TABLE account_balances (
  account_id     uuid NOT NULL,
  part           smallint NOT NULL,
  -- Copied from the account, so that the check below can use it.
  allow_negative boolean NOT NULL,
  balance        bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, part),
  FOREIGN KEY (account_id, allow_negative) REFERENCES accounts (id, allow_negative),
  CONSTRAINT balances_not_overdrawn CHECK (allow_negative OR balance >= 0)
-- Room for new versions of a row on its own page, so that updates do not touch the index.
) WITH (fillfactor = 70);

INSERT INTO account_balances (account_id, part, allow_negative, balance)
SELECT id, part, allow_negative, CASE part WHEN 0 THEN balance ELSE 0 END
FROM accounts, generate_series(0, parts - 1) AS part;

ALTER TABLE accounts DROP COLUMN balance;

GRANT INSERT (parts) ON accounts TO ledger_app;
GRANT SELECT, INSERT (account_id, part, allow_negative), UPDATE (balance) ON account_balances TO ledger_app;
