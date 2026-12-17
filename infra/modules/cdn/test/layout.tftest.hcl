# Offline test of the two CloudFront layouts: a mock AWS provider, no credentials, nothing created.
# Run from infra/modules/cdn: tofu init -backend=false && tofu test -test-directory=test

mock_provider "aws" {
  # The distribution validates function ARNs; the mock's random strings are not ARNs.
  mock_resource "aws_cloudfront_function" {
    defaults = {
      arn = "arn:aws:cloudfront::111111111111:function/test"
    }
  }
}

variables {
  name                       = "annotatie"
  domain_name                = "feedback.example.test"
  certificate_arn            = "arn:aws:acm:us-east-1:111111111111:certificate/test"
  static_bucket_regional_dns = "static.s3.eu-west-2.amazonaws.com"
  api_origin_domain          = "api.execute-api.eu-west-2.amazonaws.com"
  captures_origin            = "https://captures.example.test"
}

run "switch_off_keeps_todays_layout" {
  command = apply

  assert {
    condition     = jsonencode(output.response_headers) == jsonencode(jsondecode(file("test/expected-headers.json")))
    error_message = "local.response_headers differs from test/expected-headers.json"
  }

  assert {
    condition     = length(aws_cloudfront_response_headers_policy.static) == 1 && length(aws_cloudfront_response_headers_policy.sdk) == 1
    error_message = "switch off: both custom response-headers policies must exist"
  }

  assert {
    condition     = length(aws_cloudfront_function.response_headers) == 0
    error_message = "switch off: no viewer-response function"
  }

  assert {
    condition     = aws_cloudfront_distribution.this.price_class == "PriceClass_100"
    error_message = "switch off: the price class must stay PriceClass_100"
  }

  assert {
    condition     = aws_cloudfront_distribution.this.web_acl_id == null && length(one([for o in aws_cloudfront_distribution.this.origin : o if o.origin_id == "api"]).custom_header) == 0
    error_message = "defaults: no web ACL and no origin-lock header"
  }

  assert {
    condition     = [for b in aws_cloudfront_distribution.this.ordered_cache_behavior : b.path_pattern] == ["/api/*", "/oauth/*", "/.well-known/*", "/mcp", "/mcp/*", "/sdk/*"]
    error_message = "switch off: the six ordered behaviours (seven with the default) must be today's, in today's order"
  }

  assert {
    condition     = [for f in aws_cloudfront_distribution.this.default_cache_behavior[0].function_association : f.event_type] == ["viewer-request"]
    error_message = "switch off: the default behaviour carries only the dir-index function"
  }

  assert {
    condition = (
      aws_cloudfront_distribution.this.default_cache_behavior[0].response_headers_policy_id == aws_cloudfront_response_headers_policy.static[0].id &&
      aws_cloudfront_distribution.this.ordered_cache_behavior[5].response_headers_policy_id == aws_cloudfront_response_headers_policy.sdk[0].id
    )
    error_message = "switch off: the default uses the static policy and /sdk/* the sdk policy"
  }

  # The policies are built from the map, with exactly today's values.
  assert {
    condition = (
      aws_cloudfront_response_headers_policy.static[0].security_headers_config[0].content_security_policy[0].content_security_policy == jsondecode(file("test/expected-headers.json")).static["content-security-policy"] &&
      aws_cloudfront_response_headers_policy.static[0].security_headers_config[0].frame_options[0].frame_option == "DENY" &&
      aws_cloudfront_response_headers_policy.static[0].security_headers_config[0].referrer_policy[0].referrer_policy == "strict-origin-when-cross-origin" &&
      aws_cloudfront_response_headers_policy.static[0].security_headers_config[0].strict_transport_security[0].access_control_max_age_sec == 31536000 &&
      aws_cloudfront_response_headers_policy.static[0].security_headers_config[0].strict_transport_security[0].include_subdomains == false &&
      length(aws_cloudfront_response_headers_policy.static[0].security_headers_config[0].content_type_options) == 1
    )
    error_message = "switch off: the static policy does not carry today's values"
  }

  assert {
    condition = (
      aws_cloudfront_response_headers_policy.sdk[0].cors_config[0].access_control_allow_origins[0].items == toset(["*"]) &&
      aws_cloudfront_response_headers_policy.sdk[0].cors_config[0].access_control_allow_methods[0].items == toset(["GET", "HEAD"]) &&
      aws_cloudfront_response_headers_policy.sdk[0].cors_config[0].access_control_allow_headers[0].items == toset(["*"]) &&
      aws_cloudfront_response_headers_policy.sdk[0].cors_config[0].access_control_allow_credentials == false &&
      aws_cloudfront_response_headers_policy.sdk[0].cors_config[0].origin_override == true &&
      aws_cloudfront_response_headers_policy.sdk[0].security_headers_config[0].strict_transport_security[0].access_control_max_age_sec == 31536000 &&
      length(aws_cloudfront_response_headers_policy.sdk[0].security_headers_config[0].content_type_options) == 1 &&
      length(aws_cloudfront_response_headers_policy.sdk[0].security_headers_config[0].content_security_policy) == 0 &&
      length(aws_cloudfront_response_headers_policy.sdk[0].security_headers_config[0].frame_options) == 0
    )
    error_message = "switch off: the sdk policy does not carry today's values"
  }
}

