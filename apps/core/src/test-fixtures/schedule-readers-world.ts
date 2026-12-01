import { randomUUID } from "node:crypto";

import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import type { Network } from "@/lib/network";
import { seedAgent, seedJob } from "@/test-fixtures/user-deletion-world";

/** Every schedule of the world, by the row shape a reader can get wrong. */
export type ScheduleReadersRow =
  /** The member's own bot; another member asked for it. */
  | "ownBotOtherAsked"
  /** Another member's personal bot; the member asked for it. */
  | "otherBotMemberAsked"
  /** Another member's personal bot; that member asked for it. */
  | "otherBot"
  /** A shared bot of the Organization's Workspace. */
  | "sharedBot"
  /** A shared bot that is deleted. */
  | "deletedSharedBot"
  /** A shared bot that is archived. */
  | "archivedSharedBot"
  /** A built-in rhythm of the member's bot. */
  | "rhythm"
  /** The member's bot following a Task. */
  | "followsTask"
  /** The member's bot following a Job. */
  | "followsJob"
  /** The member's bot in their personal Workspace, with 21 runs, the newest failed. */
  | "personal"
  /** A shared bot in the member's personal Workspace, no Organization. */
  | "sharedBotNoOrg";

export interface ScheduleReadersWorld {
  now: Date;
  memberId: string;
  otherId: string;
  organizationId: string;
  /** The Organization's Workspace. */
  workspaceId: string;
  /** The member's personal Workspace. */
  personalWorkspaceId: string;
  bots: {
    member: string;
    other: string;
    shared: string;
    deletedShared: string;
    archivedShared: string;
    personal: string;
    sharedPersonal: string;
  };
  schedules: Record<ScheduleReadersRow, string>;
  /** The newest run of `personal`: FAILED, attempt 1. */
  failedRunId: string;
  agentId: string;
  jobId: string;
}

const HOUR = 60 * 60 * 1_000;
const PROMPT = "Check in.";

/**
 * Seeds the world in Mainnet's tables, committed. `now` is the application's
 * clock the test fixes: each schedule runs next at the hour after it.
 */
