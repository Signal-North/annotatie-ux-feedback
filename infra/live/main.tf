data "aws_caller_identity" "current" {}
data "aws_partition" "current" {}

locals {
  name         = "annotatie"
  account_id   = data.aws_caller_identity.current.account_id
  boundary_arn = "arn:${data.aws_partition.current.partition}:iam::${local.account_id}:policy/${local.name}-boundary"
}

# The certificate, its DNS validation (Cloudflare or Route 53: edge_provider) and the optional web ACL.
module "edge" {
  source                  = "../modules/edge"
  edge_provider           = var.edge_provider
  name                    = local.name
  domain_name             = var.domain_name
  cloudflare_zone         = var.cloudflare_zone
  route53_zone            = var.route53_zone
  waf_enabled             = var.waf_enabled
  rate_limit_per_5min     = var.waf_rate_limit_per_5min
  common_rules_count_only = var.waf_common_rules_count_only
  oauth_loopback_rules    = var.waf_oauth_loopback_rules
  # The Free plan refuses the path-scoped (label-match) rule: on it the loopback rules only count.
  oauth_loopback_path_scoped = !(var.cloudfront_free_plan || var.cloudfront_free_plan_layout)
  providers = {
    aws = aws.us_east_1
  }
}

module "static" {
  source     = "../modules/static"
  name       = local.name
  account_id = local.account_id
  source_dir = "${path.root}/${var.dist_dir}/static"
}

module "data" {
  source     = "../modules/data"
  name       = local.name
  account_id = local.account_id
}

locals {
  app_env = {
    ANNOTATIE_BASE_URL   = "https://${var.domain_name}"
    TABLE_NAME           = module.data.table_name
    CAPTURE_BUCKET       = module.data.captures_bucket
    AUTO_APPROVE_ALLOWED = var.auto_approve_allowed ? "true" : "false"
  }
  secrets_arn = "arn:${data.aws_partition.current.partition}:ssm:${var.aws_region}:${local.account_id}:parameter/${local.name}/auth/*"
  # With origin_lock, the Lambdas behind the HTTP API refuse requests without CloudFront's origin header.
  edge_env = var.origin_lock ? merge(local.app_env, { ORIGIN_SECRET = random_password.origin[0].result }) : local.app_env
}

# Origin lock (origin_lock, off by default): CloudFront sends this to the API origin as x-origin-verify. It is
# generated here, never written to a file; it lives in the encrypted, private state bucket and in the
# CloudFront and Lambda configuration, and is marked sensitive so plans and logs do not print it.
resource "random_password" "origin" {
  count   = var.origin_lock ? 1 : 0
  length  = 48
  special = false

  # Change origin_secret_rotated to rotate the secret on the next deploy.
  keepers = {
    rotated = var.origin_secret_rotated
  }
}

# Deployments that had the origin lock before it became a switch held exactly one secret here.
moved {
  from = random_password.origin
  to   = random_password.origin[0]
}

# ---------------------------------------------------------------- what each Lambda may touch
data "aws_iam_policy_document" "table" {
  statement {
    sid = "Table"
    actions = [
      "dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem", "dynamodb:Query",
      "dynamodb:BatchWriteItem", "dynamodb:BatchGetItem", "dynamodb:TransactWriteItems", "dynamodb:ConditionCheckItem",
    ]
    resources = [module.data.table_arn]
  }
  statement {
    sid       = "Secrets"
    actions   = ["ssm:GetParameter", "ssm:PutParameter"]
    resources = [local.secrets_arn]
  }
  statement {
    sid       = "SecretsKey"
    actions   = ["kms:Decrypt", "kms:Encrypt", "kms:GenerateDataKey"]
    resources = ["*"]
    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = ["ssm.${var.aws_region}.amazonaws.com"]
    }
  }
}

data "aws_iam_policy_document" "api" {
  source_policy_documents = [data.aws_iam_policy_document.table.json]
  statement {
    sid       = "Captures"
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = ["${module.data.captures_bucket_arn}/*"]
  }
  statement {
    sid       = "CapturesList"
    actions   = ["s3:ListBucket"]
    resources = [module.data.captures_bucket_arn]
  }
}

