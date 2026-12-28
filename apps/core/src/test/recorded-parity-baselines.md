# Recorded Network switch parity

Every run checks business results and Network schema ownership. Set `PARITY_SQL=1` for the historical SQL comparison during Network switch slices and cutover rehearsals. The nightly workflow runs that comparison on main.

To refresh a baseline, build an empty local PostgreSQL template from the Network baselines the way CI does, then point `DATABASE_URL` at it:

```bash
DATABASE_SCHEMA_SHARED=shared DATABASE_SCHEMA_MAINNET=mainnet DATABASE_SCHEMA_PREPROD=preprod pnpm --filter @sokosumi/database prisma:apply-baselines postgresql://user@127.0.0.1:5432/sokosumi_parity
```

The recorder copies that template, runs the one file on the split layout (`shared`, `mainnet` and `preprod`) that CI's Network SQL parity job checks, and refuses a template without those schemas or a file listed in `split-layout-pending.txt`. Each fixture holds that one recording. The command lists cases with changed business results or SQL only and writes deterministic JSON. Review the fixture diff before committing it. CI refuses recording. A routine test run with `RECORD_BASE=1` cannot write.

Each supported file has this exact command:

| Test                                                                   | Re-record command                                                                                                                      |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `src/helpers/job-hire-network.postgres.test.ts`                        | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/helpers/job-hire-network.postgres.test.ts`                        |
| `src/helpers/job-spend.postgres.test.ts`                               | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/helpers/job-spend.postgres.test.ts`                               |
| `src/helpers/task-credits-spend.postgres.test.ts`                      | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/helpers/task-credits-spend.postgres.test.ts`                      |
| `src/lib/agent-catalog/hire.postgres.test.ts`                          | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/lib/agent-catalog/hire.postgres.test.ts`                          |
| `src/lib/credits/current-funding.postgres.test.ts`                     | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/lib/credits/current-funding.postgres.test.ts`                     |
| `src/lib/credits/grant-plans.postgres.test.ts`                         | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/lib/credits/grant-plans.postgres.test.ts`                         |
| `src/lib/credits/grant-polar.postgres.test.ts`                         | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/lib/credits/grant-polar.postgres.test.ts`                         |
| `src/lib/credits/grant-stripe.postgres.test.ts`                        | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/lib/credits/grant-stripe.postgres.test.ts`                        |
| `src/lib/credits/grant.postgres.test.ts`                               | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/lib/credits/grant.postgres.test.ts`                               |
| `src/lib/credits/recorded-readers.postgres.test.ts`                    | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/lib/credits/recorded-readers.postgres.test.ts`                    |
| `src/lib/credits/refund.postgres.test.ts`                              | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/lib/credits/refund.postgres.test.ts`                              |
| `src/lib/soko-bot/agent-catalog.postgres.test.ts`                      | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/lib/soko-bot/agent-catalog.postgres.test.ts`                      |
| `src/routes/sync/jobs/get.postgres.test.ts`                            | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/routes/sync/jobs/get.postgres.test.ts`                            |
| `src/routes/sync/source-import/get.postgres.test.ts`                   | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/routes/sync/source-import/get.postgres.test.ts`                   |
| `src/routes/sync/task-payment-claims/get.postgres.test.ts`             | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/routes/sync/task-payment-claims/get.postgres.test.ts`             |
| `src/routes/sync/task-x402-payment-headers-purge/get.postgres.test.ts` | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/routes/sync/task-x402-payment-headers-purge/get.postgres.test.ts` |
| `src/routes/v1/admin/agents/admin-catalog.postgres.test.ts`            | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/routes/v1/admin/agents/admin-catalog.postgres.test.ts`            |
| `src/routes/v1/admin/task-x402-payments/reports.postgres.test.ts`      | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/routes/v1/admin/task-x402-payments/reports.postgres.test.ts`      |
| `src/routes/v1/agents/catalog.postgres.test.ts`                        | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/routes/v1/agents/catalog.postgres.test.ts`                        |
| `src/routes/v1/agents/reviews-categories-schema.postgres.test.ts`      | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/routes/v1/agents/reviews-categories-schema.postgres.test.ts`      |
| `src/routes/v1/billing-mainnet-only.postgres.test.ts`                  | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/routes/v1/billing-mainnet-only.postgres.test.ts`                  |
| `src/routes/v1/coworker-payment-network.postgres.test.ts`              | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/routes/v1/coworker-payment-network.postgres.test.ts`              |
| `src/routes/v1/coworkers/me/usage/post-spend.postgres.test.ts`         | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/routes/v1/coworkers/me/usage/post-spend.postgres.test.ts`         |
| `src/routes/v1/jobs/reads.postgres.test.ts`                            | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/routes/v1/jobs/reads.postgres.test.ts`                            |
| `src/routes/v1/jobs/writes.postgres.test.ts`                           | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/routes/v1/jobs/writes.postgres.test.ts`                           |
| `src/routes/v1/mainnet-only-feature.postgres.test.ts`                  | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/routes/v1/mainnet-only-feature.postgres.test.ts`                  |
| `src/services/agent-sync-readiness.postgres.test.ts`                   | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/services/agent-sync-readiness.postgres.test.ts`                   |
| `src/services/agent-sync-registry.postgres.test.ts`                    | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/services/agent-sync-registry.postgres.test.ts`                    |
| `src/services/chat-result-network.postgres.test.ts`                    | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/services/chat-result-network.postgres.test.ts`                    |
| `src/services/competitor-check-spend.postgres.test.ts`                 | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/services/competitor-check-spend.postgres.test.ts`                 |
| `src/services/seo-chat-spend.postgres.test.ts`                         | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/services/seo-chat-spend.postgres.test.ts`                         |
| `src/services/soko-bot-network-reads.postgres.test.ts`                 | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/services/soko-bot-network-reads.postgres.test.ts`                 |
| `src/services/soko-bot-usage-spend.postgres.test.ts`                   | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/services/soko-bot-usage-spend.postgres.test.ts`                   |
| `src/services/task-x402-payment-spend.postgres.test.ts`                | `RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/services/task-x402-payment-spend.postgres.test.ts`                |
