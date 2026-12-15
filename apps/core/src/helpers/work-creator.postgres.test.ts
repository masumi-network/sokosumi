import { randomUUID } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import {
  createSqlTables,
  sqlTableLayoutFromEnv,
} from "@sokosumi/database/sql-tables";
import { describe, expect, it } from "vitest";
import { rolledBack } from "@/test/split-layout";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const { netTable, netType, sharedTable } = createSqlTables(
  sqlTableLayoutFromEnv(process.env),
);

async function seedActors(tx: Prisma.TransactionClient) {
  const ada = `ada-${randomUUID()}`;
  const cy = `cy-${randomUUID()}`;
  for (const id of [ada, cy]) {
    await tx.user.create({
      data: {
        id,
        name: id,
        email: `${id}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
  }
  const { id: workspaceId } = await tx.workspace.create({
    data: { userId: ada },
  });
  const vendorId = randomUUID();
  const coworkerId = `cow-${randomUUID()}`;
  await tx.vendor.create({
    data: { id: vendorId, name: "Creator vendor", slug: `vendor-${vendorId}` },
  });
  await tx.coworker.create({
    data: { id: coworkerId, slug: coworkerId, name: "Coworker", vendorId },
  });
  const pricingId = randomUUID();
  const agentId = randomUUID();
  await tx.$executeRaw`
    INSERT INTO ${netTable("mainnet", "AgentPricing")} ("id", "updatedAt", "pricingType")
    VALUES (${pricingId}, NOW(), 'FREE'::${netType("mainnet", "PricingType")})`;
  await tx.$executeRaw`
    INSERT INTO ${netTable("mainnet", "Agent")} (
      "id", "updatedAt", "blockchainIdentifier", "name", "lastUptimeCheck",
      "uptimeCount", "uptimeCheckCount", "pricingId", "isShown")
    VALUES (${agentId}, NOW(), ${agentId}, 'Agent', NOW(), 1, 1, ${pricingId}, true)`;
  return { ada, cy, workspaceId, coworkerId, agentId };
}

async function expectRefused(
  tx: Prisma.TransactionClient,
  run: () => Promise<unknown>,
  constraint: string,
) {
  await tx.$executeRawUnsafe("SAVEPOINT refused");
  await expect(run()).rejects.toThrow(constraint);
  await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT refused");
}

describe.skipIf(!enabled)("Work Creator constraints", () => {
  it("refuses more than one Creator", async () => {
    await rolledBack(async (tx) => {
      const { ada, workspaceId, coworkerId, agentId } = await seedActors(tx);

      await expectRefused(
        tx,
        () =>
          tx.$executeRaw`
            INSERT INTO ${sharedTable("task")} (
              "id", "updatedAt", "workspaceId", "ownerId", "creatorUserId", "creatorCoworkerId", "name"
            ) VALUES (
              ${randomUUID()}, NOW(), ${workspaceId}::uuid, ${ada}, ${ada}, ${coworkerId}, 'Two creators'
            )`,
        "task_creator_at_most_one_check",
      );

      await expectRefused(
        tx,
        () =>
          tx.$executeRaw`
            INSERT INTO ${sharedTable("task_schedule")} (
              "id", "updatedAt", "workspaceId", "ownerId", "creatorUserId", "creatorCoworkerId",
              "expr", "timezone", "anchorAt", "ruleEffectiveFrom", "epochId", "name"
            ) VALUES (
              ${randomUUID()}::uuid, NOW(), ${workspaceId}::uuid, ${ada}, ${ada}, ${coworkerId},
              '0 9 * * *', 'UTC', NOW(), NOW(), ${randomUUID()}::uuid, 'Two creators'
            )`,
        "task_schedule_creator_at_most_one_check",
      );

      await expectRefused(
        tx,
        () =>
          tx.$executeRaw`
            INSERT INTO ${netTable("mainnet", "Job")} (
              "id", "updatedAt", "ownerId", "creatorUserId", "creatorCoworkerId",
              "agentId", "agentJobId", "jobType", "workspaceId"
            ) VALUES (
              ${randomUUID()}, NOW(), ${ada}, ${ada}, ${coworkerId},
              ${agentId}, 'remote', 'FREE'::${netType("mainnet", "JobType")}, ${workspaceId}::uuid
            )`,
        "Job_creator_at_most_one_check",
      );
    });
  });

  it("empties a deleted person's Creator column instead of failing", async () => {
    await rolledBack(async (tx) => {
      const { ada, cy, workspaceId, agentId } = await seedActors(tx);
      const taskId = `made-by-cy-${randomUUID()}`;
      const scheduleId = randomUUID();
      const jobId = `job-made-by-cy-${randomUUID()}`;

      await tx.$executeRaw`
        INSERT INTO ${sharedTable("task")} (
          "id", "updatedAt", "workspaceId", "ownerId", "creatorUserId", "name"
        ) VALUES (
          ${taskId}, NOW(), ${workspaceId}::uuid, ${ada}, ${cy}, 'Made by Cy'
        )`;
      await tx.$executeRaw`
        INSERT INTO ${sharedTable("task_schedule")} (
          "id", "updatedAt", "workspaceId", "ownerId", "creatorUserId",
          "expr", "timezone", "anchorAt", "ruleEffectiveFrom", "epochId", "name"
        ) VALUES (
          ${scheduleId}::uuid, NOW(), ${workspaceId}::uuid, ${ada}, ${cy},
          '0 9 * * *', 'UTC', NOW(), NOW(), ${randomUUID()}::uuid, 'Made by Cy'
        )`;
      await tx.$executeRaw`
        INSERT INTO ${netTable("mainnet", "Job")} (
          "id", "updatedAt", "ownerId", "creatorUserId", "agentId", "agentJobId", "jobType", "workspaceId"
        ) VALUES (
          ${jobId}, NOW(), ${ada}, ${cy}, ${agentId}, 'remote',
          'FREE'::${netType("mainnet", "JobType")}, ${workspaceId}::uuid
        )`;

      await tx.$executeRaw`DELETE FROM ${sharedTable("user")} WHERE id = ${cy}`;

      const [task] = await tx.$queryRaw<
        { id: string; creatorUserId: string | null }[]
      >`
        SELECT id, "creatorUserId" FROM ${sharedTable("task")} WHERE id = ${taskId}`;
      const [schedule] = await tx.$queryRaw<
        { id: string; creatorUserId: string | null }[]
      >`
        SELECT id::text AS id, "creatorUserId" FROM ${sharedTable("task_schedule")} WHERE id = ${scheduleId}::uuid`;
      const [job] = await tx.$queryRaw<
        { id: string; creatorUserId: string | null }[]
      >`
        SELECT id, "creatorUserId" FROM ${netTable("mainnet", "Job")} WHERE id = ${jobId}`;

      expect(task).toEqual({ id: taskId, creatorUserId: null });
      expect(schedule).toEqual({ id: scheduleId, creatorUserId: null });
      expect(job).toEqual({ id: jobId, creatorUserId: null });
    });
  });
});
