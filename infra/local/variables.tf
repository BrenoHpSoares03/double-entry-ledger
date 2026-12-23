variable "image" {
  description = "An image that was already built. Without it, Terraform builds one from this repository."
  type        = string
  default     = null
}

variable "api_port" {
  type    = number
  default = 3000
}

variable "grafana_port" {
  type    = number
  default = 3001
}
