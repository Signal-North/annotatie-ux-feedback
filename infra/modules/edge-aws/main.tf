# The edge entirely in AWS (fork: no Cloudflare). The hostname's public Route 53 zone already exists in
# the account and is looked up, never created. The CloudFront certificate (free, ACM, us-east-1: pass the
# us-east-1 provider as "aws") is validated by DNS records in that zone. The web ACL every public
# distribution carries is here too: AWS managed common rule set plus a per-IP rate limit, logging off; the
# common set's loopback-URL rules are lifted under /oauth/ only, so native clients can sign in.

terraform {
  required_providers {
    aws = {
      source = "hashicorp/aws"
    }
  }
}

variable "name" {
  type = string
}

variable "domain_name" {
  type = string
}

variable "route53_zone" {
  description = "The existing public hosted zone that holds domain_name, e.g. example.com."
  type        = string
}

variable "rate_limit_per_5min" {
  description = "Requests one IP may make in any 5 minutes before WAF blocks it."
  type        = number
}

variable "common_rules_count_only" {
  description = "Rules of AWSManagedRulesCommonRuleSet that only count (log a metric) instead of blocking."
  type        = list(string)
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

# ---------------------------------------------------------------- DNS zone and certificate
data "aws_route53_zone" "this" {
  name         = var.route53_zone
  private_zone = false
}

resource "aws_acm_certificate" "this" {
  domain_name       = var.domain_name
  validation_method = "DNS"
  lifecycle {
    create_before_destroy = true
    precondition {
      condition     = endswith(var.domain_name, ".${var.route53_zone}")
      error_message = "domain_name must be a name inside route53_zone."
    }
  }
}

resource "aws_route53_record" "validation" {
  for_each = {
    for o in aws_acm_certificate.this.domain_validation_options : o.domain_name => o
  }
  zone_id         = data.aws_route53_zone.this.zone_id
  name            = each.value.resource_record_name
  type            = each.value.resource_record_type
  records         = [each.value.resource_record_value]
  ttl             = 300
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "this" {
  certificate_arn         = aws_acm_certificate.this.arn
  validation_record_fqdns = [for r in aws_route53_record.validation : r.fqdn]
}

# ---------------------------------------------------------------- WAF (scope CLOUDFRONT, us-east-1)
locals {
  waf_metric = replace("${var.name}-edge", "-", "_")
}

resource "aws_wafv2_web_acl" "this" {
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

  # No aws_wafv2_web_acl_logging_configuration: WAF logging is off (D-679).
  visibility_config {
    cloudwatch_metrics_enabled = true
    metric_name                = local.waf_metric
    sampled_requests_enabled   = true
  }
}

output "certificate_arn" {
  value = aws_acm_certificate_validation.this.certificate_arn
}

output "route53_zone_id" {
  value = data.aws_route53_zone.this.zone_id
}

output "web_acl_arn" {
  value = aws_wafv2_web_acl.this.arn
}
