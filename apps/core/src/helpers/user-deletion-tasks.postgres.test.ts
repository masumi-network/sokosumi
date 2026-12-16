import { randomUUID } from "node:crypto";
import {
  type Prisma,
  TaskScheduleState,
  TaskVisibility,
} from "@sokosumi/database";
import { createPrismaClient, PrismaRaw } from "@sokosumi/database/client";
import {
  createSqlTables,
  sqlTableLayoutFromEnv,
} from "@sokosumi/database/sql-tables";
import { afterAll, describe, expect, it } from "vitest";
import { buildRuntimeCoworkerVisibilityWhere } from "@/routes/v1/coworkers/self-service";
import { testSchemaNames } from "@/test/split-layout";

import { prepareTasksForUserDeletion } from "./user-deletion-tasks";

const { netTable, netType } = createSqlTables(
  sqlTableLayoutFromEnv(process.env),
);

const url = process.env.DATABASE_URL;
const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  url?.startsWith("postgres");
const db =
  enabled && url
    ? createPrismaClient(url, {
        schema: testSchemaNames().DATABASE_SCHEMA_SHARED,
      })
    : null;
afterAll(async () => {
  await db?.$disconnect();
});

type Tx = Prisma.TransactionClient;

async function createPerson(tx: Tx, name: string) {
  const id = randomUUID();
  await tx.user.create({
    data: {
      id,
      name,
      email: `${id}@example.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  });
  return id;
}

async function seedWorkspaceWork(tx: Tx) {
  const ada = await createPerson(tx, "Ada");
  const bob = await createPerson(tx, "Bob");
  const organizationId = randomUUID();
  const workspaceId = randomUUID();
  const personalWorkspaceId = randomUUID();
  const coworkerVendorId = randomUUID();
  const coworkerId = randomUUID();
  await tx.workspace.create({ data: { id: personalWorkspaceId, userId: ada } });
  await tx.organization.create({
    data: {
      id: organizationId,
      name: "Acme",
      slug: `acme-${organizationId}`,
      createdAt: new Date(),
      members: {
        create: [
          { userId: ada, role: "member" },
          { userId: bob, role: "owner" },
        ],
      },
      workspace: { create: { id: workspaceId } },
    },
  });
  await tx.vendor.create({
    data: {
      id: coworkerVendorId,
      name: "Vendor",
      slug: `vendor-${coworkerVendorId}`,
    },
  });
  await tx.coworker.create({
    data: {
      id: coworkerId,
      name: "Coworker",
      slug: `coworker-${coworkerId}`,
      vendorId: coworkerVendorId,
    },
  });
  const agentId = randomUUID();
  await tx.$executeRaw`
    INSERT INTO ${netTable("mainnet", "AgentPricing")} ("id", "createdAt", "updatedAt", "pricingType")
    VALUES (${agentId}, NOW(), NOW(), 'FREE'::${netType("mainnet", "PricingType")})
  `;
  await tx.$executeRaw`
    INSERT INTO ${netTable("mainnet", "Agent")} (
      "id", "createdAt", "updatedAt", "blockchainIdentifier", "name", "apiBaseUrl",
      "lastUptimeCheck", "pricingId", "uptimeCount", "uptimeCheckCount", "isShown"
    ) VALUES (
      ${agentId}, NOW(), NOW(), ${`chain-${agentId}`}, 'Research Agent', 'https://example.test/agent',
      NOW(), ${agentId}, 1, 1, TRUE
    )
  `;

  const task = (name: string, data: Partial<Prisma.TaskUncheckedCreateInput>) =>
    tx.task.create({
      data: {
        name,
        workspaceId,
        organizationId,
        ownerId: ada,
        creatorUserId: ada,
        ...data,
      },
    });
  const publicTask = await task("Ada's public task", {});
  const privateTask = await task("Ada's private task", {
    visibility: TaskVisibility.PRIVATE,
  });
  const madeForAdaTask = await task("Made for Ada by a Coworker", {
    creatorUserId: null,
    creatorCoworkerId: coworkerId,
  });
  const bobsPrivateTask = await task("Bob's private task", {
    ownerId: bob,
    creatorUserId: bob,
    visibility: TaskVisibility.PRIVATE,
  });
  const personalTask = await task("Ada's personal task", {
    workspaceId: personalWorkspaceId,
    organizationId: null,
  });

  const schedule = (
    name: string,
    data: Partial<Prisma.TaskScheduleUncheckedCreateInput>,
  ) =>
    tx.taskSchedule.create({
      data: {
        name,
        workspaceId,
        organizationId,
        ownerId: ada,
        creatorUserId: ada,
        expr: "0 9 * * 1",
        timezone: "UTC",
        anchorAt: new Date(),
        ruleEffectiveFrom: new Date(),
        epochId: randomUUID(),
        ...data,
      },
    });
  const publicSchedule = await schedule("Ada's weekly review", {});
  const privateSchedule = await schedule("Ada's private review", {
    visibility: TaskVisibility.PRIVATE,
  });
  const bobsSchedule = await schedule("Bob's weekly review", {
    ownerId: bob,
    creatorUserId: bob,
  });

  async function job(
    name: string,
    data: {
      taskId?: string;
      workspaceId?: string;
      organizationId?: string | null;
    },
  ) {
    const id = randomUUID();
    const jobOrganizationId =
      data.organizationId === undefined ? organizationId : data.organizationId;
    await tx.$executeRaw`
      INSERT INTO ${netTable("mainnet", "Job")} (
        "id", "createdAt", "updatedAt", "name", "agentId", "agentJobId", "jobType",
        "workspaceId", "organizationId", "ownerId", "creatorUserId", "taskId"
      ) VALUES (
        ${id}, NOW(), NOW(), ${name}, ${agentId}, ${randomUUID()}, 'FREE'::${netType("mainnet", "JobType")},
        ${data.workspaceId ?? workspaceId}::uuid, ${jobOrganizationId}, ${ada}, ${ada}, ${data.taskId ?? null}
      )
    `;
    return { id };
  }
  const publicJob = await job("Job on the public task", {
    taskId: publicTask.id,
  });
  const privateJob = await job("Job on the private task", {
    taskId: privateTask.id,
  });
  const looseJob = await job("Job without a task", {});
  const personalJob = await job("Personal job", {
    workspaceId: personalWorkspaceId,
    organizationId: null,
  });

  return {
    ada,
    bob,
    agentId,
    coworkerId,
    workspaceId,
    organizationId,
    tasks: {
      publicTask,
      privateTask,
      madeForAdaTask,
      bobsPrivateTask,
      personalTask,
    },
    schedules: { publicSchedule, privateSchedule, bobsSchedule },
    jobs: { publicJob, privateJob, looseJob, personalJob },
  };
}

const rollback = new Error("Rollback fixture");

async function inRolledBackTransaction(run: (tx: Tx) => Promise<void>) {
  if (!db) throw new Error("Missing integration database");
  await expect(
    db.$transaction(
      async (tx) => {
        await run(tx);
        throw rollback;
      },
      { timeout: 30_000 },
    ),
  ).rejects.toBe(rollback);
}

/** Runs the deletion inside the fixture transaction so it rolls back too. */
function deleteAccount(tx: Tx, userId: string) {
  return prepareTasksForUserDeletion(userId, {
    $transaction: (callback: (client: Tx) => Promise<unknown>) => callback(tx),
  } as never);
}

// Real Postgres: foreign keys, CHECKs and the history triggers decide what
// survives an account deletion, so a mocked client cannot prove it.
describe.skipIf(!enabled)("account deletion keeps public work", () => {
  it("deletes the person's private work and keeps their public work without an Owner", async () => {
    await inRolledBackTransaction(async (tx) => {
      const { ada, bob, coworkerId, tasks, jobs } = await seedWorkspaceWork(tx);

      await deleteAccount(tx, ada);

      const keptTasks = await tx.task.findMany({
        where: { id: { in: Object.values(tasks).map((task) => task.id) } },
        select: {
          id: true,
          ownerId: true,
          creatorUserId: true,
          creatorCoworkerId: true,
        },
        orderBy: { name: "asc" },
      });
      expect(keptTasks).toEqual([
        {
          id: tasks.publicTask.id,
          ownerId: null,
          creatorUserId: null,
          creatorCoworkerId: null,
        },
        {
          id: tasks.bobsPrivateTask.id,
          ownerId: bob,
          creatorUserId: bob,
          creatorCoworkerId: null,
        },
        {
          id: tasks.madeForAdaTask.id,
          ownerId: null,
          creatorUserId: null,
          creatorCoworkerId: coworkerId,
        },
      ]);

      const keptJobs = await tx.$queryRaw<
        { id: string; ownerId: string | null; creatorUserId: string | null }[]
      >`
        SELECT "id", "ownerId", "creatorUserId"
        FROM ${netTable("mainnet", "Job")} WHERE "id" IN (${PrismaRaw.join(Object.values(jobs).map((job) => job.id))})
        ORDER BY "name"
      `;
      expect(keptJobs).toEqual([
        { id: jobs.publicJob.id, ownerId: null, creatorUserId: null },
        { id: jobs.looseJob.id, ownerId: null, creatorUserId: null },
      ]);
    });
  });

  it("retires the Coworkers the person's runtime answered and revokes their keys", async () => {
    await inRolledBackTransaction(async (tx) => {
      const ada = await createPerson(tx, "Ada");
      const vendorId = randomUUID();
      const coworkerId = randomUUID();
      await tx.vendor.create({
        data: { id: vendorId, name: "Vendor", slug: `vendor-${vendorId}` },
      });
      await tx.coworker.create({
        data: {
          id: coworkerId,
          name: "Ada's agent",
          slug: `agent-${coworkerId}`,
          vendorId,
          capabilities: ["chat"],
          chatRuntimeOwnerUserId: ada,
        },
      });
      // An admin-configured Coworker the same runtime also answers.
      const mixedId = randomUUID();
      await tx.coworker.create({
        data: {
          id: mixedId,
          name: "Ada's Task agent",
          slug: `agent-${mixedId}`,
          vendorId,
          capabilities: ["chat", "tasks"],
          baseURL: "https://provider.example/v1",
          chatRuntimeOwnerUserId: ada,
        },
      });
      for (const id of [coworkerId, mixedId]) {
        await tx.coworkerApiKey.create({
          data: {
            coworkerId: id,
            keyHash: `hash-${id}`,
            keyStart: "coworker_test",
          },
        });
      }

      await deleteAccount(tx, ada);

      // Without an owner none of its self-service limits apply, so it must not stay usable.
      expect(
        await tx.coworker.findUniqueOrThrow({
          where: { id: coworkerId },
          select: { archivedAt: true, chatRuntimeOwnerUserId: true },
        }),
      ).toEqual({ archivedAt: expect.any(Date), chatRuntimeOwnerUserId: null });
      expect(
        await tx.coworkerApiKey.count({
          where: { coworkerId, revokedAt: null },
        }),
      ).toBe(0);
      // And it stays private: an unrelated person cannot list or read it.
      const stranger = await createPerson(tx, "Stranger");
      const visible = buildRuntimeCoworkerVisibilityWhere({
        actor: "user",
        userId: stranger,
        organizationId: null,
        role: "user",
      });
      expect(
        await tx.coworker.findMany({
          where: { id: { in: [coworkerId, mixedId] }, AND: [visible!] },
          select: { id: true },
        }),
      ).toEqual([{ id: mixedId }]);
      // The admin-configured one only loses its owner, as before.
      expect(
        await tx.coworker.findUniqueOrThrow({
          where: { id: mixedId },
          select: { archivedAt: true, chatRuntimeOwnerUserId: true },
        }),
      ).toEqual({ archivedAt: null, chatRuntimeOwnerUserId: null });
      expect(
        await tx.coworkerApiKey.count({
          where: { coworkerId: mixedId, revokedAt: null },
        }),
      ).toBe(1);
    });
  });

  it("keeps the public work in the workspace history without a member", async () => {
    await inRolledBackTransaction(async (tx) => {
      const { ada, tasks, jobs } = await seedWorkspaceWork(tx);

      await deleteAccount(tx, ada);

      const history = await tx.history.findMany({
        where: {
          entityId: {
            in: [
              tasks.publicTask.id,
              tasks.privateTask.id,
              jobs.publicJob.id,
              jobs.privateJob.id,
            ],
          },
        },
        select: { entityId: true, userId: true },
      });
      expect(history).toEqual(
        expect.arrayContaining([
          { entityId: tasks.publicTask.id, userId: null },
          { entityId: jobs.publicJob.id, userId: null },
        ]),
      );
      expect(history).toHaveLength(2);
    });
  });

  it("pauses the public Task Schedules the person owned and deletes their private ones", async () => {
    await inRolledBackTransaction(async (tx) => {
      const { ada, schedules } = await seedWorkspaceWork(tx);

      await deleteAccount(tx, ada);

      const kept = await tx.taskSchedule.findMany({
        where: {
          id: { in: Object.values(schedules).map((schedule) => schedule.id) },
        },
        select: { id: true, state: true, ownerId: true },
        orderBy: { name: "asc" },
      });
      expect(kept).toEqual([
        {
          id: schedules.publicSchedule.id,
          state: TaskScheduleState.PAUSED,
          ownerId: null,
        },
        {
          id: schedules.bobsSchedule.id,
          state: TaskScheduleState.ACTIVE,
          ownerId: expect.any(String),
        },
      ]);
    });
  });
});
