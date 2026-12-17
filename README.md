# Annotatie

Users pin feedback to the exact part of a page. AI agents read it through MCP and draft replies.
**Nothing an agent writes reaches a user until a person approves it in the portal**, unless that site's
auto-approve flag is on. Design and plan: [`docs/implementation-plan.md`](docs/implementation-plan.md);
costs: [`docs/cost-register.md`](docs/cost-register.md).

**Phase P0 (this commit):** the repository, the pipeline and the cost proof. It contains a health-check
API Lambda behind CloudFront at `https://annotatie.consulteasy.co.uk`, a placeholder portal page, and a
cost guard that fails any plan adding a resource with a fixed monthly fee.

## Layout

| Path | What |
|---|---|
| `services/api` | API Lambda (P0: `GET /api/health`) |
| `apps/portal` | Portal (P0: a placeholder page at `/board/`) |
| `tools/cost-guard` | Fails a plan that adds fixed-cost resources (KMS keys, NAT, WAF, …) |
| `bin/toolbox`, `tools/toolbox` | Runs `tofu`, `gh` and `aws` in Docker, so none of them is installed locally |
| `infra/bootstrap` | Run **once, locally**: state bucket, GitHub OIDC, CI roles, the GitHub repo, environment and variables, budget |
| `infra/live` | Applied by CI on every merge to `main` |
| `infra/modules` | `edge` (ACM, DNS in Cloudflare or Route 53, optional WAF web ACL), `static`, `api`, `cdn`, `observability` |

## Develop

```bash
npm ci && npm run typecheck && npm test && npm run build
```

## Secrets: where each one lives

**GitHub holds none.** AWS access is by OIDC. With the Cloudflare edge (the default) the workflows read the
Cloudflare tokens from SSM with their AWS role: PR plans get a read-only token; only deploys from `main` get
the DNS-edit token. With the all-AWS edge (see **Hosting options**) DNS is Route 53 in the same account and
there is no DNS token at all. With the origin lock on, its one generated secret, the CloudFront origin header
that the API Lambdas check, is made by OpenTofu (`random_password`), never written to a file, and lives only
in the encrypted, private state bucket and the CloudFront and Lambda configuration.

## One-time setup (about 15 minutes)

You need Docker, an AWS profile that is an admin **of the target account**, and `consulteasy.co.uk` on
Cloudflare's nameservers (or, for the all-AWS edge, a public Route 53 hosted zone in the target account for
the domain the hostname sits in: see **Hosting options**). Nothing else is installed: `bin/toolbox` runs OpenTofu 1.10.10 (the CI version),
the GitHub CLI and the AWS CLI in a container, from the folder you are in. Run it from Git Bash on Windows.
It mounts your `~/.aws`; the GitHub login stays in the Docker volume `annotatie-gh`. Set the profile first:

```bash
export AWS_PROFILE=<target-account profile> AWS_REGION=eu-west-2
```

```bash
bin/toolbox aws sts get-caller-identity
```

```bash
bin/toolbox gh auth login
```

Steps 1 and 2 are for the Cloudflare edge only; with the all-AWS edge, check the hosted zone instead
(`bin/toolbox aws route53 list-hosted-zones-by-name --dns-name example.com --max-items 1`) and go to step 3.

**1. Two Cloudflare API tokens** (Cloudflare → My Profile → API Tokens → Create custom token), both
limited to the zone `consulteasy.co.uk`:
- *annotatie-deploy*: Zone → DNS → **Edit**, Zone → Zone → Read
- *annotatie-plan*: Zone → DNS → **Read**, Zone → Zone → Read

**2. Put them in SSM** (in the target account and region; never in a file):

```bash
bin/toolbox aws ssm put-parameter --name /annotatie/cloudflare/api-token --type SecureString --value "<deploy token>"
```

```bash
bin/toolbox aws ssm put-parameter --name /annotatie/cloudflare/api-token-read --type SecureString --value "<plan token>"
```

**3. Bootstrap** (creates the GitHub repo too):

```bash
cd infra/bootstrap && cp bootstrap.example.tfvars bootstrap.tfvars   # fill in account id, GitHub owner, email
```

The state bucket does not exist yet, so the first apply keeps its state locally. The git-ignored
`first_run_override.tf` swaps the `backend "s3"` block for a local one for this run only:

```bash
printf 'terraform {\n  backend "local" {}\n}\n' > first_run_override.tf
```

