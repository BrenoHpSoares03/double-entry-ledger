# Plans the whole design against an imitation of AWS, so it needs no account and costs nothing.
mock_provider "aws" {
  override_during = plan
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
  mock_resource "aws_db_instance" {
    defaults = {
      endpoint           = "ledger.example:5432"
      master_user_secret = [{ secret_arn = "arn:aws:secretsmanager:us-east-1:123456789012:secret:master" }]
    }
  }
  mock_resource "aws_msk_cluster" {
    defaults = {
      arn                   = "arn:aws:kafka:us-east-1:123456789012:cluster/ledger/example"
      bootstrap_brokers_tls = "b-1:9094,b-2:9094,b-3:9094"
    }
  }
}

variables {
  image_tag                 = "0123abc"
  certificate_arn           = "arn:aws:acm:us-east-1:123456789012:certificate/example"
  gateway_security_group_id = "sg-gateway"
  alarm_topic_arn           = "arn:aws:sns:us-east-1:123456789012:alarms"
}

run "money_survives_the_loss_of_a_zone" {
  command = plan
  assert {
    condition     = aws_db_instance.ledger.multi_az
    error_message = "The database needs a synchronous copy in another zone."
  }
  assert {
    condition     = aws_db_instance.ledger.deletion_protection && !aws_db_instance.ledger.skip_final_snapshot
    error_message = "The database must be hard to delete, and leave a snapshot."
  }
  assert {
    condition     = strcontains(aws_msk_configuration.ledger.server_properties, "min.insync.replicas=2")
    error_message = "Kafka must confirm an event only when two brokers have it."
  }
  assert {
    condition     = alltrue([for topic in aws_msk_topic.ledger : topic.replication_factor == 3])
    error_message = "Every topic needs three copies."
  }
}

run "a_database_outage_does_not_restart_the_api" {
  command = plan
  assert {
    condition     = aws_lb_target_group.api.health_check[0].path == "/health/live"
    error_message = "The load balancer must only check the process, or ECS replaces every task while the database fails over."
  }
}

run "nothing_is_open_to_the_internet" {
  command = plan
  assert {
    condition     = aws_lb.api.internal && !aws_db_instance.ledger.publicly_accessible
    error_message = "The load balancer and the database must stay inside the network."
  }
  assert {
    condition = alltrue([
      for rule in aws_vpc_security_group_ingress_rule.conversation : rule.cidr_ipv4 == null && rule.cidr_ipv6 == null
    ])
    error_message = "Traffic must come from a known security group, never from a range of addresses."
  }
}

run "data_is_encrypted_at_rest_and_in_transit" {
  command = plan
  assert {
    condition     = aws_db_instance.ledger.storage_encrypted
    error_message = "The database must be encrypted."
  }
  assert {
    condition     = one([for p in aws_db_parameter_group.ledger.parameter : p.value if p.name == "rds.force_ssl"]) == "1"
    error_message = "The database must refuse connections without TLS."
  }
  assert {
    condition     = aws_msk_cluster.ledger.encryption_info[0].encryption_in_transit[0].client_broker == "TLS"
    error_message = "Kafka must refuse connections without TLS."
  }
}

run "each_process_gets_only_its_own_secrets" {
  command = plan
  assert {
    condition = jsonencode({ for name, task in local.tasks : name => keys(task.secrets) }) == jsonencode({
      api     = ["DATABASE_URL"]
      relay   = ["RELAY_DATABASE_URL"]
      sealer  = ["SEALER_DATABASE_URL"]
      monitor = ["MONITOR_DATABASE_URL"]
      migrate = ["PGPASSWORD", "ROLE_PASSWORDS"]
    })
    error_message = "A process received a secret that is not its own."
  }
  assert {
    condition     = alltrue([for task in aws_ecs_task_definition.ledger : task.task_role_arn == null])
    error_message = "The code needs no AWS permission."
  }
}

run "refuses_fewer_than_three_zones" {
  command = plan
  variables {
    zones = ["us-east-1a", "us-east-1b"]
  }
  expect_failures = [var.zones]
}
