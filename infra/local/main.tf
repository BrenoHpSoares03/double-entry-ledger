# The whole system on this computer. `docker compose up` starts the same containers without Terraform.

provider "docker" {}

locals {
  root = abspath("${path.module}/../..")
  # Local only, so the password of each user is its name.
  users        = ["ledger_app", "ledger_relay", "ledger_sealer", "ledger_monitor"]
  database_url = { for user in local.users : user => "postgres://${user}:${user}@postgres:5432/ledger" }

  services = {
    relay = {
      env = { RELAY_DATABASE_URL = local.database_url.ledger_relay, KAFKA_BROKERS = "kafka:19092" }
    }
    sealer = {
      env = { SEALER_DATABASE_URL = local.database_url.ledger_sealer, KAFKA_BROKERS = "kafka:19092" }
    }
    monitor = {
      env = { MONITOR_DATABASE_URL = local.database_url.ledger_monitor }
    }
  }

  topics = {
    "ledger.transfers" = "--partitions=3"
    # Block hashes are kept forever, in a single partition so that they stay in order.
    "ledger.blocks" = "--partitions=1 --config=retention.ms=-1"
  }
}

resource "docker_network" "ledger" {
  name = "ledger"
}

resource "docker_volume" "data" {
  for_each = toset(["postgres", "kafka"])
  name     = "ledger-${each.key}"
}

resource "docker_image" "public" {
  for_each = {
    postgres   = "postgres:16-alpine"
    kafka      = "apache/kafka:4.1.1"
    prometheus = "prom/prometheus:v3.17.0"
    grafana    = "grafana/grafana:13.4.1"
  }
  name         = each.value
  keep_locally = true
}

resource "docker_image" "ledger" {
  count = var.image == null ? 1 : 0
  name  = "double-entry-ledger:local"
  build {
    context = local.root
  }
  triggers = {
    sources = sha256(join("", [
      for file in setunion(
        fileset(local.root, "{src,migrations}/**"),
        fileset(local.root, "{Dockerfile,package-lock.json,tsconfig*.json}"),
      ) : filesha256("${local.root}/${file}")
    ]))
  }
}

locals {
  image = coalesce(var.image, one(docker_image.ledger[*].image_id))
}

resource "docker_container" "postgres" {
  name  = "ledger-postgres"
  image = docker_image.public["postgres"].image_id
  env   = ["POSTGRES_USER=ledger", "POSTGRES_PASSWORD=ledger", "POSTGRES_DB=ledger"]
  wait  = true
  healthcheck {
    # Over TCP, because the image also starts a temporary server on the socket while it sets up.
    test     = ["CMD", "pg_isready", "-h", "127.0.0.1", "-U", "ledger"]
    interval = "2s"
    retries  = 15
  }
  volumes {
    volume_name    = docker_volume.data["postgres"].name
    container_path = "/var/lib/postgresql/data"
  }
  networks_advanced {
    name    = docker_network.ledger.name
    aliases = ["postgres"]
  }
}

resource "docker_container" "kafka" {
  name  = "ledger-kafka"
  image = docker_image.public["kafka"].image_id
  env = [
    "KAFKA_NODE_ID=1",
    "KAFKA_PROCESS_ROLES=broker,controller",
    "KAFKA_CONTROLLER_QUORUM_VOTERS=1@localhost:9093",
    "KAFKA_CONTROLLER_LISTENER_NAMES=CONTROLLER",
    "KAFKA_LISTENERS=INTERNAL://:19092,CONTROLLER://:9093",
    "KAFKA_ADVERTISED_LISTENERS=INTERNAL://kafka:19092",
    "KAFKA_LISTENER_SECURITY_PROTOCOL_MAP=INTERNAL:PLAINTEXT,CONTROLLER:PLAINTEXT",
    "KAFKA_INTER_BROKER_LISTENER_NAME=INTERNAL",
    "KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR=1",
    "KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR=1",
    "KAFKA_TRANSACTION_STATE_LOG_MIN_ISR=1",
    "KAFKA_AUTO_CREATE_TOPICS_ENABLE=false",
    "KAFKA_LOG_DIRS=/var/lib/kafka/data",
  ]
  wait = true
  healthcheck {
    test     = ["CMD-SHELL", "/opt/kafka/bin/kafka-broker-api-versions.sh --bootstrap-server localhost:19092 >/dev/null"]
    interval = "5s"
    timeout  = "10s"
    retries  = 12
  }
  volumes {
    volume_name    = docker_volume.data["kafka"].name
    container_path = "/var/lib/kafka/data"
  }
  networks_advanced {
    name    = docker_network.ledger.name
    aliases = ["kafka"]
  }
}