```bash
../../bin/toolbox sh -c 'GITHUB_TOKEN=$(gh auth token) && tofu init && tofu apply -var-file=bootstrap.tfvars'
```

**4. Move the bootstrap state into its bucket.** Write the `backend_hcl` output to
`infra/bootstrap/backend.hcl` while the local backend is still in force, delete the override, then migrate:

```bash
../../bin/toolbox sh -c 'tofu output -raw backend_hcl > backend.hcl' && rm first_run_override.tf
```

```bash
../../bin/toolbox tofu init -migrate-state -force-copy -backend-config=backend.hcl
```

**5. Push.** The first push to `main` deploys:

```bash
git remote add origin git@github.com:<owner>/annotatie.git && git push -u origin main
```

**6. Confirm** the AWS Budget and SNS alarm emails (one click each), then open
`https://<domain_name>/board/`. It shows the deployed commit.

## Deploy your own copy

The workflows contain nothing specific to one AWS account or domain. Everything comes from repository
variables that the bootstrap writes, so a fork deploys to your own infrastructure without code changes:

1. Fork this repository. Until step 3 is done, `deploy` only prints a notice and the CI `infra` plan is
   skipped; nothing tries to reach AWS.
2. Follow **One-time setup** above against your own AWS account and Cloudflare zone. In `bootstrap.tfvars`
   also set:
   ```hcl
   github_owner       = "<your GitHub user or org>"
   github_repo        = "<your fork's name>"
   create_github_repo = false                     # the fork already exists
   domain_name        = "feedback.example.com"
   cloudflare_zone    = "example.com"           # or route53_zone = "example.com" for the all-AWS edge
   ```
   The bootstrap trusts only your fork for OIDC and writes its Actions variables (`AWS_ACCOUNT_ID`,
   `AWS_REGION`, `DOMAIN_NAME`, …).
3. Push to your fork's `main`. It deploys to your account.

To take later updates, sync your fork with this repository. Keep your changes out of tracked files where
you can (they belong in `bootstrap.tfvars`, `infra/live/deployment.auto.tfvars` and the repository
variables), and syncing stays conflict-free.

## Hosting options

Everything below is off by default; the defaults are the Cloudflare edge described above. A deployment sets
its choices as OpenTofu variables of `infra/live`, in one committed, non-secret file,
`infra/live/deployment.auto.tfvars` (git-ignored except for that name; OpenTofu reads it on every plan), or
as repository variables where the table names one. The workflows pass a repository variable only when it is
set, so an unset one never overrides the file.

