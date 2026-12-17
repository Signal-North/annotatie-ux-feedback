# The edge: the CloudFront certificate (free, ACM in us-east-1: pass the us-east-1 provider as "aws"), the DNS
# that validates it, and optionally the web ACL the distribution carries.
#
# edge_provider chooses where the hostname's DNS lives:
#   "cloudflare" (default) - validation CNAMEs in a Cloudflare zone (needs CLOUDFLARE_API_TOKEN).
#   "aws"                  - validation records in an existing public Route 53 zone in the account, looked up,
#                            never created. Needs no Cloudflare token: no Cloudflare resource or data source
#                            is planned in this mode.
#
# waf_enabled (default false) adds a CLOUDFRONT-scope web ACL: the AWS managed common rule set plus a per-IP rate
# limit, logging off. The common set's loopback-URL rules can be lifted under /oauth/ only, so native clients
# can sign in (oauth_loopback_rules).
#
# Both modes keep the same addresses for what they share (aws_acm_certificate.this,
# aws_acm_certificate_validation.this), so a deployment of either mode plans with no changes.

terraform {
  required_providers {
    aws = {
      source = "hashicorp/aws"
    }
    cloudflare = {
      source = "cloudflare/cloudflare"
    }
  }
}

variable "edge_provider" {
  description = "Where the hostname's DNS lives: \"cloudflare\" or \"aws\" (Route 53)."
  type        = string
  default     = "cloudflare"
  validation {
    condition     = contains(["cloudflare", "aws"], var.edge_provider)
    error_message = "edge_provider must be \"cloudflare\" or \"aws\"."
  }
}

variable "name" {
  description = "Name prefix for the web ACL."
  type        = string
  default     = "annotatie"
}

variable "domain_name" {
  type = string
}

variable "cloudflare_zone" {
  description = "edge_provider = \"cloudflare\": the Cloudflare zone that holds domain_name."
  type        = string
  default     = null
}

variable "route53_zone" {
  description = "edge_provider = \"aws\": the existing public hosted zone that holds domain_name, e.g. example.com."
  type        = string
  default     = null
}

variable "waf_enabled" {
  description = "Create the web ACL (web_acl_arn). false = none, web_acl_arn is null."
  type        = bool
  default     = false
}

variable "rate_limit_per_5min" {
  description = "Requests one IP may make in any 5 minutes before WAF blocks it."
  type        = number
  default     = 150
}

variable "common_rules_count_only" {
  description = "Rules of AWSManagedRulesCommonRuleSet that only count (log a metric) instead of blocking."
  type        = list(string)
  default     = []
}

variable "oauth_loopback_rules" {
  description = "Rules of AWSManagedRulesCommonRuleSet (rule name => the label it adds) that count inside the group and are re-applied by the oauth-loopback rule everywhere except under /oauth/, where a native client's loopback redirect URI (RFC 8252) is legitimate."
  type        = map(string)
  default     = {}
  validation {
    condition     = length(var.oauth_loopback_rules) != 1
    error_message = "Give none or at least two rules (the label check is an OR of two or more statements)."
  }
}

variable "oauth_loopback_path_scoped" {
  description = "true: the oauth_loopback_rules still block on every path but /oauth/ (a label-match rule). false: they only count, on every path. The CloudFront flat-rate Free plan refuses the label-match rule (WAFFeatureNotIncludedInPricingPlanException), so a Free-plan web ACL must use false."
  type        = bool
  default     = true
}

locals {
  cloudflare = var.edge_provider == "cloudflare"
  aws        = var.edge_provider == "aws"
}

# ---------------------------------------------------------------- certificate (both modes)
resource "aws_acm_certificate" "this" {
  domain_name       = var.domain_name
  validation_method = "DNS"
  lifecycle {
    create_before_destroy = true
    precondition {
      condition     = local.cloudflare ? var.cloudflare_zone != null : var.route53_zone != null
      error_message = "Set cloudflare_zone (edge_provider = \"cloudflare\") or route53_zone (edge_provider = \"aws\")."
    }
    precondition {
      condition     = !local.aws || endswith(var.domain_name, ".${coalesce(var.route53_zone, "-")}")
      error_message = "domain_name must be a name inside route53_zone."
    }
  }
}

resource "aws_acm_certificate_validation" "this" {
  certificate_arn = aws_acm_certificate.this.arn
  validation_record_fqdns = (local.aws
    ? [for r in aws_route53_record.validation : r.fqdn]
    : [for r in cloudflare_dns_record.validation : r.name]
  )
}

# ---------------------------------------------------------------- DNS in Cloudflare
data "cloudflare_zone" "this" {
  count = local.cloudflare ? 1 : 0
  filter = {
    name = var.cloudflare_zone
  }
}

resource "cloudflare_dns_record" "validation" {
  for_each = local.cloudflare ? {
    for o in aws_acm_certificate.this.domain_validation_options : o.domain_name => o
  } : {}
  zone_id = data.cloudflare_zone.this[0].id
  name    = trimsuffix(each.value.resource_record_name, ".")
  type    = each.value.resource_record_type
  content = trimsuffix(each.value.resource_record_value, ".")
  ttl     = 300
  proxied = false
  comment = "ACM validation for ${var.domain_name}, managed by OpenTofu"
}

