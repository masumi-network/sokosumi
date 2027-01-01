# Goals

The list that property tests and QA screenshots test against. Change a goal here in the PR that changes the behaviour or the target. Test paths are relative to `apps/core/src/` and name where to look; check what a test asserts before relying on it.

## Money

**Yes**: the code enforces the rule. **Not yet**: it does not guarantee the rule everywhere.

| Rule                                                                                                                                               | Holds   | Measured by                                                                                                                                                                                            |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| One paid Polar order month or Stripe invoice entry grants its credits once ([ADR 0068](../adr/0068-cmo-sells-its-plans-through-polar.md))          | Yes     | `lib/credits/grant-polar.postgres.test.ts`, `grant-stripe.postgres.test.ts`; paid months: `lib/credits/__tests__/credits.property.test.ts`; references: `packages/database` `credits.property.test.ts` |
| Every charging request is safe to retry: one paid thing is charged once                                                                            | Not yet | No test across all charges                                                                                                                                                                             |
| A charge never takes more credits than are available to its payer                                                                                  | Yes     | `lib/credits/spend.postgres.test.ts`, `spend.test.ts`; the split over buckets: `packages/database` `credits.property.test.ts`; no test of concurrent spends                                            |
| A bucket's `consumedCents` equals the sum of its consumptions                                                                                      | Yes     | `lib/credits/consumed-cents.postgres.test.ts`                                                                                                                                                          |
| A charge is refunded once, to the scope (Project or pool) it came from                                                                             | Yes     | `lib/credits/refund.postgres.test.ts`; the split by scope: `lib/credits/__tests__/credits.property.test.ts`                                                                                            |
| A refunded or disputed payment takes back its unspent credits once; spent credits stay spent ([ADR 0019](../adr/0019-organization-credit-pool.md)) | Yes     | `routes/v1/webhooks/polar-refund.postgres.test.ts`, `lib/credits/grant-stripe.postgres.test.ts`                                                                                                        |
| A returned order of a paid year stops only its own months, in any event order ([ADR 0068](../adr/0068-cmo-sells-its-plans-through-polar.md))       | Yes     | `services/polar-yearly-grant-sync.postgres.test.ts` (property), `routes/v1/webhooks/polar-refund.postgres.test.ts`                                                                                     |
| A won dispute restores nothing by itself: an admin decides                                                                                         | Yes     | Sentry alert: `routes/v1/webhooks/polar-refund.postgres.test.ts`, `services/stripe-webhook.service.test.ts`                                                                                            |
| Project credits pay only for their Project and end with its Cuso ([ADR 0067](../adr/0067-cuso-starter-credits-are-project-credits.md))             | Yes     | `helpers/cuso-project-credits*.test.ts`; `packages/database` `credit-bucket-scope.test.ts`, `credit-bucket.repository.test.ts`                                                                         |
| Removing Seats takes effect at renewal, so it frees no credits or money now ([ADR 0063](../adr/0063-seat-reductions-apply-at-renewal.md))          | Yes     | `routes/v1/organizations/[id]/subscription/seats/put.test.ts`, `put.postgres.test.ts`; when it applies: `lib/credits/__tests__/credits.property.test.ts`                                               |
| Preprod work consumes no credits                                                                                                                   | Yes     | `lib/credits/preprod-policy.postgres.test.ts`, `policy.test.ts`                                                                                                                                        |

## Access

