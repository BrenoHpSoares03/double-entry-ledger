resource "aws_lb" "api" {
  # checkov:skip=CKV_AWS_91:The API already logs every request, with its request id.
  name                       = "${local.name}-api"
  internal                   = true
  load_balancer_type         = "application"
  subnets                    = [for subnet in aws_subnet.private : subnet.id]
  security_groups            = [local.groups.balancer]
  drop_invalid_header_fields = true
  enable_deletion_protection = true
}

resource "aws_lb_target_group" "api" {
  name        = "${local.name}-api"
  vpc_id      = aws_vpc.ledger.id
  target_type = "ip"
  port        = 3000
  protocol    = "HTTP"
  # Not /health/ready: ECS replaces a task that fails this check, and new tasks do not bring a database back.
  health_check {
    path     = "/health/live"
    interval = 10
  }
}

resource "aws_lb_listener" "api" {
  load_balancer_arn = aws_lb.api.arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = var.certificate_arn
  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.api.arn
  }
}
