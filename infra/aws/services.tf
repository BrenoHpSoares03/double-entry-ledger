locals {
  database_url = { for user, secret in aws_secretsmanager_secret.database_url : user => secret.arn }
  master       = aws_db_instance.ledger.master_user_secret[0].secret_arn
  kafka        = { KAFKA_BROKERS = aws_msk_cluster.ledger.bootstrap_brokers_tls, KAFKA_TLS = "true" }

  # Every process runs the same image. Each one gets only the secrets listed here.
  tasks = {
    api = {
      group   = "api", count = 2, cpu = 1024, memory = 2048, env = {}
      secrets = { DATABASE_URL = local.database_url.ledger_app }
    }
    relay = {
      group   = "workers", count = 2, cpu = 256, memory = 512, env = local.kafka
      secrets = { RELAY_DATABASE_URL = local.database_url.ledger_relay }
    }
    sealer = {
      group   = "workers", count = 1, cpu = 256, memory = 512, env = local.kafka
      secrets = { SEALER_DATABASE_URL = local.database_url.ledger_sealer }
    }
    monitor = {
      group   = "workers", count = 1, cpu = 256, memory = 512, env = {}
      secrets = { MONITOR_DATABASE_URL = local.database_url.ledger_monitor }
    }
    # Not a service. The deployment runs this task and waits for it before it updates the others.
    migrate = {
      group = "workers", count = 0, cpu = 256, memory = 512
      env = {
        MIGRATION_DATABASE_URL = "postgres://ledger@${aws_db_instance.ledger.endpoint}/${aws_db_instance.ledger.db_name}"
      }
      secrets = {
        PGPASSWORD     = "${local.master}:password::"
        ROLE_PASSWORDS = aws_secretsmanager_secret.role_passwords.arn
      }
    }
  }
  services = { for name, task in local.tasks : name => task if task.count > 0 }
  commands = { api = "server" }
}

resource "aws_ecr_repository" "ledger" {
  name                 = "double-entry-ledger"
  image_tag_mutability = "IMMUTABLE"
  image_scanning_configuration {
    scan_on_push = true
  }
  encryption_configuration {
    encryption_type = "KMS"
    kms_key         = aws_kms_key.ledger.arn
  }
}

resource "aws_cloudwatch_log_group" "ledger" {
  for_each          = toset(["api", "relay", "sealer", "monitor", "migrate", "kafka", "network"])
  name              = "/ledger/${each.key}"
  retention_in_days = 365
  kms_key_id        = aws_kms_key.ledger.arn
}

resource "aws_ecs_cluster" "ledger" {
  name = local.name
  setting {
    name  = "containerInsights"
    value = "enabled"
  }
}

resource "aws_ecs_task_definition" "ledger" {
  for_each                 = local.tasks
  family                   = "${local.name}-${each.key}"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = each.value.cpu
  memory                   = each.value.memory
  execution_role_arn       = aws_iam_role.execution[each.key].arn

  container_definitions = jsonencode([{
    name                   = each.key
    image                  = "${aws_ecr_repository.ledger.repository_url}:${var.image_tag}"
    command                = ["node", "--enable-source-maps", "dist/${lookup(local.commands, each.key, each.key)}.js"]
    essential              = true
    readonlyRootFilesystem = true
    user                   = "node"
    linuxParameters        = { initProcessEnabled = true }
    portMappings           = each.key == "api" ? [{ containerPort = 3000 }] : []
    environment = [
      for name, value in merge(each.value.env, { DATABASE_CA = file("${path.module}/rds-ca/${var.region}.pem") }) :
      { name = name, value = value }
    ]
    secrets = [for name, arn in each.value.secrets : { name = name, valueFrom = arn }]
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.ledger[each.key].name
        awslogs-region        = var.region
        awslogs-stream-prefix = each.key
      }
    }
  }])
}

resource "aws_ecs_service" "ledger" {
  for_each        = local.services
  name            = each.key
  cluster         = aws_ecs_cluster.ledger.id
  task_definition = aws_ecs_task_definition.ledger[each.key].arn
  launch_type     = "FARGATE"
  desired_count   = each.value.count

  # A version that does not start is replaced by the one before it.
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  network_configuration {
    subnets         = [for subnet in aws_subnet.private : subnet.id]
    security_groups = [local.groups[each.value.group]]
  }

  dynamic "load_balancer" {
    for_each = each.key == "api" ? [aws_lb_target_group.api.arn] : []
    content {
      target_group_arn = load_balancer.value
      container_name   = "api"
      container_port   = 3000
    }
  }

  lifecycle {
    # Autoscaling decides this after the first deployment.
    ignore_changes = [desired_count]
  }
}

resource "aws_appautoscaling_target" "api" {
  service_namespace  = "ecs"
  scalable_dimension = "ecs:service:DesiredCount"
  resource_id        = "service/${aws_ecs_cluster.ledger.name}/${aws_ecs_service.ledger["api"].name}"
  min_capacity       = local.tasks.api.count
  # Each task holds up to 20 database connections, and the database is the limit long before the API is.
  max_capacity = 6
}

resource "aws_appautoscaling_policy" "api" {
  name               = "cpu"
  policy_type        = "TargetTrackingScaling"
  service_namespace  = aws_appautoscaling_target.api.service_namespace
  scalable_dimension = aws_appautoscaling_target.api.scalable_dimension
  resource_id        = aws_appautoscaling_target.api.resource_id
  target_tracking_scaling_policy_configuration {
    target_value = 60
    predefined_metric_specification {
      predefined_metric_type = "ECSServiceAverageCPUUtilization"
    }
  }
}
