# The edge in both modes, with mock providers (no AWS, no Cloudflare). Run from infra/modules/edge:
#   tofu init -backend=false && tofu test -test-directory=test

mock_provider "aws" {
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

  mock_data "aws_route53_zone" {
    defaults = {
      zone_id = "Z0000000000000"
    }
  }
}

mock_provider "cloudflare" {
  mock_data "cloudflare_zone" {
    defaults = {
      id = "0123456789abcdef0123456789abcdef"
    }
  }
}

variables {
  domain_name = "feedback.example.com"
}

run "default_is_cloudflare_without_waf" {
  command = plan

  variables {
    cloudflare_zone = "example.com"
  }

  assert {
    condition     = length(data.cloudflare_zone.this) == 1 && length(data.aws_route53_zone.this) == 0
    error_message = "cloudflare mode: the Cloudflare zone is looked up, Route 53 is not"
  }

  assert {
    condition     = length(cloudflare_dns_record.validation) == 1 && length(aws_route53_record.validation) == 0
    error_message = "cloudflare mode: validation records in Cloudflare only"
  }

  assert {
    condition     = length(aws_wafv2_web_acl.this) == 0 && output.web_acl_arn == null
    error_message = "default: no web ACL"
  }

  assert {
    condition     = output.route53_zone_id == null && output.cloudflare_zone_id == "0123456789abcdef0123456789abcdef"
    error_message = "cloudflare mode: only the Cloudflare zone id is output"
  }
}

run "aws_mode_uses_route53_and_no_cloudflare" {
  command = plan

  variables {
    edge_provider = "aws"
    route53_zone  = "example.com"
  }

  assert {
    condition     = length(data.cloudflare_zone.this) == 0 && length(cloudflare_dns_record.validation) == 0
    error_message = "aws mode: nothing in Cloudflare (no token needed)"
  }

  assert {
    condition     = length(aws_route53_record.validation) == 1 && output.route53_zone_id == "Z0000000000000"
    error_message = "aws mode: validation records in the Route 53 zone"
  }

  assert {
    condition     = output.cloudflare_zone_id == null && output.web_acl_arn == null
    error_message = "aws mode alone adds no web ACL"
  }
}

run "aws_mode_refuses_a_name_outside_the_zone" {
  command = plan

  variables {
    edge_provider = "aws"
    route53_zone  = "example.org"
  }

  expect_failures = [aws_acm_certificate.this]
}

run "unknown_provider_is_refused" {
  command = plan

  variables {
    edge_provider = "gcp"
  }

  expect_failures = [var.edge_provider]
}

run "waf_works_with_either_dns" {
  command = plan

  variables {
    cloudflare_zone = "example.com"
    waf_enabled     = true
  }

  assert {
    condition     = length(aws_wafv2_web_acl.this) == 1 && aws_wafv2_web_acl.this[0].name == "annotatie-edge"
    error_message = "waf_enabled: one web ACL named <name>-edge"
  }
}
