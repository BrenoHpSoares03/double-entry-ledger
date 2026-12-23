-- With an index on id alone, PostgreSQL read the statement of a busy account by walking back through everyone's
-- entries until it found enough of that account's. If the account went quiet, that is most of the table.
-- Nothing looks an entry up by id alone, so the index a statement needs becomes the only one.
ALTER TABLE entries DROP CONSTRAINT entries_pkey, ADD PRIMARY KEY (account_id, id);
DROP INDEX entries_by_account;
