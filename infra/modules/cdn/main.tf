# One CloudFront distribution: static files (portal, widget SDK) from S3; /api/*, /oauth/*,
# /.well-known/* and /mcp to the HTTP API, uncached.
#
# Two layouts, chosen by cloudfront_free_plan_layout. Off (default): seven behaviours, and the static and
# SDK headers from two custom response-headers policies. On: the five behaviours and AWS-managed policies
# that CloudFront's flat-rate Free plan allows, with the same headers set by one viewer-response
# CloudFront Function. Both layouts take their headers from local.response_headers.

variable "name" {
  type = string
}

variable "domain_name" {
  type = string
}

variable "certificate_arn" {
  type = string
}

variable "static_bucket_regional_dns" {
  type = string
}

variable "api_origin_domain" {
  type = string
}

variable "captures_origin" {
  description = "https://<captures bucket regional host>: presigned capture images load from there."
  type        = string
}

variable "ipv6_enabled" {
  description = "Serve the distribution over IPv6 as well as IPv4. false = IPv4 only: clients on a network whose IPv6 route to CloudFront drops connections (seen 17 Dec 2026: ECONNRESET on most IPv6 TLS handshakes to every CloudFront host, IPv4 clean) cannot be sent down it."
  type        = bool
  default     = true
}

variable "web_acl_arn" {
  description = "WAF web ACL (scope CLOUDFRONT) for the distribution. null = none."
  type        = string
  default     = null
}

variable "origin_lock" {
  description = "Send origin_secret to the API origin as x-origin-verify (the Lambdas refuse requests without it)."
  type        = bool
  default     = false
}

variable "origin_secret" {
  type      = string
  default   = ""
  sensitive = true
}

variable "price_class" {
  description = "CloudFront price class. The flat-rate Free plan refuses any but PriceClass_All (\"not eligible for this subscription tier\"), so the root passes PriceClass_All when it subscribes."
  type        = string
  default     = "PriceClass_100"
}

variable "cloudfront_free_plan_layout" {
  description = "Shape the distribution to fit CloudFront's flat-rate Free plan: five behaviours (/mcp and /mcp/* become /mcp*, /sdk/* is served by the default) and no custom response-headers policies (a viewer-response CloudFront Function sets the same headers). false = the seven-behaviour layout with two response-headers policies. Subscribing to the plan is not part of this module."
  type        = bool
  default     = false
}

locals {
  # AWS managed policies (fixed ids).
  caching_optimized          = "658327ea-f89d-4fab-a63d-7e88639e58f6"
  caching_disabled           = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"
  all_viewer_except_host     = "b689b0a8-53d0-40ab-baf2-68738e2966ac"
  security_headers_policy_id = "67f7725c-6f97-4210-82d7-5512b31e9d03"
  static_origin_id           = "static"
  api_origin_id              = "api"
}

