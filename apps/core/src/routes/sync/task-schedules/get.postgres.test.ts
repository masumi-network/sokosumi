import { randomUUID } from "node:crypto";
import {
  CalendarSourceType,
  TaskScheduleEndsMode,
  TaskScheduleRunState,
  TaskStatus,
} from "@sokosumi/database";
import { waitUntil } from "@vercel/functions";
import { Hono } from "hono";
import type { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { publishCalendarInvalidationToUsers } from "@/lib/ably/publish";
import prisma from "@/lib/db/prisma";

import mount from "./get";

const database = await vi.hoisted(async () => {
  const source =
    process.env.POSTGRES_TEST_TEMPLATE_URL ?? process.env.DATABASE_URL;
  if (
    process.env.RUN_DATABASE_INTEGRATION_TESTS !== "true" ||
    !source?.startsWith("postgres")
  ) {
    return undefined;
  }
  const { copyPostgresTestDatabase } = await import(
    "@/test/postgres-database-copy"
  );
  const copy = await copyPostgresTestDatabase(source, "cron_test");
  vi.stubEnv("DATABASE_URL", copy.url);
  vi.stubEnv("DATABASE_URL_UNPOOLED", copy.url);
  return copy;
});

const pools = vi.hoisted(() => [] as Pool[]);
vi.mock("@vercel/functions", async (load) => ({
  ...(await load<typeof import("@vercel/functions")>()),
  attachDatabasePool: (pool: Pool) => {
    pools.push(pool);
  },
  waitUntil: vi.fn(),
}));
vi.mock("@/lib/ably/publish", async (load) => ({
  ...(await load<typeof import("@/lib/ably/publish")>()),
  publishCalendarInvalidationToUsers: vi.fn(),
  publishTaskEventData: vi.fn(),
}));

afterAll(async () => {
  try {
    await Promise.all(pools.map((pool) => pool.end()));
  } finally {
    await database?.drop();
    vi.unstubAllEnvs();
  }
});

const dueAt = new Date(Date.now() - 60_000);
const futureAt = new Date(Date.now() + 86_400_000);

async function createWorkspace() {
  const user = await prisma.user.create({
    data: {
      name: "Schedule owner",
      email: `${randomUUID()}@example.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      workspace: { create: {} },
    },
    include: { workspace: true },
  });
  if (!user.workspace) throw new Error("Missing test workspace");
  return user.workspace.id;
}

async function queueTask(workspaceId: string, runAt: Date) {
  await prisma.task.create({
    data: {
      name: "Queued Task",
      workspaceId,
      status: TaskStatus.QUEUED,
      runAt,
    },
  });
}

function scheduleTask(workspaceId: string, plannedAt?: Date) {
  const epochId = randomUUID();
  return prisma.taskSchedule.create({
    data: {
      workspaceId,
      name: "Recurring Task",
      expr: "0 9 * * *",
      timezone: "UTC",
      anchorAt: dueAt,
      ruleEffectiveFrom: dueAt,
      epochId,
      endsMode: TaskScheduleEndsMode.AFTER,
      targetRunCount: 1,
      nextRunAt: dueAt,
      ...(plannedAt
        ? {
            runs: {
              create: {
                epochId,
                originalScheduledAt: plannedAt,
                effectiveScheduledAt: plannedAt,
                state: TaskScheduleRunState.PLANNED,
                sourceWorkspaceId: workspaceId,
                sourceType: CalendarSourceType.WORKSPACE,
                timezone: "UTC",
              },
            },
          }
        : {}),
    },
  });
}

async function tick() {
  const app = new Hono().basePath("/sync");
  mount(app);
  const response = await app.request("/sync/task-schedules", {
    headers: { Authorization: "Bearer test-cron-secret" },
  });
  expect(response.status).toBe(200);
  expect(waitUntil).toHaveBeenCalledTimes(1);
  await vi.mocked(waitUntil).mock.calls[0]?.[0];
}

describe.skipIf(!database)("Task Schedules Calendar drain", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await prisma.calendarInvalidationOutbox.deleteMany();
  });

  it("leaves due Calendar invalidations untouched on an idle tick", async () => {
    const workspaceId = await createWorkspace();
    await queueTask(workspaceId, futureAt);
    const before = await prisma.calendarInvalidationOutbox.findMany({
      where: { workspaceId },
    });
    expect(before).toHaveLength(1);

    await tick();

    expect(
      await prisma.calendarInvalidationOutbox.findMany({
        where: { workspaceId },
      }),
    ).toEqual(before);
    expect(publishCalendarInvalidationToUsers).not.toHaveBeenCalled();
  });

  it("publishes its Calendar invalidation when a schedule projects a Run without releasing a Task", async () => {
    const workspaceId = await createWorkspace();
    await queueTask(workspaceId, futureAt);
    const schedule = await scheduleTask(workspaceId);
    const before = await prisma.calendarInvalidationOutbox.findMany({
      where: { workspaceId },
    });
    expect(before).toHaveLength(1);

    await tick();

    expect(
      await prisma.task.count({ where: { scheduleId: schedule.id } }),
    ).toBe(0);
    const runs = await prisma.taskScheduleRun.findMany({
      where: { scheduleId: schedule.id },
    });
    expect(runs).toEqual([
      expect.objectContaining({ state: TaskScheduleRunState.PLANNED }),
    ]);

    const after = await prisma.calendarInvalidationOutbox.findMany({
      where: { workspaceId },
    });
    expect(after.filter((row) => row.publishedAt === null)).toEqual(before);
    const published = after.filter((row) => row.publishedAt !== null);
    expect(published).toHaveLength(1);
    expect(publishCalendarInvalidationToUsers).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        workspaceId,
        invalidation: expect.objectContaining({ id: published[0]?.id }),
      }),
    );
  });

  it.each(["Schedule Run", "Run at"])(
    "publishes the row from a released %s and leaves other due rows untouched",
    async (source) => {
      const workspaceId = await createWorkspace();
      const otherWorkspaceId = await createWorkspace();
      await queueTask(otherWorkspaceId, futureAt);
      if (source === "Run at") {
        await queueTask(workspaceId, dueAt);
      } else {
        await scheduleTask(workspaceId, dueAt);
      }

      const before = await prisma.calendarInvalidationOutbox.findMany({
        orderBy: { id: "asc" },
      });
      expect(before).toHaveLength(2);

      await tick();

      const after = await prisma.calendarInvalidationOutbox.findMany({
        orderBy: { id: "asc" },
      });
      expect(after.filter((row) => row.publishedAt === null)).toEqual(before);
      const published = after.filter((row) => row.publishedAt !== null);
      expect(published).toEqual([
        expect.objectContaining({ workspaceId, attempts: 1 }),
      ]);
      expect(
        publishCalendarInvalidationToUsers,
      ).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          workspaceId,
          invalidation: expect.objectContaining({ id: published[0]?.id }),
        }),
      );
    },
  );
});
