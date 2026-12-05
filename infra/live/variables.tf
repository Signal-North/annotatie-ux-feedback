variable "aws_region" {
  type    = string
  default = "eu-west-2"
}

variable "domain_name" {
  description = "The platform's hostname."
  type        = string
  default     = "annotatie.consulteasy.co.uk"
}

variable "route53_zone" {
  description = "The existing public Route 53 hosted zone (in this account) that holds domain_name."
  type        = string
}

variable "waf_rate_limit_per_5min" {
  description = "WAF: requests one IP may make in any 5 minutes before it is blocked (AWS minimum 10)."
  type        = number
  default     = 150
  validation {
    condition     = var.waf_rate_limit_per_5min >= 10
    error_message = "AWS WAF rate-based rules need a limit of at least 10."
  }
}

variable "cloudfront_free_plan" {
  description = "Subscribe the distribution and its web ACL to the CloudFront flat-rate Free plan. Off until the account owner confirms a Free plan is available (3 per account) and the distribution fits it."
  type        = bool
  default     = false
}

variable "waf_common_rules_count_only" {
  description = "Rules of AWSManagedRulesCommonRuleSet that only count instead of block. SizeRestrictions_BODY would block any body over 8 KB (long feedback, MCP replies); the app validates sizes itself."
  type        = list(string)
  default     = ["SizeRestrictions_BODY"]
}

variable "build_sha" {
  description = "The commit being deployed; shown by /api/health."
  type        = string
  default     = "dev"
}

variable "dist_dir" {
  description = "Where `npm run build` put its output, relative to this root."
  type        = string
  default     = "../../dist"
}

variable "alarm_email" {
  description = "Where alarms go. Empty = alarms exist but notify nobody."
  type        = string
  default     = ""
}

variable "api_reserved_concurrency" {
  description = "Hard ceiling on concurrent API Lambdas (free). null = none; new accounts with a 10 limit can't reserve."
  type        = number
  default     = null
}

variable "auto_approve_allowed" {
  description = "Kill switch: false stops every site's auto-approve at once (agent replies always wait for a person)."
  type        = bool
  default     = true
}
