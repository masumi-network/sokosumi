/**
 * Ticket 54, slice 14: the ledger's joins from a billed turn to its schedule
 * run and schedule read the ledger's own Network. One turn id has a schedule
 * run in both Networks' tables, under two schedule names, and each Network
 * holds a Soko Bot usage debit for it, hand-seeded (no product path writes one
 * on Preprod yet): each Network's ledger names its own schedule. Split layout
 * only; on today's layout both Networks are one schema.
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter core test src/lib/credits/history-schedule-join.postgres.test.ts
 */
import { Client } from "pg";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { onSplitLayout, testSchemaNames } from "@/test/split-layout";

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
type Network = (typeof NETWORKS)[number];
const names = testSchemaNames();
const shared = (name: string) => `"${names.DATABASE_SCHEMA_SHARED}"."${name}"`;
const network = (on: Network, name: string) =>
  `"${on === "mainnet" ? names.DATABASE_SCHEMA_MAINNET : names.DATABASE_SCHEMA_PREPROD}"."${name}"`;
const scheduleName = (on: Network) => `${on} check`;

describe.runIf(onPostgres && onSplitLayout)(
  "the ledger's schedule name on each Network",
  () => {
    let db: Client;
    const user = uuidv7();
    const workspace = uuidv7();
    const bot = uuidv7();
    const turn = uuidv7();

    beforeAll(async () => {
      db = new Client({ connectionString: process.env.DATABASE_URL });
      await db.connect();
      await db.query(
        `INSERT INTO ${shared("user")} (id, name, email, "emailVerified", "createdAt", "updatedAt")
         VALUES ($1, 'Ledger', $1 || '@example.invalid', false, now(), now())`,
        [user],
      );
      await db.query(
        `INSERT INTO ${shared("workspace")} (id, "updatedAt", "userId") VALUES ($1, now(), $2)`,
        [workspace, user],
      );
      await db.query(
        `INSERT INTO ${shared("soko_bot")} (id, "updatedAt", "workspaceId", "userId")
         VALUES ($1, now(), $2, $3)`,
        [bot, workspace, user],
      );
      await db.query(
        `INSERT INTO ${shared("soko_bot_turn")}
           (id, "updatedAt", "sokoBotId", "workspaceId", source, "clientTurnId",
            "userMessage", "capabilityNames", "deadlineAt")
         VALUES ($1::uuid, now(), $2, $3, 'SCHEDULE', $1::text, 'test', '{}', now())`,
        [turn, bot, workspace],
      );
      for (const on of NETWORKS) {
        const schedule = uuidv7();
        const debit = uuidv7();
        await db.query(
          `INSERT INTO ${network(on, "soko_bot_schedule")}
             (id, "updatedAt", network, "sokoBotId", "workspaceId", name, timezone,
              "cronExpression", prompt, "nextRunAt")
           VALUES ($1, now(), $2, $3, $4, $5, 'UTC', '0 * * * *', 'test', now())`,
          [
            schedule,
            on === "mainnet" ? null : on,
            bot,
            workspace,
            scheduleName(on),
          ],
        );
        await db.query(
          `INSERT INTO ${network(on, "soko_bot_schedule_run")}
             (id, "updatedAt", "scheduleId", "turnId", "scheduledFor")
           VALUES ($1, now(), $2, $3, now())`,
          [uuidv7(), schedule, turn],
        );
        await db.query(
          `INSERT INTO ${network(on, "Transaction")} (id, amount, "userId", "updatedAt")
           VALUES ($1, -1, $2, now())`,
          [debit, user],
        );
        await db.query(
          `INSERT INTO ${network(on, "soko_bot_usage")}
             (id, "updatedAt", "idempotencyKey", "referenceId", "sokoBotId", "userId",
              cents, "transactionId")
           VALUES ($1::uuid, now(), $1::text, $2, $3, $4, 1, $5)`,
          [uuidv7(), turn, bot, user, debit],
        );
      }
    });

    afterAll(async () => {
      if (!db) return;
      try {
        for (const on of NETWORKS) {
          await db.query(
            `DELETE FROM ${network(on, "Transaction")} WHERE "userId" = $1`,
            [user],
          );
          await db.query(
            `DELETE FROM ${network(on, "soko_bot_schedule")} WHERE "sokoBotId" = $1`,
            [bot],
          );
        }
        await db.query(`DELETE FROM ${shared("soko_bot")} WHERE id = $1`, [
          bot,
        ]);
        await db.query(`DELETE FROM ${shared("workspace")} WHERE id = $1`, [
          workspace,
        ]);
        await db.query(`DELETE FROM ${shared("user")} WHERE id = $1`, [user]);
      } finally {
        await db.end();
      }
    });

    it.each(NETWORKS)(
      "names %s's own schedule on that Network's ledger",
      async (on) => {
        const { findTransactionHistoryPage } = await import("./history");
        const { createNetworkScope } = await import("@/lib/db/network-scope");
        const { rows } = await findTransactionHistoryPage(
          {
            billingScope: createNetworkScope(on),
            scope: "owned",
            userContext: {
              source: "context",
              userId: user,
              organizationId: null,
            },
            workspaceContext: {
              workspaceId: workspace,
              userId: user,
              organizationId: null,
            },
          },
          { take: 10 },
        );
        expect(
          rows.map(({ sokoBotId, sokoBotTurnSource, sokoBotScheduleName }) => ({
            sokoBotId,
            sokoBotTurnSource,
            sokoBotScheduleName,
          })),
        ).toEqual([
          {
            sokoBotId: bot,
            sokoBotTurnSource: "SCHEDULE",
            sokoBotScheduleName: scheduleName(on),
          },
        ]);
      },
      60_000,
    );
  },
);
