variable "aws_region" {
  description = "Region for everything regional (CloudFront certificates still go to us-east-1)."
  type        = string
  default     = "eu-west-2"
}

variable "expected_account_id" {
  description = "The target AWS account. The apply refuses to run against any other account."
  type        = string
  validation {
    condition     = can(regex("^[0-9]{12}$", var.expected_account_id))
    error_message = "expected_account_id must be a 12-digit AWS account id."
  }
}

variable "github_owner" {
  description = "GitHub user or organisation that owns the repository."
  type        = string
}

variable "github_repo" {
  description = "Repository name."
  type        = string
  default     = "annotatie"
}

variable "create_github_repo" {
  description = "Create the repository with OpenTofu. Set false if it already exists (it is then read, not managed)."
  type        = bool
  default     = true
}

variable "enable_branch_protection" {
  description = "Protect main (needs GitHub Pro/Team for a private repository on a personal account)."
  type        = bool
  default     = false
}

variable "budget_email" {
  description = "Where AWS Budget alerts go."
  type        = string
}

variable "monthly_budget_usd" {
  description = "Monthly budget that triggers alerts (C-16)."
  type        = number
  default     = 5
}

variable "budget_filter_by_project_tag" {
  description = "Count only spend tagged project = annotatie (for a shared account; activate the tag in Billing first)."
  type        = bool
  default     = false
}

variable "create_github_oidc_provider" {
  description = "Create the account's GitHub OIDC provider. Set false when the account already has one (it is then read, not managed)."
  type        = bool
  default     = true
}

variable "edge_provider" {
  description = "Where the hostname's DNS lives, as in infra/live: \"cloudflare\" (the Cloudflare token parameters and their policies) or \"aws\" (Route 53 permissions for the deploy role, ROUTE53_ZONE for the workflows). null = \"aws\" when route53_zone is set, else \"cloudflare\"."
  type        = string
  default     = null
  validation {
    condition     = var.edge_provider == null || contains(["cloudflare", "aws"], coalesce(var.edge_provider, "cloudflare"))
    error_message = "edge_provider must be \"cloudflare\" or \"aws\"."
  }
  validation {
    condition     = var.edge_provider != "aws" || var.route53_zone != null
    error_message = "edge_provider = \"aws\" needs route53_zone."
  }
}

variable "edge_waf_permissions" {
  description = "Let the deploy role manage the WAF web ACL and the CloudFront flat-rate plan subscription (infra/live waf_enabled, cloudfront_free_plan). null = with the AWS edge only."
  type        = bool
  default     = null
}

variable "route53_zone" {
  description = "edge_provider = \"aws\": the existing public Route 53 hosted zone (in this account) that holds domain_name."
  type        = string
  default     = null
  validation {
    condition     = var.route53_zone == null || endswith(var.domain_name, ".${coalesce(var.route53_zone, "-")}")
    error_message = "domain_name must be a name inside route53_zone."
  }
}

variable "domain_name" {
  description = "The platform's hostname."
  type        = string
  default     = "annotatie.consulteasy.co.uk"
}

variable "cloudflare_zone" {
  description = "edge_provider = \"cloudflare\": the Cloudflare zone that holds domain_name."
  type        = string
  default     = "consulteasy.co.uk"
}

variable "cloudflare_token_parameter" {
  description = "SSM SecureString holding the Cloudflare API token (DNS Edit on the zone). You put it there by CLI; OpenTofu never sees its value."
  type        = string
  default     = "/annotatie/cloudflare/api-token"
}

variable "cloudflare_read_token_parameter" {
  description = "SSM SecureString holding a read-only Cloudflare token (Zone Read + DNS Read), used by PR plans."
  type        = string
  default     = "/annotatie/cloudflare/api-token-read"
}
