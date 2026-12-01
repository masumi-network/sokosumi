/**
 * Ticket 54, slice 14: S4, the account deletion's statement that deletes the
 * schedules of the Jobs it removed, names its own Network's schedule table.
 * The database's key does this work when a Job goes, so here the Jobs stay
 * and the statement runs alone: each Network's call deletes only that
 * Network's schedule. Split layout only; on today's layout both are `public`.
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter core test src/helpers/user-deletion-schedule-rule.postgres.test.ts
 */
import { netTable } from "@sokosumi/database/sql-tables";
import { v7 as uuidv7 } from "uuid";
import { describe, expect, it, vi } from "vitest";

import { onSplitLayout } from "@/test/split-layout";

// Before any import reads the environment: Preprod is on on the split layout.
await vi.hoisted(async () => {
  const { isSplitLayout } = await import("@/test/split-layout-pending");
  vi.stubEnv(
    "NETWORK_PREPROD_ENABLED",
    isSplitLayout(process.env) ? "true" : "false",
  );
});

const onPostgres =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

const NETWORKS = ["mainnet", "preprod"] as const;

class Rollback extends Error {}

describe.runIf(onPostgres && onSplitLayout)(
  "applyJobRules' schedule statement",
  () => {
    it.each(NETWORKS)(
      "deletes only %s's schedule of a Job id both Networks hold",
      async (network) => {
        const { default: prisma } = await import("@/lib/db/prisma");
        const { applyJobRules } = await import(
          "./user-deletion-crossing-rules"
        );
        const job = uuidv7();
        const schedules = { mainnet: uuidv7(), preprod: uuidv7() };
        const left = await prisma
          .$transaction(async (tx) => {
            // The parents are not this statement's subject: skip the keys for
            // this transaction alone, which rolls back.
            await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
            for (const on of NETWORKS) {
              await tx.$executeRaw`
              INSERT INTO ${netTable(on, "soko_bot_schedule")}
                (id, "updatedAt", network, "sokoBotId", "workspaceId", name, timezone,
                 "cronExpression", prompt, "nextRunAt", "jobId")
              VALUES (${schedules[on]}::uuid, now(), ${on === "mainnet" ? null : on},
                gen_random_uuid(), gen_random_uuid(), 'Follow-up', 'UTC', '* * * * *',
                'test', now(), ${job})`;
            }
            const counts = await applyJobRules(tx, network, [job]);
            const remaining: string[] = [];
            for (const on of NETWORKS) {
              const rows = await tx.$queryRaw<{ id: string }[]>`
              SELECT id::text FROM ${netTable(on, "soko_bot_schedule")}
              WHERE id = ${schedules[on]}::uuid`;
              if (rows.length) remaining.push(on);
            }
            throw Object.assign(new Rollback(), {
              result: { deleted: counts["soko_bot_schedule.jobId"], remaining },
            });
          })
          .catch((error: unknown) => {
            if (!(error instanceof Rollback)) throw error;
            return (error as Rollback & { result: unknown }).result;
          });
        expect(left).toEqual({
          deleted: 1,
          remaining: NETWORKS.filter((on) => on !== network),
        });
      },
      30_000,
    );
  },
);
