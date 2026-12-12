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
| `infra/modules` | `edge-aws` (this fork: Route 53 DNS, ACM, WAF web ACL), `static`, `api`, `cdn`, `observability`; upstream's `edge` (Cloudflare) is not used here |

## Develop

```bash
npm ci && npm run typecheck && npm test && npm run build
```

## Secrets: where each one lives

**GitHub holds none.** AWS access is by OIDC, and DNS is Route 53 in the same account, so there is no DNS
token at all. The one generated secret, the CloudFront origin header that the API Lambdas check, is made
by OpenTofu (`random_password`), never written to a file, and lives only in the encrypted, private state
bucket and the CloudFront and Lambda configuration.

## One-time setup (about 15 minutes)

You need Docker, an AWS profile that is an admin **of the target account**, and a **public Route 53 hosted
zone in that account** for the domain the hostname sits in (e.g. `example.com` for `annotatie.example.com`). Nothing else is installed: `bin/toolbox` runs OpenTofu 1.10.10 (the CI version),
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

**1. Check the hosted zone** is there (public, in this account):

```bash
bin/toolbox aws route53 list-hosted-zones-by-name --dns-name example.com --max-items 1
```

**2.** (No DNS tokens: Route 53 is reached with the deploy role itself.)

**3. Bootstrap** (creates the GitHub repo too):

```bash
cd infra/bootstrap && cp bootstrap.example.tfvars bootstrap.tfvars   # fill in account id, GitHub owner, email, zone, hostname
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

**7. Flat-rate plan (optional).** Set the repository variable `CLOUDFRONT_FREE_PLAN = true` and merge to
deploy: the live root subscribes the distribution and the web ACL `annotatie-edge` to CloudFront's flat-rate
**Free** plan (`aws_pricingplanmanager_subscription`). Turning the plan on always brings the Free-plan layout
(five behaviours, AWS-managed policies only; see "CloudFront Free plan" below): the live root passes
`cloudfront_free_plan || cloudfront_free_plan_layout` to the CDN module. Read docs/cost-register.md §6 and §7
first. Without the plan the web ACL is about $7/month.

This fork deploys the Free-plan layout by default: the workflows treat an unset `CLOUDFRONT_FREE_PLAN_LAYOUT` as
`true` (set it to `false` for the seven-behaviour layout). The layout alone changes no billing; the subscription
stays off until `CLOUDFRONT_FREE_PLAN = true`. If AWS refuses the subscription, the site is unchanged.

## Deploy your own copy

The workflows contain nothing specific to one AWS account or domain. Everything comes from repository
variables that the bootstrap writes, so a fork deploys to your own infrastructure without code changes:

1. Fork this repository. Until step 3 is done, `deploy` only prints a notice and the CI `infra` plan is
   skipped; nothing tries to reach AWS.
2. Follow **One-time setup** above against your own AWS account and Route 53 zone. In `bootstrap.tfvars`
   also set:
   ```hcl
   github_owner       = "<your GitHub user or org>"
   github_repo        = "<your fork's name>"
   create_github_repo = false                     # the fork already exists
   domain_name        = "feedback.example.com"
   route53_zone       = "example.com"
   ```
   The bootstrap trusts only your fork for OIDC and writes its Actions variables (`AWS_ACCOUNT_ID`,
   `AWS_REGION`, `DOMAIN_NAME`, …).
3. Push to your fork's `main`. It deploys to your account.

To take later updates, sync your fork with this repository. Keep your changes out of tracked files where
you can (they belong in `bootstrap.tfvars` and the repository variables), and syncing stays conflict-free.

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
| Price class | `PriceClass_100` | `PriceClass_All` (the plan refuses a limited price class) |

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

**In the upstream repository the deployer's concern; in this fork built in:** the plan subscription
(`CLOUDFRONT_FREE_PLAN`, which implies the layout), the web ACL the plan requires (`annotatie-edge`, allowed
to the cost guard with `--allow aws_wafv2_web_acl`) and the origin lock (a custom origin header). Whether the
Free plan accepts an origin custom header is not documented; AWS refuses the subscription if it does not.

Order: deploy with the layout switch off, then set it to `true` as its own deploy, then subscribe. If AWS refuses
the subscription, nothing changes on the site; a Free plan also cancels at once, after which the switch can
go back to `false`.

## Cost proof (end of P0)

Leave it running for a week, then check Cost Explorer filtered by the tag `project = annotatie`. The
expected total is **≈ $0.00–$0.05**. The budget alert fires at $2.50 actual and at $5 forecast.

## License

Copyright (c) 2026 ConsultEZ. Released under the [MIT License](LICENSE).

You are free to use, copy, modify, fork, self-host and redistribute this code,
including commercially, as long as the copyright and licence notice stay with
it. ConsultEZ maintains this repository and decides what goes into it; forks
are welcome to go their own way.