resource "aws_cloudfront_origin_access_control" "static" {
  name                              = "${var.name}-static"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

# S3 behind OAC has no folder index: "/board/" would be a 403. Map any path ending in "/" (or with no
# file extension) to its index.html. Billed per request (2M/month free), no fixed cost.
resource "aws_cloudfront_function" "index" {
  name    = "${var.name}-dir-index"
  runtime = "cloudfront-js-2.0"
  comment = "Serve index.html for folder paths"
  publish = true
  code    = <<-JS
    function handler(event) {
      var r = event.request;
      if (r.uri.endsWith('/')) { r.uri += 'index.html'; }
      else if (!r.uri.split('/').pop().includes('.')) { r.uri += '/index.html'; }
      return r;
    }
  JS
}

# Every response header the distribution sets on static files, defined once. Names are lower case, values
# exact. Both layouts use this map: the response-headers policies below are built from it, and so is the
# viewer-response function of the Free-plan layout.
#
# static: the portal. The managed security set plus a strict CSP (no inline script; styles inline for the
# page-copy viewer; images also from the captures bucket by presigned URL). The portal also hosts the
# widget for Annotatie's own site, whose captures upload straight to the bucket by presigned POST.
#
# sdk (/sdk/*): the widget script loaded by customers' pages. No frame or CSP headers that would mean
# anything there, but cross-origin readable so integrity checks work.
locals {
  response_headers = {
    static = {
      "content-security-policy" = join("; ", [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob: ${var.captures_origin}",
        "connect-src 'self' ${var.captures_origin}",
        "worker-src 'self'",
        "manifest-src 'self'",
        "frame-src 'self' blob:",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'self'",
        "frame-ancestors 'none'",
      ])
      "x-content-type-options"    = "nosniff"
      "x-frame-options"           = "DENY"
      "referrer-policy"           = "strict-origin-when-cross-origin"
      "strict-transport-security" = "max-age=31536000"
    }
    sdk = {
      "access-control-allow-origin"  = "*"
      "access-control-allow-methods" = "GET, HEAD"
      "access-control-allow-headers" = "*"
      "x-content-type-options"       = "nosniff"
      "strict-transport-security"    = "max-age=31536000"
    }
  }

  # HSTS as the policies take it: max-age in seconds, no includeSubDomains, no preload.
  hsts_max_age = { for k, h in local.response_headers : k => tonumber(regex("^max-age=([0-9]+)$", h["strict-transport-security"])[0]) }
}

moved {
  from = aws_cloudfront_response_headers_policy.static
  to   = aws_cloudfront_response_headers_policy.static[0]
}

moved {
  from = aws_cloudfront_response_headers_policy.sdk
  to   = aws_cloudfront_response_headers_policy.sdk[0]
}

# Default layout: the portal's headers as a response-headers policy.
resource "aws_cloudfront_response_headers_policy" "static" {
  count   = var.cloudfront_free_plan_layout ? 0 : 1
  name    = "${var.name}-static"
  comment = "Security headers and CSP for the portal"

  security_headers_config {
    content_security_policy {
      override                = true
      content_security_policy = local.response_headers.static["content-security-policy"]
    }
    content_type_options {
      override = true
    }
    frame_options {
      frame_option = local.response_headers.static["x-frame-options"]
      override     = true
    }
    referrer_policy {
      referrer_policy = local.response_headers.static["referrer-policy"]
      override        = true
    }
    strict_transport_security {
      access_control_max_age_sec = local.hsts_max_age.static
      include_subdomains         = false
      override                   = true
    }
  }
}

# Default layout: the widget SDK's headers as a response-headers policy.
resource "aws_cloudfront_response_headers_policy" "sdk" {
  count   = var.cloudfront_free_plan_layout ? 0 : 1
  name    = "${var.name}-sdk"
  comment = "Widget SDK: CORS-readable, nosniff"

  cors_config {
    access_control_allow_credentials = false
    access_control_allow_headers {
      items = [local.response_headers.sdk["access-control-allow-headers"]]
    }
    access_control_allow_methods {
      items = split(", ", local.response_headers.sdk["access-control-allow-methods"])
    }
    access_control_allow_origins {
      items = [local.response_headers.sdk["access-control-allow-origin"]]
    }
    origin_override = true
  }

  security_headers_config {
    content_type_options {
      override = true
    }
    strict_transport_security {
      access_control_max_age_sec = local.hsts_max_age.sdk
      include_subdomains         = false
      override                   = true
    }
  }
}

# Free-plan layout: the same headers from one viewer-response function on the default behaviour, which
# also serves /sdk/*. Billed per request on pay as you go (2M/month free), no fixed cost.
resource "aws_cloudfront_function" "response_headers" {
  count   = var.cloudfront_free_plan_layout ? 1 : 0
  name    = "${var.name}-response-headers"
  runtime = "cloudfront-js-2.0"
  comment = "Security, CSP and SDK CORS headers (Free-plan layout)"
  publish = true
  code    = templatefile("${path.module}/response-headers.js.tftpl", { headers = jsonencode(local.response_headers) })
}

locals {
  # The Free plan allows five behaviours: /mcp and /mcp/* become /mcp* (it also matches /mcpX, which the
  # API answers with 404), and /sdk/* is served by the default behaviour.
  api_paths = var.cloudfront_free_plan_layout ? ["/api/*", "/oauth/*", "/.well-known/*", "/mcp*"] : ["/api/*", "/oauth/*", "/.well-known/*", "/mcp", "/mcp/*"]
}

resource "aws_cloudfront_distribution" "this" {
  enabled             = true
  comment             = "${var.name} (${var.domain_name})"
  aliases             = [var.domain_name]
  default_root_object = "index.html"
  http_version        = "http2and3"
  is_ipv6_enabled     = var.ipv6_enabled
  price_class         = var.price_class
  web_acl_id          = var.web_acl_arn

  origin {
    origin_id                = local.static_origin_id
    domain_name              = var.static_bucket_regional_dns
    origin_access_control_id = aws_cloudfront_origin_access_control.static.id
  }

  origin {
    origin_id   = local.api_origin_id
    domain_name = var.api_origin_domain
    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "https-only"
      origin_ssl_protocols   = ["TLSv1.2"]
    }

    # Origin lock: CloudFront replaces any viewer header of the same name with this value.
    dynamic "custom_header" {
      for_each = var.origin_lock ? [1] : []
      content {
        name  = "x-origin-verify"
        value = var.origin_secret
      }
    }
  }

  default_cache_behavior {
    target_origin_id           = local.static_origin_id
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD", "OPTIONS"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = local.caching_optimized
    response_headers_policy_id = var.cloudfront_free_plan_layout ? null : aws_cloudfront_response_headers_policy.static[0].id

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.index.arn
    }

    dynamic "function_association" {
      for_each = aws_cloudfront_function.response_headers
      content {
        event_type   = "viewer-response"
        function_arn = function_association.value.arn
      }
    }
  }

  dynamic "ordered_cache_behavior" {
    for_each = local.api_paths
    content {
      path_pattern               = ordered_cache_behavior.value
      target_origin_id           = local.api_origin_id
      viewer_protocol_policy     = "https-only"
      allowed_methods            = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
      cached_methods             = ["GET", "HEAD"]
      compress                   = true
      cache_policy_id            = local.caching_disabled
      origin_request_policy_id   = local.all_viewer_except_host
      response_headers_policy_id = local.security_headers_policy_id
    }
  }

  dynamic "ordered_cache_behavior" {
    for_each = aws_cloudfront_response_headers_policy.sdk
    content {
      path_pattern               = "/sdk/*"
      target_origin_id           = local.static_origin_id
      viewer_protocol_policy     = "redirect-to-https"
      allowed_methods            = ["GET", "HEAD", "OPTIONS"]
      cached_methods             = ["GET", "HEAD"]
      compress                   = true
      cache_policy_id            = local.caching_optimized
      response_headers_policy_id = ordered_cache_behavior.value.id
    }
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    acm_certificate_arn      = var.certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }
}

output "distribution_id" {
  value = aws_cloudfront_distribution.this.id
}

output "distribution_arn" {
  value = aws_cloudfront_distribution.this.arn
}

output "distribution_domain_name" {
  value = aws_cloudfront_distribution.this.domain_name
}

output "distribution_hosted_zone_id" {
  value = aws_cloudfront_distribution.this.hosted_zone_id
}

output "response_headers" {
  description = "The headers each path set carries, in either layout: { static = {...}, sdk = {...} }. The deploy smoke test checks the live responses against it."
  value       = local.response_headers
}
