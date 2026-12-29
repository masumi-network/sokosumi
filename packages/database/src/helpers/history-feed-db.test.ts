import assert from "node:assert/strict";

import { afterAll, describe, it } from "vitest";

import { createPrismaClient } from "../client.js";
import {
  configureSqlTables,
  netTable,
  netType,
  sharedTable,
  sharedType,
} from "../sql-tables.js";

const databaseUrl = process.env.DATABASE_URL;
const shouldRunDatabaseTests =
  Boolean(databaseUrl) && process.env.RUN_DATABASE_INTEGRATION_TESTS === "true";

const describeDatabase = shouldRunDatabaseTests ? describe : describe.skip;
const prisma = databaseUrl ? createPrismaClient(databaseUrl) : null;

describeDatabase("history feed database triggers", () => {
  const restoreSqlTables = configureSqlTables({
    shared: process.env.DATABASE_SCHEMA_SHARED ?? "public",
    mainnet: process.env.DATABASE_SCHEMA_MAINNET ?? "public",
    preprod: process.env.DATABASE_SCHEMA_PREPROD ?? "public",
    preprodOn: false,
  });
  afterAll(async () => {
    restoreSqlTables();
    await prisma?.$disconnect();
  });

  it("creates and archives task history rows from database triggers", async () => {
    assert.ok(prisma);

    const suffix = crypto.randomUUID();
    const userId = `history-user-${suffix}`;
    const taskId = `history-task-${suffix}`;
    const email = `history-${suffix}@example.test`;

    try {
      // A statement cannot see the rows its own triggers write, so each check
      // reads the feed in a second one.
      await prisma.$executeRaw`
        WITH created_user AS (
          INSERT INTO ${sharedTable("user")} (
            "id",
            "name",
            "email",
            "emailVerified",
            "createdAt",
            "updatedAt"
          )
          VALUES (
            ${userId},
            'History Trigger User',
            ${email},
            true,
            NOW(),
            NOW()
          )
          RETURNING "id"
        ),
        created_workspace AS (
          INSERT INTO ${sharedTable("workspace")} (
            "id",
            "createdAt",
            "updatedAt",
            "userId"
          )
          SELECT gen_random_uuid(), NOW(), NOW(), "id"
          FROM created_user
          RETURNING "id"
        ),
        created_task AS (
          INSERT INTO ${sharedTable("task")} (
            "id",
            "createdAt",
            "updatedAt",
            "ownerId",
            "creatorUserId",
            "name",
            "description",
            "status",
            "workspaceId"
          )
          SELECT
            ${taskId},
            NOW(),
            NOW(),
            ${userId},
            ${userId},
            'History trigger task',
            'Created by trigger test',
            'READY',
            "id"
          FROM created_workspace
          RETURNING "id"
        )
        SELECT "id" FROM created_task
      `;
      const rows = await prisma.$queryRaw<
        Array<{
          archivedAt: Date | null;
          entityId: string;
          kind: string;
          status: string;
          title: string;
        }>
      >`
        SELECT
          "kind"::TEXT AS "kind",
          "entityId",
          "title",
          "status",
          "archivedAt"
        FROM ${sharedTable("history")}
        WHERE "kind" = 'TASK'::${sharedType("HistoryKind")}
          AND "entityId" = ${taskId}
      `;

      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.kind, "TASK");
      assert.equal(rows[0]?.entityId, taskId);
      assert.equal(rows[0]?.title, "History trigger task");
      assert.equal(rows[0]?.status, "READY");
      assert.equal(rows[0]?.archivedAt, null);

      await prisma.$executeRaw`
        UPDATE ${sharedTable("task")}
        SET "archivedAt" = NOW()
        WHERE "id" = ${taskId}
      `;
      const archivedRows = await prisma.$queryRaw<
        Array<{ archivedAt: Date | null }>
      >`
        SELECT "archivedAt"
        FROM ${sharedTable("history")}
        WHERE "kind" = 'TASK'::${sharedType("HistoryKind")}
          AND "entityId" = ${taskId}
      `;

      assert.equal(archivedRows.length, 1);
      assert.ok(archivedRows[0]?.archivedAt instanceof Date);
    } finally {
      await prisma.$executeRaw`
        DELETE FROM ${sharedTable("history")}
        WHERE "entityId" = ${taskId}
      `;
      await prisma.$executeRaw`
        DELETE FROM ${sharedTable("task")}
        WHERE "id" = ${taskId}
      `;
      await prisma.$executeRaw`
        DELETE FROM ${sharedTable("user")}
        WHERE "id" = ${userId}
      `;
    }
  });

  it("recomputes job history status when jobInput is submitted", async () => {
    assert.ok(prisma);

    const suffix = crypto.randomUUID();
    const userId = `history-job-user-${suffix}`;
    const jobId = `history-job-${suffix}`;
    const eventId = `history-job-event-${suffix}`;
    const agentId = `history-agent-${suffix}`;
    const pricingId = `history-pricing-${suffix}`;
    const email = `history-job-${suffix}@example.test`;

    try {
      await prisma.$executeRaw`
        WITH created_user AS (
          INSERT INTO ${sharedTable("user")} (
            "id",
            "name",
            "email",
            "emailVerified",
            "createdAt",
            "updatedAt"
          )
          VALUES (
            ${userId},
            'History Job Trigger User',
            ${email},
            true,
            NOW(),
            NOW()
          )
          RETURNING "id"
        ),
        created_workspace AS (
          INSERT INTO ${sharedTable("workspace")} (
            "id",
            "createdAt",
            "updatedAt",
            "userId"
          )
          SELECT gen_random_uuid(), NOW(), NOW(), "id"
          FROM created_user
          RETURNING "id"
        ),
        created_pricing AS (
          INSERT INTO ${netTable("mainnet", "AgentPricing")} (
            "id",
            "createdAt",
            "updatedAt",
            "pricingType"
          )
          VALUES (
            ${pricingId},
            NOW(),
            NOW(),
            'FREE'::${netType("mainnet", "PricingType")}
          )
          RETURNING "id"
        ),
        created_agent AS (
          INSERT INTO ${netTable("mainnet", "Agent")} (
            "id",
            "createdAt",
            "updatedAt",
            "blockchainIdentifier",
            "name",
            "apiBaseUrl",
            "lastUptimeCheck",
            "uptimeCount",
            "uptimeCheckCount",
            "pricingId",
            "isShown"
          )
          SELECT
            ${agentId},
            NOW(),
            NOW(),
            ${`history-agent-${suffix}`},
            'History Trigger Agent',
            'https://example.test/agent',
            NOW(),
            1,
            1,
            "id",
            true
          FROM created_pricing
          RETURNING "id"
        ),
        created_job AS (
          INSERT INTO ${netTable("mainnet", "Job")} (
            "id",
            "createdAt",
            "updatedAt",
            "ownerId",
            "agentId",
            "agentJobId",
            "jobType",
            "workspaceId"
          )
          SELECT
            ${jobId},
            NOW(),
            NOW(),
            ${userId},
            "id",
            ${`remote-${suffix}`},
            'FREE'::${netType("mainnet", "JobType")},
            (SELECT "id" FROM created_workspace)
          FROM created_agent
          RETURNING "id"
        ),
        created_event AS (
          INSERT INTO ${netTable("mainnet", "jobEvent")} (
            "id",
            "createdAt",
            "updatedAt",
            "jobId",
            "status"
          )
          SELECT
            ${eventId},
            NOW(),
            NOW(),
            "id",
            'AWAITING_INPUT'::${netType("mainnet", "AgentJobStatus")}
          FROM created_job
          RETURNING "id"
        )
        SELECT "id" FROM created_event
      `;
      const beforeInputRows = await prisma.$queryRaw<Array<{ status: string }>>`
        SELECT "status"
        FROM ${sharedTable("history")}
        WHERE "kind" = 'JOB'::${sharedType("HistoryKind")}
          AND "entityId" = ${jobId}
      `;

      assert.equal(beforeInputRows.length, 1);
      assert.equal(beforeInputRows[0]?.status, "input_required");

      await prisma.$executeRaw`
        INSERT INTO ${netTable("mainnet", "jobInput")} (
          "id",
          "createdAt",
          "updatedAt",
          "eventId",
          "input"
        )
        VALUES (
          ${`history-job-input-${suffix}`},
          NOW(),
          NOW(),
          ${eventId},
          '{"answer":"yes"}'
        )
      `;
      const afterInputRows = await prisma.$queryRaw<Array<{ status: string }>>`
        SELECT "status"
        FROM ${sharedTable("history")}
        WHERE "kind" = 'JOB'::${sharedType("HistoryKind")}
          AND "entityId" = ${jobId}
      `;

      assert.equal(afterInputRows.length, 1);
      assert.equal(afterInputRows[0]?.status, "processing");
    } finally {
      await prisma.$executeRaw`
        DELETE FROM ${sharedTable("history")}
        WHERE "entityId" = ${jobId}
      `;
      await prisma.$executeRaw`
        DELETE FROM ${netTable("mainnet", "Job")}
        WHERE "id" = ${jobId}
      `;
      await prisma.$executeRaw`
        DELETE FROM ${sharedTable("user")}
        WHERE "id" = ${userId}
      `;
    }
  });
});