| Rule                                                                                                                                                                                    | Holds   | Measured by                                                                                                                                                                                                      |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A caller reads and changes only what their user, workspace and role allow                                                                                                               | Yes     | Roles, membership, Task and bot scope: `helpers/__tests__/access.property.test.ts`; per-route tests; nothing checks that every route has one                                                                     |
| Admin routes answer 403 to non-admins                                                                                                                                                   | Yes     | `routes/v1/admin/admin.integration.test.ts`; the guard: `helpers/__tests__/access.property.test.ts`                                                                                                              |
| In a paid organization, a member without a Seat gets chat only ([ADR 0020](../adr/0020-assigned-seat-for-paid-org-work.md))                                                             | Yes     | `helpers/organization-assigned-seat.test.ts` (the check, not every route's use of it); who holds one: `packages/database` `access.property.test.ts`; who is checked: `helpers/__tests__/access.property.test.ts` |
| A private Task Schedule is seen and changed only by its owner and a Coworker acting for them ([ADR 0048](../adr/0048-members-change-workspace-visible-task-schedules.md))               | Yes     | `routes/v1/tasks/schedules/__tests__/permissions.test.ts`, `helpers/__tests__/access.property.test.ts`                                                                                                           |
| On Sokosumi's `/v1/projects` routes, only a person publishes, sends or resumes ad spend ([ADR 0077](../adr/0077-agents-draft-and-stop-a-person-publishes-sends-and-starts-ad-spend.md)) | Yes     | Social post, newsletter and ads route tests under `routes/v1/projects/[id]/`; the guard: `helpers/__tests__/access.property.test.ts`                                                                             |
| CMO Projects and Cuso are read-only outside their own write paths ([ADR 0066](../adr/0066-cmo-projects-are-read-only-in-sokosumi.md))                                                   | Yes     | `routes/v1/projects/cmo-project-lock.test.ts`, `routes/v1/soko-bots/cuso-lock.test.ts`, `routes/v1/cmo/cmo-client-check.test.ts`; the locked paths: `helpers/__tests__/access.property.test.ts`                  |
| A password reset ends sessions and turns off personal API keys ([ADR 0099](../adr/0099-password-reset-turns-off-api-keys.md))                                                           | Yes     | `lib/auth-end-access.postgres.test.ts`                                                                                                                                                                           |
| Network data is reached only through a Network scope ([ADR 0081](../adr/0081-network-models-are-reached-through-a-network-scope.md))                                                    | Not yet | `lib/db/network-scope.test.ts`; `lib/db/__tests__/network-old-path.test.ts` keeps the unscoped calls from growing                                                                                                |

## Speed

**API**, per route, warm `ttfb_ms` in production, with the exemptions in [read performance](./read-performance.md):

| Goal | Routes counted | Now      | Next     |
| ---- | -------------- | -------- | -------- |
| p95  | 50+ requests   | < 300 ms | < 200 ms |
| p99  | 20+ requests   | < 1 s    | < 750 ms |

Tighten to Next after 7 consecutive days with every counted route inside Now. Measured in Vercel (`sokosumi-core-*` projects); no check or alert in this repository counts the clean days.

**Web pages**, per route, 75th percentile of real visits: INP ≤ 200 ms, CLS ≤ 0.1, LCP ≤ 2.5 s. Measured in Vercel Speed Insights (`apps/web`); nothing alerts on it. CMO and CMO.XYZ pages: nothing measures them.

## CI time

Wall clock from run created to last job done, on GitHub: `pnpm ci:timing <workflow> <runs>`. Baseline 2026-12-30, PR runs:

| Workflow (runs sampled)        | Baseline p50 / p95 | Goal p50 / p95 |
| ------------------------------ | ------------------ | -------------- |
| `ci.yml` (150)                 | 15.3 / 24.0 min    | 12 / 18 min    |
| `codeql.yml` (100)             | 8.3 / 11.6 min     | 8 / 12 min     |
| `network-sql-parity.yml` (100) | 4.8 / 7.0 min      | 5 / 7 min      |
| `apple.yml` (100)              | 0.4 / 13.6 min     | 1 / 14 min     |

The `ci.yml` goal depends on `Test Core PostgreSQL`, its slowest job that runs often (running p50 16 min). Most `apple.yml` runs skip the Apple jobs; the few that ran them spent 13 to 19 min per job. No check fails when a goal is missed.