data "aws_iam_policy_document" "mcp" {
  source_policy_documents = [data.aws_iam_policy_document.table.json]
  statement {
    sid       = "CapturesRead"
    actions   = ["s3:GetObject"]
    resources = ["${module.data.captures_bucket_arn}/sites/*"]
  }
}

data "aws_iam_policy_document" "jobs" {
  source_policy_documents = [data.aws_iam_policy_document.table.json]
  statement {
    sid       = "CapturesPurge"
    actions   = ["s3:DeleteObject"]
    resources = ["${module.data.captures_bucket_arn}/sites/*"]
  }
  statement {
    sid       = "CapturesList"
    actions   = ["s3:ListBucket"]
    resources = [module.data.captures_bucket_arn]
  }
}

# ---------------------------------------------------------------- Lambdas
module "auth" {
  source       = "../modules/function"
  name         = "${local.name}-auth"
  boundary_arn = local.boundary_arn
  bundle_dir   = "${path.root}/${var.dist_dir}/lambda/auth"
  build_sha    = var.build_sha
  environment  = local.edge_env
  policy_json  = data.aws_iam_policy_document.table.json
  memory_size  = 512
}

module "mcp" {
  source       = "../modules/function"
  name         = "${local.name}-mcp"
  boundary_arn = local.boundary_arn
  bundle_dir   = "${path.root}/${var.dist_dir}/lambda/mcp"
  build_sha    = var.build_sha
  environment  = local.edge_env
  policy_json  = data.aws_iam_policy_document.mcp.json
  memory_size  = 512
  timeout      = 15
}

module "jobs" {
  source       = "../modules/function"
  name         = "${local.name}-jobs"
  boundary_arn = local.boundary_arn
  bundle_dir   = "${path.root}/${var.dist_dir}/lambda/jobs"
  build_sha    = var.build_sha
  environment  = local.app_env
  policy_json  = data.aws_iam_policy_document.jobs.json
  timeout      = 300
}

module "api" {
  source               = "../modules/api"
  name                 = local.name
  boundary_arn         = local.boundary_arn
  bundle_dir           = "${path.root}/${var.dist_dir}/lambda/api"
  build_sha            = var.build_sha
  reserved_concurrency = var.api_reserved_concurrency
  environment          = local.edge_env
  policy_json          = data.aws_iam_policy_document.api.json
  extra_routes = {
    auth = {
      route_keys    = ["ANY /oauth/{proxy+}", "ANY /.well-known/{proxy+}"]
      invoke_arn    = module.auth.invoke_arn
      function_name = module.auth.function_name
      alias_name    = module.auth.alias_name
    }
    mcp = {
      route_keys    = ["ANY /mcp", "ANY /mcp/{proxy+}"]
      invoke_arn    = module.mcp.invoke_arn
      function_name = module.mcp.function_name
      alias_name    = module.mcp.alias_name
    }
  }
}

# ---------------------------------------------------------------- daily retention (free tier)
data "aws_iam_policy_document" "scheduler_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["scheduler.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [local.account_id]
    }
  }
}

resource "aws_iam_role" "scheduler" {
  name                 = "${local.name}-jobs-scheduler"
  assume_role_policy   = data.aws_iam_policy_document.scheduler_assume.json
  permissions_boundary = local.boundary_arn
}

data "aws_iam_policy_document" "scheduler" {
  statement {
    actions   = ["lambda:InvokeFunction"]
    resources = [module.jobs.alias_arn]
  }
}

resource "aws_iam_role_policy" "scheduler" {
  name   = "invoke-jobs"
  role   = aws_iam_role.scheduler.id
  policy = data.aws_iam_policy_document.scheduler.json
}

resource "aws_scheduler_schedule" "retention" {
  name                         = "${local.name}-retention"
  schedule_expression          = "cron(15 3 * * ? *)"
  schedule_expression_timezone = "Europe/London"
  flexible_time_window {
    mode = "OFF"
  }
  target {
    arn      = module.jobs.alias_arn
    role_arn = aws_iam_role.scheduler.arn
    input    = jsonencode({ action = "retention" })
    retry_policy {
      maximum_retry_attempts = 2
    }
  }
}

