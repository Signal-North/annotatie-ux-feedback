variable "aws_region" {
  type    = string
  default = "eu-west-2"
}

variable "domain_name" {
  description = "The platform's hostname."
  type        = string
  default     = "annotatie.consulteasy.co.uk"
}

variable "edge_provider" {
  description = "Where the hostname's DNS lives: \"cloudflare\" (cloudflare_zone, token from SSM) or \"aws\" (an existing Route 53 zone in the account, route53_zone; no Cloudflare token needed)."
  type        = string
  default     = "cloudflare"
  validation {
    condition     = contains(["cloudflare", "aws"], var.edge_provider)
    error_message = "edge_provider must be \"cloudflare\" or \"aws\"."
  }
}

variable "cloudflare_zone" {
  description = "edge_provider = \"cloudflare\": the Cloudflare zone that holds domain_name."
  type        = string
  default     = "consulteasy.co.uk"
}

variable "route53_zone" {
  description = "edge_provider = \"aws\": the existing public Route 53 hosted zone (in this account) that holds domain_name."
  type        = string
  default     = null
  validation {
    condition     = var.edge_provider != "aws" || var.route53_zone != null
    error_message = "edge_provider = \"aws\" needs route53_zone."
  }
}

variable "cloudflare_proxied" {
  description = "Put Cloudflare's proxy in front (cost-register.md §5, option B). Needs the origin lock first; keep false."
  type        = bool
  default     = false
  validation {
    condition     = var.cloudflare_proxied == false
    error_message = "Proxy mode needs the origin-lock work (cost-register.md §5) before it can be turned on."
  }
}

variable "cloudfront_ipv6" {
  description = "Serve the site over IPv6 too (distribution IPv6 on, and with the AWS edge an AAAA record). false = IPv4 only: on 17 Dec 2026 a client network's IPv6 route to CloudFront reset most TLS handshakes (every CloudFront host, IPv4 clean), so Claude Code's connector sign-in, which needs several connections in a row, failed."
  type        = bool
  default     = true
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

variable "waf_enabled" {
  description = "Attach an AWS WAF web ACL (AWS common rule set and a per-IP rate limit) to the distribution. A web ACL has a fixed monthly cost unless the distribution is on the CloudFront flat-rate plan (docs/cost-register.md)."
  type        = bool
  default     = false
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

variable "waf_common_rules_count_only" {
  description = "Rules of AWSManagedRulesCommonRuleSet that only count instead of block (across the whole ACL: a path-scoped exception would need a third rule). SizeRestrictions_BODY would block any body over 8 KB (long feedback, MCP replies). CrossSiteScripting_BODY would block every report: POST /api/w/items carries the reported element's raw outerHTML (capture.part.outerHTML, up to 8 KB), and comments and agent replies are free text that may quote markup. The app validates sizes and treats all of it as data."
  type        = list(string)
  default     = ["SizeRestrictions_BODY", "CrossSiteScripting_BODY"]
}

variable "waf_oauth_loopback_rules" {
  description = "Rules of AWSManagedRulesCommonRuleSet (rule name => the label it adds) that still block everywhere except under /oauth/. Native clients such as Claude Code sign in with a loopback redirect URI (http://localhost:<port>/callback, RFC 8252) in the registration body, the authorize query and the token body; these rules read \"://localhost\" and \"://127.0.0.1\" as remote file inclusion or SSRF and blocked every step with a 403. The app's provider validates redirect URIs itself."
  type        = map(string)
  default = {
    GenericRFI_BODY                = "awswaf:managed:aws:core-rule-set:GenericRFI_Body"
    GenericRFI_QUERYARGUMENTS      = "awswaf:managed:aws:core-rule-set:GenericRFI_QueryArguments"
    EC2MetaDataSSRF_BODY           = "awswaf:managed:aws:core-rule-set:EC2MetaDataSSRF_Body"
    EC2MetaDataSSRF_QUERYARGUMENTS = "awswaf:managed:aws:core-rule-set:EC2MetaDataSSRF_QueryArguments"
  }
}

variable "origin_lock" {
  description = "CloudFront sends a generated secret to the API origin (x-origin-verify) and the Lambdas refuse any request without it, so the raw execute-api endpoint cannot be used to go around CloudFront and its WAF."
  type        = bool
  default     = false
}

variable "origin_secret_rotated" {
  description = "origin_lock: change this value (e.g. to today's date) to rotate the secret on the next deploy."
  type        = string
  default     = ""
}

variable "cloudfront_free_plan" {
  description = "Subscribe the distribution and its web ACL to the CloudFront flat-rate Free plan (needs waf_enabled; brings the Free-plan layout and PriceClass_All). Off until the account owner confirms a Free plan is available (3 per account): a subscribed distribution can neither drop its web ACL nor be deleted until the plan is cancelled."
  type        = bool
  default     = false
}

variable "cloudfront_free_plan_layout" {
  description = "Shape the CloudFront distribution to fit the flat-rate Free plan: five cache behaviours and only AWS-managed policies, the static and SDK headers set by a viewer-response CloudFront Function instead of two custom response-headers policies (README: CloudFront Free plan). false = the seven-behaviour layout. Subscribing the distribution to the plan is cloudfront_free_plan, which turns this on too."
  type        = bool
  default     = false
}