export async function seedScheduleReadersWorld(
  now: Date,
): Promise<ScheduleReadersWorld> {
  const mainnet = createNetworkScope("mainnet");
  const memberId = randomUUID();
  const otherId = randomUUID();
  for (const id of [memberId, otherId]) {
    await prisma.user.create({
      data: {
        id,
        name: id === memberId ? "Member" : "Other member",
        email: `${id}@example.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      },
    });
  }
  const organizationId = randomUUID();
  await prisma.organization.create({
    data: {
      id: organizationId,
      name: "Schedule readers",
      slug: `schedule-readers-${organizationId.slice(0, 8)}`,
      createdAt: now,
    },
  });
  await prisma.member.createMany({
    data: [memberId, otherId].map((userId) => ({ userId, organizationId })),
  });
  const workspaceId = (
    await prisma.workspace.create({ data: { organizationId } })
  ).id;
  const personalWorkspaceId = (
    await prisma.workspace.create({ data: { userId: memberId } })
  ).id;
  const grant = await mainnet.networkDb.transaction.create({
    data: { userId: memberId, amount: 100_000n * 10_000_000_000n },
  });
  await mainnet.networkDb.creditBucket.create({
    data: {
      userId: memberId,
      amount: grant.amount,
      sourceTransactionId: grant.id,
    },
  });
  const bot = async (data: {
    userId: string | null;
    workspaceId: string;
    deletedAt?: Date;
    archivedAt?: Date;
  }) =>
    (
      await prisma.sokoBot.create({
        data: {
          ...data,
          versionId: "v36",
          status: "RUNNING",
          proactiveDailyLimit: 10_000,
        },
      })
    ).id;
  const bots = {
    member: await bot({ userId: memberId, workspaceId }),
    other: await bot({ userId: otherId, workspaceId }),
    shared: await bot({ userId: null, workspaceId }),
    deletedShared: await bot({ userId: null, workspaceId, deletedAt: now }),
    archivedShared: await bot({ userId: null, workspaceId, archivedAt: now }),
    personal: await bot({
      userId: memberId,
      workspaceId: personalWorkspaceId,
    }),
    sharedPersonal: await bot({
      userId: null,
      workspaceId: personalWorkspaceId,
    }),
  };
  const taskId = (
    await prisma.task.create({
      data: { workspaceId, ownerId: memberId, name: "Followed task" },
    })
  ).id;
  const agentId = randomUUID();
  const jobId = randomUUID();
  await seedAgent(prisma, "mainnet", agentId);
  await seedJob(prisma, "mainnet", {
    id: jobId,
    agentId,
    workspaceId,
    ownerId: memberId,
  });
  const nextRunAt = new Date(Math.ceil(now.getTime() / HOUR) * HOUR);
  const schedule = async (
    name: ScheduleReadersRow,
    data: {
      sokoBotId: string;
      requestedByUserId: string | null;
      workspaceId?: string;
      systemKey?: string;
      taskId?: string;
      jobId?: string;
    },
  ) =>
    (
      await mainnet.networkDb.sokoBotSchedule.create({
        data: {
          network: "mainnet",
          workspaceId,
          name,
          timezone: "UTC",
          cronExpression: "0 * * * *",
          prompt: PROMPT,
          nextRunAt,
          ...data,
        },
      })
    ).id;
  const schedules: Record<ScheduleReadersRow, string> = {
    ownBotOtherAsked: await schedule("ownBotOtherAsked", {
      sokoBotId: bots.member,
      requestedByUserId: otherId,
    }),
    otherBotMemberAsked: await schedule("otherBotMemberAsked", {
      sokoBotId: bots.other,
      requestedByUserId: memberId,
    }),
    otherBot: await schedule("otherBot", {
      sokoBotId: bots.other,
      requestedByUserId: otherId,
    }),
    sharedBot: await schedule("sharedBot", {
      sokoBotId: bots.shared,
      requestedByUserId: otherId,
    }),
    deletedSharedBot: await schedule("deletedSharedBot", {
      sokoBotId: bots.deletedShared,
      requestedByUserId: null,
    }),
    archivedSharedBot: await schedule("archivedSharedBot", {
      sokoBotId: bots.archivedShared,
      requestedByUserId: null,
    }),
    rhythm: await schedule("rhythm", {
      sokoBotId: bots.member,
      requestedByUserId: null,
      systemKey: "daily-briefing",
    }),
    followsTask: await schedule("followsTask", {
      sokoBotId: bots.member,
      requestedByUserId: memberId,
      taskId,
    }),
    followsJob: await schedule("followsJob", {
      sokoBotId: bots.member,
      requestedByUserId: memberId,
      jobId,
    }),
    personal: await schedule("personal", {
      sokoBotId: bots.personal,
      requestedByUserId: memberId,
      workspaceId: personalWorkspaceId,
    }),
    sharedBotNoOrg: await schedule("sharedBotNoOrg", {
      sokoBotId: bots.sharedPersonal,
      requestedByUserId: otherId,
      workspaceId: personalWorkspaceId,
    }),
  };
  // 21 runs, one more than the admin detail shows; the newest failed.
  await mainnet.networkDb.sokoBotScheduleRun.createMany({
    data: Array.from({ length: 20 }, (_, index) => ({
      scheduleId: schedules.personal,
      scheduledFor: new Date(nextRunAt.getTime() - (index + 2) * HOUR),
      status: "COMPLETED" as const,
      prompt: PROMPT,
      completedAt: new Date(nextRunAt.getTime() - (index + 2) * HOUR),
    })),
  });
  const failedRunId = (
    await mainnet.networkDb.sokoBotScheduleRun.create({
      data: {
        scheduleId: schedules.personal,
        scheduledFor: new Date(nextRunAt.getTime() - HOUR),
        status: "FAILED",
        attempt: 1,
        prompt: PROMPT,
        errorKind: "provider_down",
        completedAt: new Date(nextRunAt.getTime() - HOUR / 2),
      },
    })
  ).id;
  await mainnet.networkDb.sokoBotScheduleRunChange.create({
    data: {
      scheduleId: schedules.personal,
      originalAt: new Date(nextRunAt.getTime() + HOUR),
      scheduledAt: new Date(nextRunAt.getTime() + HOUR + HOUR / 2),
    },
  });
  return {
    now,
    memberId,
    otherId,
    organizationId,
    workspaceId,
    personalWorkspaceId,
    bots,
    schedules,
    failedRunId,
    agentId,
    jobId,
  };
}

/** One schedule of `sokoBotId` in `network`'s table, with a run and a change. */
export async function seedNetworkSchedule(
  world: ScheduleReadersWorld,
  network: Network,
  sokoBotId: string,
  workspaceId = world.personalWorkspaceId,
): Promise<{ scheduleId: string; runId: string }> {
  const db = createNetworkScope(network).networkDb;
  const nextRunAt = new Date(Math.ceil(world.now.getTime() / HOUR) * HOUR);
  const scheduleId = (
    await db.sokoBotSchedule.create({
      data: {
        network,
        sokoBotId,
        requestedByUserId: world.memberId,
        workspaceId,
        name: `${network} schedule`,
        timezone: "UTC",
        cronExpression: "0 * * * *",
        prompt: PROMPT,
        nextRunAt,
      },
    })
  ).id;
  const runId = (
    await db.sokoBotScheduleRun.create({
      data: {
        scheduleId,
        scheduledFor: new Date(nextRunAt.getTime() - HOUR),
        status: "FAILED",
        attempt: 1,
        prompt: PROMPT,
        completedAt: new Date(nextRunAt.getTime() - HOUR / 2),
      },
    })
  ).id;
  await db.sokoBotScheduleRunChange.create({
    data: {
      scheduleId,
      originalAt: new Date(nextRunAt.getTime() + HOUR),
      scheduledAt: null,
    },
  });
  return { scheduleId, runId };
}

/** Removes every row the world wrote, in every Network given. */
export async function cleanScheduleReadersWorld(
  world: ScheduleReadersWorld,
  networks: readonly Network[],
): Promise<void> {
  const botIds = Object.values(world.bots);
  for (const network of networks) {
    const db = createNetworkScope(network).networkDb;
    await db.sokoBotSchedule.deleteMany({
      where: { sokoBotId: { in: botIds } },
    });
  }
  const mainnet = createNetworkScope("mainnet").networkDb;
  await prisma.task.deleteMany({
    where: {
      workspaceId: { in: [world.workspaceId, world.personalWorkspaceId] },
    },
  });
  await prisma.sokoBotTurn.deleteMany({ where: { sokoBotId: { in: botIds } } });
  await prisma.sokoBot.deleteMany({ where: { id: { in: botIds } } });
  await mainnet.job.deleteMany({ where: { id: world.jobId } });
  await mainnet.agent.deleteMany({ where: { id: world.agentId } });
  await mainnet.agentPricing.deleteMany({ where: { id: world.agentId } });
  await prisma.chatRoom.deleteMany({
    where: { createdByUserId: { in: [world.memberId, world.otherId] } },
  });
  await mainnet.sokoBotUsage.deleteMany({ where: { userId: world.memberId } });
  await mainnet.creditBucket.deleteMany({ where: { userId: world.memberId } });
  await mainnet.transaction.deleteMany({ where: { userId: world.memberId } });
  await prisma.workspace.deleteMany({
    where: { id: { in: [world.workspaceId, world.personalWorkspaceId] } },
  });
  await prisma.organization.deleteMany({ where: { id: world.organizationId } });
  await prisma.user.deleteMany({
    where: { id: { in: [world.memberId, world.otherId] } },
  });
}