# ---------------------------------------------------------------- DNS in Route 53
data "aws_route53_zone" "this" {
  count        = local.aws ? 1 : 0
  name         = var.route53_zone
  private_zone = false
}

resource "aws_route53_record" "validation" {
  for_each = local.aws ? {
    for o in aws_acm_certificate.this.domain_validation_options : o.domain_name => o
  } : {}
  zone_id         = data.aws_route53_zone.this[0].zone_id
  name            = each.value.resource_record_name
  type            = each.value.resource_record_type
  records         = [each.value.resource_record_value]
  ttl             = 300
  allow_overwrite = true
}

# ---------------------------------------------------------------- WAF (scope CLOUDFRONT, us-east-1)
locals {
  waf_metric = replace("${var.name}-edge", "-", "_")
}

resource "aws_wafv2_web_acl" "this" {
  count       = var.waf_enabled ? 1 : 0
  name        = "${var.name}-edge"
  description = "Annotatie CloudFront: AWS common rule set and a per-IP rate limit"
  scope       = "CLOUDFRONT"

  default_action {
    allow {}
  }

  rule {
    name     = "aws-common-rule-set"
    priority = 10

    override_action {
      none {}
    }

    statement {
      managed_rule_group_statement {
        vendor_name = "AWS"
        name        = "AWSManagedRulesCommonRuleSet"

        dynamic "rule_action_override" {
          for_each = setunion(toset(var.common_rules_count_only), toset(keys(var.oauth_loopback_rules)))
          content {
            name = rule_action_override.value
            action_to_use {
              count {}
            }
          }
        }
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${local.waf_metric}_common"
      sampled_requests_enabled   = true
    }
  }

  # The oauth_loopback_rules count inside the group above; this re-blocks what they match on every path but
  # /oauth/ (register, authorize, token), where Claude Code and other native clients send http://localhost
  # redirect URIs. Priority 15: after the group has labelled the request, before the rate limit.
  dynamic "rule" {
    for_each = var.oauth_loopback_path_scoped && length(var.oauth_loopback_rules) > 0 ? [1] : []
    content {
      name     = "oauth-loopback"
      priority = 15

      action {
        block {}
      }

      statement {
        and_statement {
          statement {
            or_statement {
              dynamic "statement" {
                for_each = var.oauth_loopback_rules
                content {
                  label_match_statement {
                    scope = "LABEL"
                    key   = statement.value
                  }
                }
              }
            }
          }
          statement {
            not_statement {
              statement {
                byte_match_statement {
                  search_string         = "/oauth/"
                  positional_constraint = "STARTS_WITH"
                  field_to_match {
                    uri_path {}
                  }
                  text_transformation {
                    priority = 0
                    type     = "NONE"
                  }
                }
              }
            }
          }
        }
      }

      visibility_config {
        cloudwatch_metrics_enabled = true
        metric_name                = "${local.waf_metric}_oauth_loopback"
        sampled_requests_enabled   = true
      }
    }
  }

  rule {
    name     = "ip-rate-limit"
    priority = 20

    action {
      block {}
    }

    statement {
      rate_based_statement {
        limit                 = var.rate_limit_per_5min
        aggregate_key_type    = "IP"
        evaluation_window_sec = 300
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${local.waf_metric}_rate"
      sampled_requests_enabled   = true
    }
  }

  # No aws_wafv2_web_acl_logging_configuration: WAF logging is off.
  visibility_config {
    cloudwatch_metrics_enabled = true
    metric_name                = local.waf_metric
    sampled_requests_enabled   = true
  }
}

# Deployments of the all-AWS edge made before waf_enabled existed had exactly one web ACL here. A web ACL
# subscribed to the CloudFront Free plan cannot be dropped, so it keeps its identity: this only renames it in
# state. A state without it (every Cloudflare deployment) is not affected.
moved {
  from = aws_wafv2_web_acl.this
  to   = aws_wafv2_web_acl.this[0]
}

output "certificate_arn" {
  value = aws_acm_certificate_validation.this.certificate_arn
}

output "cloudflare_zone_id" {
  description = "null unless edge_provider = \"cloudflare\"."
  value       = local.cloudflare ? data.cloudflare_zone.this[0].id : null
}

output "route53_zone_id" {
  description = "null unless edge_provider = \"aws\"."
  value       = local.aws ? data.aws_route53_zone.this[0].zone_id : null
}

output "web_acl_arn" {
  description = "null unless waf_enabled."
  value       = var.waf_enabled ? aws_wafv2_web_acl.this[0].arn : null
}

output "web_acl_rule_names" {
  description = "The web ACL's rule names; empty unless waf_enabled."
  value       = var.waf_enabled ? sort([for r in aws_wafv2_web_acl.this[0].rule : r.name]) : []
}
