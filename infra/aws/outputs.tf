output "api_address" {
  description = "Where the gateway sends requests."
  value       = aws_lb.api.dns_name
}

output "image_repository" {
  value = aws_ecr_repository.ledger.repository_url
}

output "migration_task" {
  description = "Run this task before each deployment."
  value       = aws_ecs_task_definition.ledger["migrate"].arn
}
