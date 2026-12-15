import { randomUUID } from "node:crypto";
import { PrismaRaw } from "@sokosumi/database/client";
import {
  createSqlTables,
  sqlTableLayoutFromEnv,
} from "@sokosumi/database/sql-tables";
import { describe, expect, it } from "vitest";
import { rolledBack } from "@/test/split-layout";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const layout = sqlTableLayoutFromEnv(process.env);
const { netTable, netType, sharedTable } = createSqlTables(layout);
const TABLES = [
  "soko_bot_turn",
  "soko_bot_delegation",
  "soko_bot_schedule",
] as const;

// Ticket 54: the schedule is a Network table, read here in Mainnet's schema.
const tableOf = (name: (typeof TABLES)[number]) =>
  name === "soko_bot_schedule" ? netTable("mainnet", name) : sharedTable(name);

describe.skipIf(!enabled)("Soko Bot network column", () => {
  it("enforces validated network checks and foreign-key actions on turn, delegation, and schedule", async () => {
    await rolledBack(async (tx) => {
      const userId = randomUUID();
      await tx.user.create({
        data: {
          id: userId,
          name: "Soko Bot owner",
          email: `${userId}@example.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      const { id: workspaceId } = await tx.workspace.create({
        data: { userId },
      });
      const { id: sokoBotId } = await tx.sokoBot.create({
        data: { userId, workspaceId },
      });
      const { id: taskId } = await tx.task.create({
        data: { workspaceId, name: "Watched Task" },
      });

      const pricingId = randomUUID();
      const agentId = randomUUID();
      const jobId = randomUUID();
      await tx.$executeRaw`
        INSERT INTO ${netTable("mainnet", "AgentPricing")} ("id", "updatedAt", "pricingType")
        VALUES (${pricingId}, NOW(), 'FREE'::${netType("mainnet", "PricingType")})`;
      await tx.$executeRaw`
        INSERT INTO ${netTable("mainnet", "Agent")} (
          "id", "updatedAt", "blockchainIdentifier", "name", "lastUptimeCheck",
          "uptimeCount", "uptimeCheckCount", "pricingId", "isShown")
        VALUES (${agentId}, NOW(), ${agentId}, 'Agent', NOW(), 1, 1, ${pricingId}, true)`;
      await tx.$executeRaw`
        INSERT INTO ${netTable("mainnet", "Job")} (
          "id", "updatedAt", "ownerId", "agentId", "agentJobId", "jobType", "workspaceId")
        VALUES (${jobId}, NOW(), ${userId}, ${agentId}, 'remote',
          'FREE'::${netType("mainnet", "JobType")}, ${workspaceId}::uuid)`;

      const updatedAt = new Date("2026-03-04T14:15:00.000Z");
      const turn = (network?: string) =>
        tx.sokoBotTurn.create({
          data: {
            sokoBotId,
            workspaceId,
            updatedAt,
            source: "CHAT",
            userMessage: "Turn",
            deadlineAt: new Date(),
            capabilityNames: [],
            clientTurnId: randomUUID(),
            ...(network === undefined ? {} : { network }),
          },
          select: { id: true },
        });
      const { id: turnId } = await turn("mainnet");

      const delegation = async (
        link: { jobId?: string; taskId?: string } = {},
        network?: string,
      ) => {
        const row = await tx.sokoBotDelegation.create({
          data: {
            turnId,
            updatedAt,
            toolCallId: randomUUID(),
            kind: link.taskId ? "TASK" : "JOB",
            action: "fixture",
            taskId: link.taskId ?? null,
            ...(network === undefined ? {} : { network }),
          },
          select: { id: true },
        });
        if (link.jobId) {
          await tx.$executeRaw`
            INSERT INTO ${netTable("mainnet", "soko_bot_delegation_job")} (
              "delegationId", "network", "jobId"
            ) VALUES (${row.id}::uuid, 'mainnet', ${link.jobId})`;
        }
        return row;
      };
      // The schedule is a Mainnet table, which this transaction reaches by raw SQL.
      const schedule = async (
        link: { jobId?: string; taskId?: string } = {},
        network?: string,
      ) => {
        const [row] = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO ${netTable("mainnet", "soko_bot_schedule")} (
            "id", "updatedAt", "sokoBotId", "workspaceId", "name", "timezone",
            "cronExpression", "prompt", "nextRunAt", "jobId", "taskId"
            ${network === undefined ? PrismaRaw.empty : PrismaRaw.sql`, "network"`}
          ) VALUES (
            ${randomUUID()}::uuid, ${updatedAt}::timestamp, ${sokoBotId}::uuid,
            ${workspaceId}::uuid, 'Schedule', 'UTC', '0 * * * *', 'Check in',
            ${new Date()}::timestamp, ${link.jobId ?? null}, ${link.taskId ?? null}
            ${network === undefined ? PrismaRaw.empty : PrismaRaw.sql`, ${network}`}
          )
          RETURNING "id"`;
        return { id: row!.id };
      };

      const jobDelegation = await delegation({ jobId }, "mainnet");
      const taskDelegation = await delegation({ taskId });
      const jobSchedule = await schedule({ jobId }, "mainnet");
      const taskSchedule = await schedule({ taskId });

      const scheduleRows = (id: string) =>
        tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM ${netTable("mainnet", "soko_bot_schedule")}
          WHERE "id" = ${id}::uuid`;
      const readTags = async (
        table: (typeof TABLES)[number],
        ids: readonly { id: string }[],
      ) => {
        const rows = await tx.$queryRaw<
          { id: string; network: string | null; updatedAt: Date }[]
        >`
          SELECT "id", "network", "updatedAt" FROM ${tableOf(table)}
          WHERE "id" = ANY(${ids.map(({ id }) => id)}::uuid[])
        `;
        return ids.map(({ id }) => rows.find((row) => row.id === id));
      };

      const validated = await tx.$queryRaw<{ conname: string }[]>`
        SELECT conname FROM pg_constraint
        WHERE contype = 'c' AND convalidated
          AND connamespace IN (SELECT oid FROM pg_namespace WHERE nspname = ANY(${[layout.shared, layout.mainnet]}))
          AND conname = ANY(${TABLES.map((table) => `${table}_network_check`)})
        ORDER BY conname
      `;
      expect(validated.map(({ conname }) => conname)).toEqual(
        TABLES.map((table) => `${table}_network_check`).sort(),
      );

      for (const [table, insert] of [
        ["soko_bot_turn", turn],
        ["soko_bot_delegation", (network?: string) => delegation({}, network)],
        ["soko_bot_schedule", (network?: string) => schedule({}, network)],
      ] as const) {
        const untagged = await insert();
        const preprod = await insert("preprod");
        expect(await readTags(table, [untagged, preprod])).toEqual([
          { ...untagged, network: null, updatedAt },
          { ...preprod, network: "preprod", updatedAt },
        ]);
        await tx.$executeRawUnsafe("SAVEPOINT invalid_network");
        await expect(insert("testnet")).rejects.toThrow(
          `${table}_network_check`,
        );
        await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT invalid_network");
      }

      await tx.$executeRaw`DELETE FROM ${netTable("mainnet", "Job")} WHERE "id" = ${jobId}`;
      await expect(
        tx.$queryRaw`SELECT "delegationId" FROM ${netTable("mainnet", "soko_bot_delegation_job")} WHERE "delegationId" = ${jobDelegation.id}::uuid`,
      ).resolves.toEqual([]);
      await expect(
        tx.sokoBotDelegation.findUnique({ where: { id: jobDelegation.id } }),
      ).resolves.toMatchObject({ network: "mainnet" });
      await expect(scheduleRows(jobSchedule.id)).resolves.toEqual([]);

      await tx.task.delete({ where: { id: taskId } });
      await expect(
        tx.sokoBotDelegation.findUnique({ where: { id: taskDelegation.id } }),
      ).resolves.toMatchObject({ taskId: null, network: null });
      await expect(scheduleRows(taskSchedule.id)).resolves.toEqual([]);

      await tx.sokoBotTurn.delete({ where: { id: turnId } });
      await expect(
        tx.sokoBotDelegation.count({ where: { turnId } }),
      ).resolves.toBe(0);
    });
  });
});