| Variable (`infra/live`) | Default | What it does |
|---|---|---|
| `edge_provider` | `"cloudflare"` | `"aws"`: the hostname's DNS and the certificate's validation records live in an existing public Route 53 zone in the account (`route53_zone`, repository variable `ROUTE53_ZONE`), as A and AAAA aliases. No Cloudflare token is needed or read. |
| `waf_enabled` | `false` | An AWS WAF web ACL `annotatie-edge` (scope CLOUDFRONT) on the distribution: the AWS common rule set and a per-IP rate limit (`waf_rate_limit_per_5min`, default 150), logging off. `waf_common_rules_count_only` lists rules that only count (large bodies and the reported element's HTML would otherwise be blocked); `waf_oauth_loopback_rules` lifts the loopback-URL rules under `/oauth/` only, so native clients such as Claude Code can sign in (on the Free plan, or its layout, those rules only count on every path: the plan refuses the label-match rule that scopes them). A web ACL is a fixed cost (about $7/month) unless the distribution is on the flat-rate plan; the cost guard allows it only when this is `true`. |
| `origin_lock` | `false` | CloudFront sends a generated secret header (`x-origin-verify`) to the API origin and the API, auth and MCP Lambdas refuse any request without it, so the raw execute-api endpoint cannot be used to go around CloudFront and its WAF. Rotate it by changing `origin_secret_rotated`. The deploy smoke test then checks that the raw endpoint answers 403. Without it the Lambdas behave exactly as before. |
| `cloudfront_ipv6` | `true` | `false` serves the site over IPv4 only: the distribution's IPv6 is off and, with the AWS edge, there is no AAAA record. For client networks whose IPv6 route to CloudFront drops connections. |
| `cloudfront_free_plan` | `false` | Subscribes the distribution and its web ACL to CloudFront's flat-rate Free plan (`aws_pricingplanmanager_subscription`). Needs `waf_enabled`; brings the Free-plan layout and `PriceClass_All` (repository variable `CLOUDFRONT_FREE_PLAN`). See below. |

An all-AWS deployment with all of them on is, in `infra/live/deployment.auto.tfvars`:

```hcl
edge_provider               = "aws"
waf_enabled                 = true
origin_lock                 = true
origin_secret_rotated       = "2026-12-12"
cloudfront_free_plan        = true
cloudfront_free_plan_layout = true
```

with `route53_zone` in `bootstrap.tfvars`: the bootstrap then gives the deploy role the Route 53, WAF and
flat-rate plan permissions it needs (`edge_provider`, `edge_waf_permissions`) and writes `ROUTE53_ZONE`
instead of the Cloudflare variables. In an account shared with other workloads, also set
`create_github_oidc_provider = false` and `budget_filter_by_project_tag = true` there.

Switching an existing deployment from one edge to the other replaces its DNS records and certificate
validation: plan it as its own change and read the plan before merging.

## CloudFront Free plan (optional)

CloudFront's flat-rate [Free plan](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/flat-rate-pricing-plan.html)
($0 a month for 1M requests and 100 GB, with no overage charges) accepts a distribution only within its
limits: **at most five cache behaviours**, and **AWS-managed cache, origin-request and response-headers
policies only**. The default layout has seven behaviours and two custom response-headers policies, so it
does not fit. One switch reshapes it: the repository variable `CLOUDFRONT_FREE_PLAN_LAYOUT` (OpenTofu
variable `cloudfront_free_plan_layout`, default `false`).

| | `false` (default) | `true` (Free-plan layout) |
|---|---|---|
| Behaviours | 7: default, `/api/*`, `/oauth/*`, `/.well-known/*`, `/mcp`, `/mcp/*`, `/sdk/*` | 5: default (also serves `/sdk/*`), `/api/*`, `/oauth/*`, `/.well-known/*`, `/mcp*` |
| Portal and widget-script headers | two custom response-headers policies (`annotatie-static`, `annotatie-sdk`) | one viewer-response CloudFront Function (`annotatie-response-headers`) |
| API behaviours | AWS-managed SecurityHeadersPolicy | the same |
| Price class | `PriceClass_100` | `PriceClass_100`; `PriceClass_All` once subscribed (the plan refuses a limited price class) |

The headers are defined once, in `local.response_headers` in `infra/modules/cdn/main.tf`. Both layouts are
built from that map, so a response carries the same CSP, frame, referrer, nosniff, HSTS and CORS headers
either way, and a header change is made in one place. `tofu test -test-directory=test` in
`infra/modules/cdn` checks both layouts offline (CI runs it), `infra/modules/cdn/test/response-headers.test.ts`
checks the function's output per path, and the deploy smoke test checks the live headers exactly.

Two differences in the Free-plan layout:
- CloudFront runs no viewer-response function when the origin answers 400 or more, so S3's own 403/404
  error responses (an XML body, no page) carry no security headers.
- The widget script gets `Access-Control-Allow-Methods` and `-Headers` on every response, not only on
  preflight responses. Both are harmless on a GET.

**The subscription itself** is `cloudfront_free_plan` (**Hosting options**), off by default: an account has
at most three Free plans, and a subscribed distribution can neither drop its web ACL nor be deleted until the
plan is cancelled. It needs the web ACL the plan requires (`waf_enabled`: scope CLOUDFRONT, in us-east-1, at
most five rules, attached to this one distribution only) and always brings the Free-plan layout (the live root
passes `cloudfront_free_plan || cloudfront_free_plan_layout` to the CDN module). The origin lock (a custom
origin header) works with it. Read docs/cost-register.md first.

Order: deploy with the layout switch off, then set it to `true` as its own deploy, then subscribe. If AWS
refuses the subscription, nothing changes on the site; a Free plan also cancels at once, after which the
switches can go back to `false`.

## Cost proof (end of P0)

Leave it running for a week, then check Cost Explorer filtered by the tag `project = annotatie`. The
expected total is **≈ $0.00–$0.05**. The budget alert fires at $2.50 actual and at $5 forecast.

## License

Copyright (c) 2026 ConsultEZ. Released under the [MIT License](LICENSE).

You are free to use, copy, modify, fork, self-host and redistribute this code,
including commercially, as long as the copyright and licence notice stay with
it. ConsultEZ maintains this repository and decides what goes into it; forks
are welcome to go their own way.
