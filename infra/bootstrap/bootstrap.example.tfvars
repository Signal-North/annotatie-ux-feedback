# Copy to bootstrap.tfvars (git-ignored) and fill in. Nothing here is secret.
expected_account_id = "123456789012"
github_owner        = "your-github-user"
budget_email        = "you@example.com"
# aws_region               = "eu-west-2"
# domain_name              = "annotatie.consulteasy.co.uk"
# enable_branch_protection = false   # true needs GitHub Pro/Team for a private repo
# All-AWS edge (README: Hosting options): DNS in an existing Route 53 zone instead of Cloudflare.
# route53_zone             = "example.com"   # setting it selects edge_provider = "aws"; domain_name must be inside it
# edge_waf_permissions     = true            # deploy role may manage the WAF web ACL and the CloudFront Free plan
# Sharing the account with other workloads:
# create_github_oidc_provider  = false   # the account already has token.actions.githubusercontent.com
# budget_filter_by_project_tag = true    # count only project = annotatie
