locals {
  users = ["ledger_app", "ledger_relay", "ledger_sealer", "ledger_monitor"]
  # Raise this to give every user a new password. Then run the migration task, and restart the services.
  # Do the same if an apply stopped while it was writing the secrets below, because the next one has new passwords.
  passwords_version = 1
}

# Ephemeral and write-only values never reach the state file or the plan.
ephemeral "random_password" "user" {
  for_each = toset(local.users)
  length   = 40
  special  = false
}

resource "aws_secretsmanager_secret" "database_url" {
  # checkov:skip=CKV2_AWS_57:Rotated by raising passwords_version, because the migration task must also change the user.
  for_each   = toset(local.users)
  name       = "ledger/database-url/${each.key}"
  kms_key_id = aws_kms_key.ledger.arn
}

resource "aws_secretsmanager_secret_version" "database_url" {
  for_each                 = toset(local.users)
  secret_id                = aws_secretsmanager_secret.database_url[each.key].id
  secret_string_wo_version = local.passwords_version
  secret_string_wo = join("", [
    "postgres://${each.key}:${ephemeral.random_password.user[each.key].result}",
    "@${aws_db_instance.ledger.endpoint}/${aws_db_instance.ledger.db_name}",
  ])
}

# The migration task gives the users these passwords.
resource "aws_secretsmanager_secret" "role_passwords" {
  # checkov:skip=CKV2_AWS_57:Rotated by raising passwords_version, because the migration task must also change the user.
  name       = "ledger/role-passwords"
  kms_key_id = aws_kms_key.ledger.arn
}

resource "aws_secretsmanager_secret_version" "role_passwords" {
  # Written last, with the others, instead of long before the database is ready.
  depends_on               = [aws_secretsmanager_secret_version.database_url]
  secret_id                = aws_secretsmanager_secret.role_passwords.id
  secret_string_wo_version = local.passwords_version
  secret_string_wo         = jsonencode({ for user in local.users : user => ephemeral.random_password.user[user].result })
}