module "cdn" {
  source                     = "../modules/cdn"
  name                       = local.name
  domain_name                = var.domain_name
  certificate_arn            = module.edge.certificate_arn
  static_bucket_regional_dns = module.static.bucket_regional_domain_name
  api_origin_domain          = module.api.origin_domain
  captures_origin            = "https://${module.data.captures_regional_domain}"
  web_acl_arn                = module.edge.web_acl_arn
  ipv6_enabled               = var.cloudfront_ipv6
  origin_lock                = var.origin_lock
  origin_secret              = var.origin_lock ? random_password.origin[0].result : ""
  # The Free plan refuses any price class but PriceClass_All; without it, today's PriceClass_100.
  price_class = var.cloudfront_free_plan ? "PriceClass_All" : "PriceClass_100"

  # Five behaviours, AWS-managed policies only, headers from a CloudFront Function (README: CloudFront Free plan).
  # Subscribing to the plan always brings the layout: the plan needs a distribution shaped for it.
  cloudfront_free_plan_layout = var.cloudfront_free_plan || var.cloudfront_free_plan_layout
}

# CloudFront flat-rate Free plan for the one distribution and its web ACL (cloudfront_free_plan, off by default):
# an account has at most three Free plans, and a subscribed distribution can neither drop its web ACL nor be
# deleted until the plan is cancelled. FREE activates at once; approval_mode is left unset (provider #50494).
resource "aws_pricingplanmanager_subscription" "cdn" {
  count         = var.cloudfront_free_plan ? 1 : 0
  provider      = aws.us_east_1
  plan_family   = "CloudFront"
  plan_tier     = "FREE"
  resource_arns = [module.cdn.distribution_arn, module.edge.web_acl_arn]

  # The distribution must already have the Free-plan layout (the module's input is the OR above); this edge makes
  # the ordering explicit so the subscription never races a distribution update.
  depends_on = [module.cdn]

  lifecycle {
    precondition {
      condition     = var.waf_enabled
      error_message = "cloudfront_free_plan needs waf_enabled: the plan covers a distribution together with its web ACL."
    }
  }
}

# Let only this distribution read the static bucket (OAC).
data "aws_iam_policy_document" "static_read" {
  statement {
    actions   = ["s3:GetObject"]
    resources = ["${module.static.bucket_arn}/*"]
    principals {
      type        = "Service"
      identifiers = ["cloudfront.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "AWS:SourceArn"
      values   = [module.cdn.distribution_arn]
    }
  }
  statement {
    sid     = "DenyInsecureTransport"
    effect  = "Deny"
    actions = ["s3:*"]
    resources = [
      module.static.bucket_arn,
      "${module.static.bucket_arn}/*",
    ]
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_s3_bucket_policy" "static" {
  bucket = module.static.bucket_id
  policy = data.aws_iam_policy_document.static_read.json
}

# edge_provider = "cloudflare": the hostname -> CloudFront, DNS only (grey cloud).
resource "cloudflare_dns_record" "site" {
  count   = var.edge_provider == "cloudflare" ? 1 : 0
  zone_id = module.edge.cloudflare_zone_id
  name    = var.domain_name
  type    = "CNAME"
  content = module.cdn.distribution_domain_name
  ttl     = 300
  proxied = var.cloudflare_proxied
  comment = "Annotatie, managed by OpenTofu"
}

# Deployments made before edge_provider existed had exactly one Cloudflare record here.
moved {
  from = cloudflare_dns_record.site
  to   = cloudflare_dns_record.site[0]
}

# edge_provider = "aws": the hostname -> CloudFront in the existing Route 53 zone, an A alias, and an AAAA alias
# only when the distribution serves IPv6 (cloudfront_ipv6). A Cloudflare CNAME to cloudfront.net follows the
# distribution's own setting.
resource "aws_route53_record" "site" {
  for_each = var.edge_provider == "aws" ? toset(var.cloudfront_ipv6 ? ["A", "AAAA"] : ["A"]) : toset([])
  zone_id  = module.edge.route53_zone_id
  name     = var.domain_name
  type     = each.key

  alias {
    name                   = module.cdn.distribution_domain_name
    zone_id                = module.cdn.distribution_hosted_zone_id
    evaluate_target_health = false
  }
}

module "observability" {
  source        = "../modules/observability"
  name          = local.name
  alarm_email   = var.alarm_email
  function_name = module.api.function_name
  api_id        = module.api.api_id
}
