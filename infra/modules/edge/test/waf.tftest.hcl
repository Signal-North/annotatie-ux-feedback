# The web ACL's rules, with a mock provider (no AWS). Run from infra/modules/edge:
#   tofu init -backend=false && tofu test -test-directory=test

mock_provider "aws" {
  mock_data "aws_route53_zone" {
    defaults = {
      zone_id = "Z0000000000000"
    }
  }
}

mock_provider "cloudflare" {}

variables {
  edge_provider           = "aws"
  waf_enabled             = true
  name                    = "annotatie"
  domain_name             = "feedback.example.com"
  route53_zone            = "example.com"
  rate_limit_per_5min     = 150
  common_rules_count_only = ["SizeRestrictions_BODY", "CrossSiteScripting_BODY"]
}

run "loopback_rules_count_in_the_group_and_block_outside_oauth" {
  command = plan

  variables {
    oauth_loopback_rules = {
      GenericRFI_BODY           = "awswaf:managed:aws:core-rule-set:GenericRFI_Body"
      GenericRFI_QUERYARGUMENTS = "awswaf:managed:aws:core-rule-set:GenericRFI_QueryArguments"
    }
  }

  assert {
    condition = toset([
      for o in one([for r in aws_wafv2_web_acl.this[0].rule : r if r.name == "aws-common-rule-set"]).statement[0].managed_rule_group_statement[0].rule_action_override : o.name
    ]) == toset(["SizeRestrictions_BODY", "CrossSiteScripting_BODY", "GenericRFI_BODY", "GenericRFI_QUERYARGUMENTS"])
    error_message = "the common rule set must count both the size/XSS rules and the loopback rules"
  }

  assert {
    condition     = one([for r in aws_wafv2_web_acl.this[0].rule : r.priority if r.name == "oauth-loopback"]) == 15
    error_message = "oauth-loopback must run after the common rule set (10) and before the rate limit (20)"
  }

  assert {
    condition = toset([
      for s in one([for r in aws_wafv2_web_acl.this[0].rule : r if r.name == "oauth-loopback"]).statement[0].and_statement[0].statement[0].or_statement[0].statement : s.label_match_statement[0].key
    ]) == toset(["awswaf:managed:aws:core-rule-set:GenericRFI_Body", "awswaf:managed:aws:core-rule-set:GenericRFI_QueryArguments"])
    error_message = "oauth-loopback must match the labels of the loopback rules"
  }

  assert {
    condition     = one([for r in aws_wafv2_web_acl.this[0].rule : r if r.name == "oauth-loopback"]).statement[0].and_statement[0].statement[1].not_statement[0].statement[0].byte_match_statement[0].search_string == "/oauth/"
    error_message = "oauth-loopback must exempt only paths under /oauth/"
  }
}

run "no_loopback_rules_means_no_extra_rule" {
  command = plan

  assert {
    condition     = length([for r in aws_wafv2_web_acl.this[0].rule : r if r.name == "oauth-loopback"]) == 0
    error_message = "without loopback rules there is no oauth-loopback rule"
  }
}

run "free_plan_mode_only_counts_and_adds_no_rule" {
  command = plan

  variables {
    oauth_loopback_path_scoped = false
    oauth_loopback_rules = {
      GenericRFI_BODY           = "awswaf:managed:aws:core-rule-set:GenericRFI_Body"
      GenericRFI_QUERYARGUMENTS = "awswaf:managed:aws:core-rule-set:GenericRFI_QueryArguments"
    }
  }

  assert {
    condition     = length([for r in aws_wafv2_web_acl.this[0].rule : r if r.name == "oauth-loopback"]) == 0
    error_message = "a Free-plan ACL must not carry the label-match rule"
  }

  assert {
    condition = toset([
      for o in one([for r in aws_wafv2_web_acl.this[0].rule : r if r.name == "aws-common-rule-set"]).statement[0].managed_rule_group_statement[0].rule_action_override : o.name
    ]) == toset(["SizeRestrictions_BODY", "CrossSiteScripting_BODY", "GenericRFI_BODY", "GenericRFI_QUERYARGUMENTS"])
    error_message = "the loopback rules must still count"
  }
}

run "one_loopback_rule_is_refused" {
  command = plan

  variables {
    oauth_loopback_rules = {
      GenericRFI_BODY = "awswaf:managed:aws:core-rule-set:GenericRFI_Body"
    }
  }

  expect_failures = [var.oauth_loopback_rules]
}
