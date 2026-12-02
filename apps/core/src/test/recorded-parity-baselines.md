# Network-switch parity recordings

To replace one test file's recording, export `DATABASE_URL` to a **freshly migrated, empty local PostgreSQL 17 test database** and put its `psql` and `pg_dump` on `PATH`. Do not point it at application data. The command creates temporary copies for today's layout and the split layout, runs only the named test file, and removes its copies in `finally`. A file listed in `split-layout-pending.txt` records today’s layout only; its known split failure stays pending.

```sh
RECORD_BASE=1 pnpm --filter @sokosumi/core test:record-baseline src/lib/credits/grant.postgres.test.ts
```

The command refuses `CI` whenever that variable exists, including `CI=false` and an empty value. An ordinary test run never replaces fixtures. Review the fixture diff and commit it with the code change. Business assertions still run while recording; a re-record cannot repair a broken business invariant.

Exact driver SQL, binding values, transaction grouping and send order remain compared wherever the original test compared them. The failure wrapper first checks each adapter's explicit business projection, then checks the complete recording. A SQL-only mismatch says `only the recorded statements changed; results are identical`. The short diff prints locations, lengths and hashes; it never prints bound values. The test-specific schema/debit adapters still apply to historical fixtures; newly recorded payer fixtures identify themselves as current-head recordings.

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
