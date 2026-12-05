# Copy to bootstrap.tfvars (git-ignored) and fill in. Nothing here is secret.
expected_account_id = "123456789012"
github_owner        = "your-github-user"
budget_email        = "you@example.com"
route53_zone        = "example.com"           # existing public hosted zone in the account
domain_name         = "annotatie.example.com" # must be a name inside route53_zone
# aws_region               = "eu-west-2"
# enable_branch_protection = false   # true needs GitHub Pro/Team for a private repo
# create_github_oidc_provider = false   # the account already has token.actions.githubusercontent.com
# budget_filter_by_project_tag = true   # shared account: count only project = annotatie
