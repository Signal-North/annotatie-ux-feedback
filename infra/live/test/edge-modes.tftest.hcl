# The live root planned in both edge modes with mock providers (no AWS, no Cloudflare, no state).
# Run from infra/live: tofu init -backend=false && tofu test -test-directory=test
# Every switch is set here, so a deployment's infra/live/deployment.auto.tfvars (which tofu test also reads)
# does not change what the runs test.

mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = {
      account_id = "111111111111"
    }
  }
  mock_data "aws_partition" {
    defaults = {
      partition = "aws"
    }
  }
  # Real providers validate policies and ARNs even when mocked: give them well-formed values.
  mock_data "aws_iam_policy_document" {
    defaults = {
      json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}"
    }
  }
  mock_resource "aws_iam_role" {
    defaults = {
      arn = "arn:aws:iam::111111111111:role/annotatie-test"
    }
  }
  mock_resource "aws_lambda_alias" {
    defaults = {
      arn = "arn:aws:lambda:eu-west-2:111111111111:function:annotatie-test:live"
    }
  }
  mock_resource "aws_lambda_function" {
    defaults = {
      arn = "arn:aws:lambda:eu-west-2:111111111111:function:annotatie-test"
    }
  }
  mock_resource "aws_apigatewayv2_api" {
    defaults = {
      execution_arn = "arn:aws:execute-api:eu-west-2:111111111111:abcdef1234"
    }
  }
  mock_resource "aws_sns_topic" {
    defaults = {
      arn = "arn:aws:sns:eu-west-2:111111111111:annotatie-alarms"
    }
  }
  mock_resource "aws_cloudfront_function" {
    defaults = {
      arn = "arn:aws:cloudfront::111111111111:function/test"
    }
  }
}

mock_provider "aws" {
  alias = "us_east_1"
  mock_resource "aws_acm_certificate" {
    defaults = {
      arn = "arn:aws:acm:us-east-1:111111111111:certificate/00000000-0000-0000-0000-000000000000"
      domain_validation_options = [{
        domain_name           = "feedback.example.com"
        resource_record_name  = "_x1.feedback.example.com."
        resource_record_type  = "CNAME"
        resource_record_value = "_x2.acm-validations.aws."
      }]
    }
  }
  mock_resource "aws_wafv2_web_acl" {
    defaults = {
      arn = "arn:aws:wafv2:us-east-1:111111111111:global/webacl/annotatie-edge/00000000-0000-0000-0000-000000000000"
    }
  }
  mock_data "aws_route53_zone" {
    defaults = {
      zone_id = "Z0000000000000"
    }
  }
}

mock_provider "cloudflare" {}
mock_provider "random" {}
mock_provider "archive" {}

variables {
  domain_name                 = "feedback.example.com"
  edge_provider               = "cloudflare"
  route53_zone                = null
  waf_enabled                 = false
  origin_lock                 = false
  origin_secret_rotated       = ""
  cloudfront_free_plan        = false
  cloudfront_free_plan_layout = false
  cloudfront_ipv6             = true
}

run "defaults_are_todays_cloudflare_edge" {
  command = plan

  assert {
    condition     = length(cloudflare_dns_record.site) == 1 && length(aws_route53_record.site) == 0
    error_message = "default: the site record is in Cloudflare"
  }

  assert {
    condition     = module.edge.web_acl_arn == null && length(aws_pricingplanmanager_subscription.cdn) == 0
    error_message = "default: no web ACL and no Free plan"
  }

  assert {
    condition     = length(random_password.origin) == 0 && !contains(keys(local.edge_env), "ORIGIN_SECRET")
    error_message = "default: no origin lock, the Lambdas get today's environment"
  }

  assert {
    condition     = local.edge_env == local.app_env
    error_message = "default: the Lambda environment is exactly today's"
  }
}

run "aws_edge_with_waf_origin_lock_and_free_plan" {
  command = plan

  variables {
    edge_provider               = "aws"
    route53_zone                = "example.com"
    waf_enabled                 = true
    origin_lock                 = true
    origin_secret_rotated       = "2026-12-12"
    cloudfront_free_plan        = true
    cloudfront_free_plan_layout = true
  }

  assert {
    condition     = length(cloudflare_dns_record.site) == 0 && toset(keys(aws_route53_record.site)) == toset(["A", "AAAA"])
    error_message = "aws: A and AAAA aliases in Route 53, nothing in Cloudflare"
  }

  assert {
    condition     = module.edge.web_acl_arn != null && length(aws_pricingplanmanager_subscription.cdn) == 1
    error_message = "aws: web ACL and Free plan subscription"
  }

  assert {
    condition     = toset(module.edge.web_acl_rule_names) == toset(["aws-common-rule-set", "ip-rate-limit"])
    error_message = "Free plan: the web ACL carries no label-match rule (the plan refuses it)"
  }

  assert {
    condition     = length(random_password.origin) == 1 && contains(keys(local.edge_env), "ORIGIN_SECRET")
    error_message = "origin lock: one secret, passed to the Lambdas"
  }
}

run "waf_without_the_plan_keeps_the_path_scoped_rule" {
  command = plan

  variables {
    waf_enabled = true
  }

  assert {
    condition     = toset(module.edge.web_acl_rule_names) == toset(["aws-common-rule-set", "ip-rate-limit", "oauth-loopback"])
    error_message = "WAF off the Free plan: the loopback rules still block outside /oauth/"
  }
}

run "aws_edge_ipv4_only_has_no_aaaa" {
  command = plan

  variables {
    edge_provider   = "aws"
    route53_zone    = "example.com"
    cloudfront_ipv6 = false
  }

  assert {
    condition     = toset(keys(aws_route53_record.site)) == toset(["A"])
    error_message = "IPv4 only: an A alias and no AAAA"
  }
}

run "free_plan_needs_the_waf" {
  command = plan

  variables {
    cloudfront_free_plan = true
  }

  expect_failures = [aws_pricingplanmanager_subscription.cdn]
}

run "aws_edge_needs_a_route53_zone" {
  command = plan

  variables {
    edge_provider = "aws"
  }

  expect_failures = [var.route53_zone]
}
