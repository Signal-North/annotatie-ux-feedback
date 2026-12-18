# Signal North deployment settings (README: Hosting options). Non-secret; OpenTofu reads this file on every
# plan. domain_name and route53_zone come from the repository variables the bootstrap writes (DOMAIN_NAME,
# ROUTE53_ZONE); the bootstrap's own bootstrap.tfvars sets route53_zone, which selects the AWS edge there.

# All-AWS edge: Route 53 DNS, no Cloudflare.
edge_provider = "aws"

# The web ACL annotatie-edge, covered by the CloudFront flat-rate plan (D-679).
waf_enabled = true

# Origin lock. Change the date to rotate the secret on the next deploy.
origin_lock           = true
origin_secret_rotated = "2026-12-12"

# CloudFront flat-rate Free plan for the distribution and its web ACL (D-679, D-680).
cloudfront_free_plan        = true
cloudfront_free_plan_layout = true

# IPv4 only: a client network's IPv6 route to CloudFront reset most TLS handshakes (17 Dec 2026, #8).
cloudfront_ipv6 = false