# These two run once and stop. `attach` makes Terraform wait for them.
resource "docker_container" "migrate" {
  name     = "ledger-migrate"
  image    = local.image
  command  = ["node", "dist/migrate.js"]
  attach   = true
  must_run = false
  env = [
    "MIGRATION_DATABASE_URL=postgres://ledger:ledger@postgres:5432/ledger",
    "ROLE_PASSWORDS=${jsonencode({ for user in local.users : user => user })}",
  ]
  networks_advanced {
    name = docker_network.ledger.name
  }
  lifecycle {
    postcondition {
      condition     = self.exit_code == 0
      error_message = "The migration failed. Read `docker logs ledger-migrate`."
    }
  }
  depends_on = [docker_container.postgres]
}

resource "docker_container" "topics" {
  name     = "ledger-topics"
  image    = docker_image.public["kafka"].image_id
  attach   = true
  must_run = false
  command = ["sh", "-c", join(" && ", [
    for topic, options in local.topics :
    "/opt/kafka/bin/kafka-topics.sh --bootstrap-server=kafka:19092 --create --if-not-exists --topic=${topic} ${options}"
  ])]
  networks_advanced {
    name = docker_network.ledger.name
  }
  lifecycle {
    postcondition {
      condition     = self.exit_code == 0
      error_message = "The topics were not created. Read `docker logs ledger-topics`."
    }
  }
  depends_on = [docker_container.kafka]
}

resource "docker_container" "api" {
  name  = "ledger-api"
  image = local.image
  init  = true
  wait  = true
  env   = ["DATABASE_URL=${local.database_url.ledger_app}"]
  healthcheck {
    test     = ["CMD", "wget", "-qO-", "http://127.0.0.1:3000/health/ready"]
    interval = "5s"
    retries  = 5
  }
  ports {
    ip       = "127.0.0.1"
    internal = 3000
    external = var.api_port
  }
  networks_advanced {
    name    = docker_network.ledger.name
    aliases = ["api"]
  }
  depends_on = [docker_container.migrate]
}

resource "docker_container" "service" {
  for_each = local.services
  name     = "ledger-${each.key}"
  image    = local.image
  init     = true
  restart  = "on-failure"
  command  = ["node", "--enable-source-maps", "dist/${each.key}.js"]
  env      = [for name, value in each.value.env : "${name}=${value}"]
  networks_advanced {
    name    = docker_network.ledger.name
    aliases = [each.key]
  }
  depends_on = [docker_container.migrate, docker_container.topics]
}

resource "docker_container" "prometheus" {
  name  = "ledger-prometheus"
  image = docker_image.public["prometheus"].image_id
  volumes {
    host_path      = "${local.root}/observability/prometheus.yaml"
    container_path = "/etc/prometheus/prometheus.yml"
    read_only      = true
  }
  networks_advanced {
    name    = docker_network.ledger.name
    aliases = ["prometheus"]
  }
}

resource "docker_container" "grafana" {
  name  = "ledger-grafana"
  image = docker_image.public["grafana"].image_id
  env = [
    "GF_AUTH_ANONYMOUS_ENABLED=true",
    "GF_ANALYTICS_REPORTING_ENABLED=false",
    "GF_ANALYTICS_CHECK_FOR_UPDATES=false",
    "GF_PLUGINS_PREINSTALL_DISABLED=true",
    "GF_DASHBOARDS_DEFAULT_HOME_DASHBOARD_PATH=/etc/grafana/provisioning/dashboards/ledger.json",
  ]
  volumes {
    host_path      = "${local.root}/observability/grafana"
    container_path = "/etc/grafana/provisioning"
    read_only      = true
  }
  ports {
    ip       = "127.0.0.1"
    internal = 3000
    external = var.grafana_port
  }
  networks_advanced {
    name = docker_network.ledger.name
  }
}