run "switch_on_fits_the_free_plan" {
  command = apply

  variables {
    cloudfront_free_plan_layout = true
  }

  assert {
    condition     = length(aws_cloudfront_response_headers_policy.static) == 0 && length(aws_cloudfront_response_headers_policy.sdk) == 0
    error_message = "switch on: no custom response-headers policies (Free allows AWS-managed ones only)"
  }

  assert {
    condition     = aws_cloudfront_distribution.this.price_class == "PriceClass_100"
    error_message = "switch on: the layout alone keeps the price class (the root sets PriceClass_All only when it subscribes)"
  }

  assert {
    condition     = [for b in aws_cloudfront_distribution.this.ordered_cache_behavior : b.path_pattern] == ["/api/*", "/oauth/*", "/.well-known/*", "/mcp*"]
    error_message = "switch on: four ordered behaviours, five with the default"
  }

  assert {
    condition     = alltrue([for b in aws_cloudfront_distribution.this.ordered_cache_behavior : b.response_headers_policy_id == "67f7725c-6f97-4210-82d7-5512b31e9d03"])
    error_message = "switch on: the API behaviours keep the AWS-managed SecurityHeadersPolicy"
  }

  assert {
    condition     = aws_cloudfront_distribution.this.default_cache_behavior[0].response_headers_policy_id == null || aws_cloudfront_distribution.this.default_cache_behavior[0].response_headers_policy_id == ""
    error_message = "switch on: the default behaviour has no response-headers policy"
  }

  assert {
    condition     = toset([for f in aws_cloudfront_distribution.this.default_cache_behavior[0].function_association : f.event_type]) == toset(["viewer-request", "viewer-response"])
    error_message = "switch on: the default behaviour carries the dir-index and the headers functions"
  }

  assert {
    condition = (
      length(aws_cloudfront_function.response_headers) == 1 &&
      aws_cloudfront_function.response_headers[0].runtime == "cloudfront-js-2.0" &&
      aws_cloudfront_function.response_headers[0].code == templatefile("response-headers.js.tftpl", { headers = jsonencode(jsondecode(file("test/expected-headers.json"))) })
    )
    error_message = "switch on: the function's code must be the template rendered with exactly test/expected-headers.json"
  }
}

# The web ACL and origin lock (both off by default) ride along with the Free-plan layout, as when subscribed.
run "switch_on_keeps_web_acl_and_origin_lock" {
  command = apply

  variables {
    cloudfront_free_plan_layout = true
    web_acl_arn                 = "arn:aws:wafv2:us-east-1:111111111111:global/webacl/test/00000000-0000-0000-0000-000000000000"
    origin_lock                 = true
    origin_secret               = "test-secret"
    price_class                 = "PriceClass_All"
  }

  assert {
    condition     = aws_cloudfront_distribution.this.price_class == "PriceClass_All"
    error_message = "subscribed: the Free plan refuses a distribution with a limited price class"
  }

  assert {
    condition     = one([for o in aws_cloudfront_distribution.this.origin : o if o.origin_id == "api"]).custom_header == toset([{ name = "x-origin-verify", value = "test-secret" }])
    error_message = "origin lock: the API origin carries x-origin-verify"
  }

  assert {
    condition     = aws_cloudfront_distribution.this.web_acl_id == var.web_acl_arn
    error_message = "switch on: the web ACL must stay attached"
  }

  assert {
    condition     = length(aws_cloudfront_distribution.this.ordered_cache_behavior) == 4
    error_message = "switch on: the Free-plan layout has four ordered behaviours plus the default"
  }

  assert {
    condition     = length(aws_cloudfront_response_headers_policy.static) == 0 && length(aws_cloudfront_response_headers_policy.sdk) == 0
    error_message = "switch on: no custom response-headers policies"
  }
}

run "ipv6_off_serves_ipv4_only" {
  command = apply

  variables {
    ipv6_enabled = false
  }

  assert {
    condition     = aws_cloudfront_distribution.this.is_ipv6_enabled == false
    error_message = "ipv6_enabled = false must turn IPv6 off on the distribution"
  }
}
