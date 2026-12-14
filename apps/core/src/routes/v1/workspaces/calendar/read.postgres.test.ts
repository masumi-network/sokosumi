import { randomUUID } from "node:crypto";
import type { z } from "@hono/zod-openapi";
import { CMO_SOKO_BOT_VERSION_IDS } from "@sokosumi/soko-bot";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { getEnv } from "@/config/env";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import type { workspaceCalendarQuerySchema } from "@/schemas/workspace-calendar.schema";
import { connectedCalendarEvents } from "@/services/connected-calendar-events";
import {
  fetchCalendarEvents,
  stampCalendarRead,
} from "@/services/soko-bot-integrations.service";
import { recordStatements } from "@/test/record-statements";
import {
  cleanScheduleReadersWorld,
  type ScheduleReadersWorld,
  seedScheduleReadersWorld,
} from "@/test-fixtures/schedule-readers-world";

import { parseWorkspaceCalendarQuery, readWorkspaceCalendar } from "./read";
import { searchOwnMeetings } from "./read-meetings";
import type { WorkspaceCalendarReadOptions } from "./read-shared";

vi.mock("@/services/soko-bot-integrations.service", async (original) => ({
  ...(await original<
    typeof import("@/services/soko-bot-integrations.service")
  >()),
  fetchCalendarEvents: vi.fn(),
}));

// Telling open Calendars about meetings has its own test.
vi.mock("@/helpers/calendar-invalidation", () => ({
  announceMeetingsChanged: vi.fn(async () => {}),
}));

const FROM = new Date("2026-03-23T23:00:00.000Z");
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const SPRING_FORWARD_START = new Date("2026-03-28T23:00:00.000Z");
const SPRING_FORWARD_END = new Date("2026-03-29T22:00:00.000Z");

type Query = z.infer<typeof workspaceCalendarQuerySchema>;

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

describe.runIf(enabled)("Calendar range read", () => {
  let world: ScheduleReadersWorld;

  function read(
    query: Partial<Query> = {},
    options?: WorkspaceCalendarReadOptions,
  ) {
    return readWorkspaceCalendar(
      world.workspaceId,
      world.memberId,
      parseWorkspaceCalendarQuery({
        from: FROM.toISOString(),
        to: new Date(FROM.getTime() + 2 * DAY).toISOString(),
        limit: 20,
        scope: "workspace",
        ...query,
      }),
      options,
    );
  }

  beforeAll(async () => {
    world = await seedScheduleReadersWorld(FROM);
    const db = createNetworkScope("mainnet").networkDb;
    await db.sokoBotSchedule.update({
      where: { id: world.schedules.ownBotOtherAsked },
      data: { nextRunAt: FROM, cronExpression: "* * * * *" },
    });
    await db.sokoBotSchedule.update({
      where: { id: world.schedules.sharedBot },
      data: { enabled: false },
    });
  });

  afterAll(async () => {
    if (world) await cleanScheduleReadersWorld(world, ["mainnet"]);
  });

  it.each([20, 3_000])(
    "counts all Soko Bot runs at limit %i and carries that total",
    async (limit) => {
      const query = { types: ["sokoBot"], limit };
      const first = await read(query);
      expect(first.items).toHaveLength(Math.min(limit, 2_880));
      expect(first.pagination.total).toBe(2_880);
      if (!first.pagination.nextCursor) return;
      const db = createNetworkScope("mainnet").networkDb;
      const scheduleId = world.schedules.ownBotOtherAsked;
      const scheduledFor = new Date(FROM.getTime() + DAY - 1);
      const inserted = await db.sokoBotScheduleRun.create({
        data: { scheduleId, scheduledFor },
      });
      try {
        const second = await read({
          ...query,
          cursor: first.pagination.nextCursor,
        });
        expect(second.pagination.total).toBe(2_880);
        expect((await read(query)).pagination.total).toBe(2_881);
      } finally {
        await db.sokoBotScheduleRun.delete({ where: { id: inserted.id } });
      }
    },
  );

  it("pages whole Task Schedule days and leaves Run at plans separate across daylight saving", async () => {
    const epochId = randomUUID();
    const schedule = await prisma.taskSchedule.create({
      data: {
        workspaceId: world.workspaceId,
        ownerId: world.memberId,
        name: "Every minute",
        timezone: "UTC",
        expr: "* * * * *",
        anchorAt: FROM,
        ruleEffectiveFrom: FROM,
        epochId,
      },
    });
    const to = new Date(SPRING_FORWARD_END.getTime() + DAY);
    for (let from = FROM.getTime(); from < to.getTime(); from += DAY) {
      const times = Array.from(
        { length: Math.min(1_440, (to.getTime() - from) / MINUTE) },
        (_, index) => new Date(from + index * MINUTE),
      );
      await prisma.taskScheduleRun.createMany({
        data: times.map((at) => ({
          scheduleId: schedule.id,
          epochId,
          originalScheduledAt: at,
          effectiveScheduledAt: at,
          state: "PLANNED",
          sourceWorkspaceId: world.workspaceId,
          sourceType: "WORKSPACE",
          timezone: "UTC",
        })),
      });
    }
    const lateRunAt = new Date(to.getTime() + 40 * DAY);
    await prisma.taskScheduleRun.create({
      data: {
        scheduleId: schedule.id,
        epochId,
        originalScheduledAt: lateRunAt,
        effectiveScheduledAt: lateRunAt,
        state: "PLANNED",
        sourceWorkspaceId: world.workspaceId,
        sourceType: "WORKSPACE",
        timezone: "UTC",
      },
    });
    const task = await prisma.task.create({
      data: {
        workspaceId: world.workspaceId,
        ownerId: world.memberId,
        name: "A plan",
        status: "QUEUED",
        runAt: SPRING_FORWARD_START,
      },
    });
    try {
      const query = {
        to: new Date(lateRunAt.getTime() + DAY).toISOString(),
        types: ["tasks"],
        collapse: "day" as const,
        timeZone: "Europe/Berlin",
      };
      const all = await read(query);
      expect(
        all.items.flatMap((item) => (item.kind === "RUN" ? [item.count] : [])),
      ).toEqual([1_440, 1_440, 1_440, 1_440, 1_440, 1_380, 1_440, 1]);
      expect(all.items.find((item) => item.id === task.id)).toMatchObject({
        kind: "RUN_AT",
      });
      const items = [];
      let cursor: string | null = null;
      do {
        const sql = items.length === 2 ? recordStatements() : undefined;
        try {
          const page = await read({
            ...query,
            limit: 2,
            cursor: cursor ?? undefined,
          });
          expect(page.items).toHaveLength(
            Math.min(2, all.items.length - items.length),
          );
          expect(page.pagination.total).toBe(9);
          items.push(...page.items);
          cursor = page.pagination.nextCursor;
        } finally {
          sql?.restore();
        }
        if (sql) {
          // Page two fills before the gap, so its fold need not reach the late Run.
          const foldedWindows = sql.texts.flatMap((text, index) =>
            text.includes("jsonb_to_recordset") ? [sql.statements[index]] : [],
          );
          expect(foldedWindows).toHaveLength(1);
          expect(JSON.stringify(foldedWindows)).not.toContain(
            lateRunAt.toISOString(),
          );
        }
      } while (cursor && items.length <= all.items.length);
      expect(items).toEqual(all.items);
      expect(cursor).toBeNull();
    } finally {
      await prisma.task.delete({ where: { id: task.id } });
      await prisma.taskSchedule.delete({ where: { id: schedule.id } });
    }
  });

  it("folds Soko Bot runs in the caller's zone with exact days at either page size", async () => {
    const to = new Date(SPRING_FORWARD_END.getTime() + DAY).toISOString();
    const query = {
      to,
      types: ["sokoBot"],
      collapse: "day" as const,
      timeZone: "Europe/Berlin",
    };
    for (const limit of [20, 3_000]) {
      const full = await read({ ...query, limit });
      expect(full.pagination.total).toBe(7);
      expect(
        full.items.map((item) => item.kind === "sokoBotRun" && item.count),
      ).toEqual([1_440, 1_440, 1_440, 1_440, 1_440, 1_380, 1_440]);
    }
    const first = await read({ ...query, limit: 1 });
    const second = await read({
      ...query,
      limit: 1,
      cursor: first.pagination.nextCursor ?? undefined,
    });
    expect(second.items[0]).toMatchObject({
      scheduledAt: "2026-03-24T23:00:00.000Z",
      count: 1_440,
    });
    expect(second.pagination.total).toBe(7);
  });

  it.each([
    ["CST", "2026-03-24T05:00:00.000Z"],
    ["+0530", "2026-03-24T18:30:00.000Z"],
  ])(
    "folds with the already accepted timezone %s",
    async (timeZone, midnight) => {
      const at = Date.parse(midnight);
      const query = {
        from: new Date(at - MINUTE).toISOString(),
        to: new Date(at + MINUTE).toISOString(),
        types: ["sokoBot"],
        collapse: "day" as const,
        timeZone,
      };
      const result = await read(query);
      expect(result.items).toMatchObject([{ count: 1 }, { count: 1 }]);
      expect(result.pagination.total).toBe(2);
    },
  );

  it("uses the requested page size in folded entries for a busy month", async () => {
    const query = {
      types: ["sokoBot"],
      collapse: "day" as const,
      limit: 20,
      to: new Date(FROM.getTime() + 22 * DAY).toISOString(),
    };
    const first = await read(query);
    expect(first.items).toHaveLength(20);
    expect(first.pagination.total).toBe(23);
    const second = await read({
      ...query,
      cursor: first.pagination.nextCursor ?? undefined,
    });
    expect(second.items).toHaveLength(3);
    expect(second.pagination).toMatchObject({ total: 23, nextCursor: null });
    expect(
      [...first.items, ...second.items].reduce(
        (count, item) =>
          count + (item.kind === "sokoBotRun" ? (item.count ?? 0) : 0),
        0,
      ),
    ).toBe(22 * 1_440);
  });

  it("keeps same-time rows in order and skips a finished Layer on the next page", async () => {
    const task = await prisma.task.create({
      data: {
        workspaceId: world.workspaceId,
        ownerId: world.memberId,
        name: "Run at a meeting",
        status: "QUEUED",
        runAt: FROM,
      },
    });
    const epochId = randomUUID();
    const schedule = await prisma.taskSchedule.create({
      data: {
        workspaceId: world.workspaceId,
        epochId,
        name: "Run at the same time",
        timezone: "UTC",
        expr: "0 * * * *",
        anchorAt: FROM,
        ruleEffectiveFrom: FROM,
        runs: {
          create: {
            id: "ffffffff-ffff-7fff-bfff-ffffffffffff",
            epochId,
            originalScheduledAt: FROM,
            effectiveScheduledAt: FROM,
            state: "PLANNED",
            sourceWorkspaceId: world.workspaceId,
            sourceType: "WORKSPACE",
            timezone: "UTC",
          },
        },
      },
    });
    const meeting = await prisma.calendarEvent.create({
      data: {
        workspaceId: world.workspaceId,
        userId: world.memberId,
        title: "At the same time",
        startsAt: FROM,
        endsAt: new Date(FROM.getTime() + MINUTE),
      },
    });
    const project = await prisma.project.create({
      data: { workspaceId: world.workspaceId, name: "Tie order" },
    });
    const post = await prisma.socialPost.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: project.id,
        creatorUserId: world.memberId,
        provider: "x",
        text: "At the same time",
        scheduledAt: FROM,
        status: "SCHEDULED",
      },
    });
    try {
      const query = {
        types: ["sokoBot", "social", "meetings", "tasks"],
        to: new Date(FROM.getTime() + 3 * MINUTE).toISOString(),
      };
      const all = await read(query);
      expect(all.items.map((item) => item.kind)).toEqual([
        "RUN_AT",
        "RUN",
        "meeting",
        "socialPost",
        "sokoBotRun",
        "sokoBotRun",
        "sokoBotRun",
      ]);
      const first = await read({ ...query, limit: 3 });
      expect(first.items.map((item) => item.kind)).toEqual([
        "RUN_AT",
        "RUN",
        "meeting",
      ]);
      const sql = recordStatements();
      try {
        const second = await read({
          ...query,
          limit: 2,
          cursor: first.pagination.nextCursor ?? undefined,
        });
        expect(
          sql.texts.filter((statement) =>
            /"(?:calendar_event|task_schedule_run|task)"/.test(statement),
          ),
        ).toEqual([]);
        const third = await read({
          ...query,
          limit: 2,
          cursor: second.pagination.nextCursor ?? undefined,
        });
        expect([...first.items, ...second.items, ...third.items]).toEqual(
          all.items,
        );
        expect(third.pagination.nextCursor).toBeNull();
        expect(third.pagination.total).toBe(7);
      } finally {
        sql.restore();
      }
    } finally {
      await prisma.socialPost.delete({ where: { id: post.id } });
      await prisma.project.delete({ where: { id: project.id } });
      await prisma.calendarEvent.delete({ where: { id: meeting.id } });
      await prisma.task.delete({ where: { id: task.id } });
      await prisma.taskSchedule.delete({ where: { id: schedule.id } });
    }
  });

  it.each([undefined, "day"] as const)(
    "asks the caller to restart with an old-format cursor and collapse=%s",
    async (collapse) => {
      const scheduledAt = FROM.toISOString();
      const cursor = Buffer.from(
        JSON.stringify({
          id: `sokobot:${world.schedules.ownBotOtherAsked}:${scheduledAt}`,
          scheduledAt,
        }),
      ).toString("base64url");

      await expect(
        read({
          to: new Date(FROM.getTime() + 3 * MINUTE).toISOString(),
          types: ["sokoBot"],
          limit: 1,
          timeZone: "Europe/Berlin",
          collapse,
          cursor,
        }),
      ).rejects.toMatchObject({
        status: 400,
        message:
          "cursor is from an older Calendar read. Start over without the cursor.",
      });
    },
  );

  it("rejects cursors reused with a different range, set of Layers, fold, or timezone", async () => {
    const query = { types: ["sokoBot"], limit: 1 };
    const first = await read(query);
    expect(first.pagination.nextCursor).not.toBeNull();
    const cursor = first.pagination.nextCursor ?? undefined;
    for (const change of [
      { from: new Date(FROM.getTime() + MINUTE).toISOString() },
      { to: new Date(FROM.getTime() + DAY).toISOString() },
      { types: ["tasks"] },
      { collapse: "day" as const },
      { timeZone: "Europe/Berlin" },
    ]) {
      await expect(read({ ...query, ...change, cursor })).rejects.toMatchObject(
        {
          status: 400,
          message:
            "cursor belongs to a different query. Start over without the cursor.",
        },
      );
    }
    await expect(read({ ...query, cursor: "!garbled" })).rejects.toMatchObject({
      status: 400,
      message: "cursor is invalid",
    });
  });

  it("rejects cursors reused with a different workspace, source, Project, or filter", async () => {
    const query = { types: ["sokoBot"], limit: 1 };
    const { pagination } = await read(query);
    expect(pagination.nextCursor).not.toBeNull();
    const cursor = pagination.nextCursor ?? undefined;
    const rejects = {
      status: 400,
      message:
        "cursor belongs to a different query. Start over without the cursor.",
    };
    const filters = [
      { scope: "owned" },
      { status: "READY" },
      { assigneeId: randomUUID() },
      { assigneeUserId: world.memberId },
      { viewAs: world.otherId },
      { agendaOnly: "true" },
    ] satisfies Partial<Query>[];
    for (const filter of filters) {
      await expect(read({ ...query, ...filter, cursor })).rejects.toMatchObject(
        rejects,
      );
    }
    for (const options of [
      { projectId: randomUUID() },
      { sourceId: `workspace:${world.workspaceId}` },
    ]) {
      await expect(read({ ...query, cursor }, options)).rejects.toMatchObject(
        rejects,
      );
    }
    const parsed = parseWorkspaceCalendarQuery({
      ...query,
      cursor,
      scope: "workspace",
      from: FROM.toISOString(),
      to: new Date(FROM.getTime() + 2 * DAY).toISOString(),
    });
    await expect(
      readWorkspaceCalendar(world.personalWorkspaceId, world.memberId, parsed),
    ).rejects.toMatchObject(rejects);
    await expect(
      readWorkspaceCalendar(world.workspaceId, world.otherId, parsed),
    ).rejects.toMatchObject(rejects);
  });

  it("budgets UTF-8 bytes and resumes long Meeting pages", async () => {
    const events = await prisma.calendarEvent.createManyAndReturn({
      data: Array.from({ length: 205 }, (_, i) => ({
        workspaceId: world.workspaceId,
        userId: world.memberId,
        title: "会".repeat(300),
        description: "議".repeat(5_000),
        startsAt: new Date(FROM.getTime() + i * MINUTE),
        endsAt: new Date(FROM.getTime() + (i + 1) * MINUTE),
      })),
      select: { id: true },
    });
    try {
      const query = { types: ["meetings"], limit: 3_000 };
      const first = await read(query);
      expect(first.pagination.nextCursor).not.toBeNull();
      expect(first.items.length).toBeGreaterThan(0);
      expect(
        Buffer.byteLength(
          JSON.stringify({
            data: first.items,
            meta: { pagination: first.pagination },
          }),
        ),
      ).toBeLessThanOrEqual(3_000_000);
      const second = await read({
        ...query,
        cursor: first.pagination.nextCursor ?? undefined,
      });
      expect(second.pagination.nextCursor).toBeNull();
      expect(second.pagination.total).toBe(205);
      expect(
        new Set([...first.items, ...second.items].map((item) => item.id)).size,
      ).toBe(205);
    } finally {
      await prisma.calendarEvent.deleteMany({
        where: { id: { in: events.map(({ id }) => id) } },
      });
    }
  });

  it("folds and totals Soko Bot history with prospective Runs, even beyond one page", async () => {
    const db = createNetworkScope("mainnet").networkDb;
    const scheduleId = world.schedules.ownBotOtherAsked;
    const historyFrom = new Date(FROM.getTime() - 3_120 * MINUTE);
    await db.sokoBotScheduleRun.createMany({
      data: Array.from({ length: 3_120 }, (_, index) => ({
        scheduleId,
        scheduledFor: new Date(historyFrom.getTime() + index * MINUTE),
        status: index === 0 ? "FAILED" : "COMPLETED",
      })),
    });
    try {
      const query = {
        types: ["sokoBot"],
        from: historyFrom.toISOString(),
        to: new Date(FROM.getTime() + 2 * MINUTE).toISOString(),
      };
      for (const limit of [20, 3_000]) {
        const first = await read({ ...query, limit });
        expect(first.items).toHaveLength(limit);
        expect(first.items[0]).toMatchObject({ runState: "failed" });
        expect(first.pagination.total).toBe(3_122);
      }
      const folded = await read({
        ...query,
        collapse: "day",
        timeZone: "Europe/Berlin",
      });
      expect(
        folded.items.map((item) => item.kind === "sokoBotRun" && item.count),
      ).toEqual([240, 1_440, 1_440, 2]);
      expect(folded.pagination.total).toBe(4);
      const sameDay = await read({
        ...query,
        from: new Date(FROM.getTime() - 2 * MINUTE).toISOString(),
        collapse: "day",
      });
      expect(sameDay.items).toMatchObject([{ count: 4, runState: "done" }]);
    } finally {
      await db.sokoBotScheduleRun.deleteMany({ where: { scheduleId } });
    }
  });

  it("retains Soko Bot visibility, moved and skipped runs, and the platform pause", async () => {
    vi.setSystemTime(new Date(FROM.getTime() - MINUTE));
    const env = getEnv();
    const db = createNetworkScope("mainnet").networkDb;
    const scheduleId = world.schedules.ownBotOtherAsked;
    const project = await prisma.project.create({
      data: { workspaceId: world.workspaceId, name: "Project bot" },
    });
    const projectBot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: project.id,
        status: "RUNNING",
        versionId: CMO_SOKO_BOT_VERSION_IDS[0]!,
      },
    });
    const projectSchedule = await db.sokoBotSchedule.create({
      data: {
        workspaceId: world.workspaceId,
        sokoBotId: projectBot.id,
        network: "mainnet",
        nextRunAt: FROM,
        name: "Cuso run",
        timezone: "UTC",
        cronExpression: "0 * * * *",
        runOnce: true,
        prompt: "Check the calendar",
      },
    });
    try {
      await db.sokoBotSchedule.update({
        where: { id: world.schedules.sharedBot },
        data: { enabled: true },
      });
      await db.sokoBotScheduleRunChange.createMany({
        data: [
          {
            scheduleId,
            originalAt: new Date(FROM.getTime() + MINUTE),
            scheduledAt: new Date(FROM.getTime() + MINUTE + 30_000),
          },
          {
            scheduleId,
            originalAt: new Date(FROM.getTime() + 2 * MINUTE),
            scheduledAt: null,
          },
        ],
      });
      await db.sokoBotScheduleRun.create({
        data: {
          scheduleId,
          scheduledFor: new Date(FROM.getTime() - 2 * MINUTE),
          status: "FAILED",
        },
      });
      const query = {
        types: ["sokoBot"],
        from: new Date(FROM.getTime() - 2 * MINUTE).toISOString(),
        to: new Date(FROM.getTime() + 3 * MINUTE).toISOString(),
      };
      const result = await read(query);
      const own = result.items.filter(
        (item) => item.kind === "sokoBotRun" && item.scheduleId === scheduleId,
      );
      expect(own).toMatchObject([
        {
          scheduledAt: new Date(FROM.getTime() - 2 * MINUTE).toISOString(),
          runState: "failed",
          canChange: false,
        },
        { scheduledAt: FROM.toISOString(), canChange: true },
        {
          scheduledAt: new Date(FROM.getTime() + MINUTE + 30_000).toISOString(),
          originalAt: new Date(FROM.getTime() + MINUTE).toISOString(),
          canChange: true,
        },
      ]);
      expect(
        result.items
          .flatMap((item) =>
            item.kind === "sokoBotRun" ? [item.scheduleId] : [],
          )
          .toSorted(),
      ).toEqual(
        [
          scheduleId,
          scheduleId,
          scheduleId,
          projectSchedule.id,
          world.schedules.sharedBot,
        ].toSorted(),
      );
      const scoped = await read(query, { projectId: project.id });
      expect(scoped.items).toMatchObject([
        { scheduleId: projectSchedule.id, canChange: false, shared: true },
      ]);
      expect(
        (await read(query, { sourceId: `workspace:${world.workspaceId}` }))
          .items,
      ).toHaveLength(4);
      const paused = env.SOKO_BOT_PROACTIVE_PAUSED;
      env.SOKO_BOT_PROACTIVE_PAUSED = true;
      try {
        expect((await read(query)).items).toMatchObject([
          { scheduleId, runState: "failed" },
        ]);
      } finally {
        env.SOKO_BOT_PROACTIVE_PAUSED = paused;
      }
    } finally {
      vi.useRealTimers();
      await db.sokoBotScheduleRunChange.deleteMany({ where: { scheduleId } });
      await db.sokoBotScheduleRun.deleteMany({ where: { scheduleId } });
      await db.sokoBotSchedule.update({
        where: { id: world.schedules.sharedBot },
        data: { enabled: false },
      });
      await db.sokoBotSchedule.delete({ where: { id: projectSchedule.id } });
      await prisma.sokoBot.delete({ where: { id: projectBot.id } });
      await prisma.project.delete({ where: { id: project.id } });
    }
  });

  it("keeps the provider cache across searches when the read stamps the connection", async () => {
    const connection = await prisma.sokoBotIntegration.create({
      data: {
        sokoBotId: world.bots.member,
        provider: "googlecalendar",
        status: "ACTIVE",
        composioAccountId: randomUUID(),
      },
    });
    const fetch = vi.mocked(fetchCalendarEvents);
    try {
      fetch.mockImplementation(async (integration) => {
        await stampCalendarRead(integration.id);
        return [];
      });
      await searchOwnMeetings(world.workspaceId, world.memberId, "a", 5, FROM);
      await searchOwnMeetings(world.workspaceId, world.memberId, "ab", 5, FROM);
      expect(fetch).toHaveBeenCalledTimes(1);
      // A write still bumps updatedAt, so every instance reads fresh.
      await prisma.sokoBotIntegration.update({
        where: { id: connection.id },
        data: { updatedAt: new Date() },
      });
      await searchOwnMeetings(world.workspaceId, world.memberId, "ab", 5, FROM);
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      connectedCalendarEvents.forget(connection.id);
      fetch.mockReset();
      await prisma.sokoBotIntegration.delete({ where: { id: connection.id } });
    }
  });

  it("resumes through a 1,024-character provider id and refuses to encode oversized cursors", async () => {
    const connection = await prisma.sokoBotIntegration.create({
      data: {
        sokoBotId: world.bots.member,
        provider: "googlecalendar",
        status: "ACTIVE",
        composioAccountId: randomUUID(),
        calendarVisibility: "SHARED",
      },
    });
    const event = (id: string, minutes: number) => ({
      id,
      provider: "googlecalendar",
      title: "A meeting",
      startsAt: new Date(FROM.getTime() + minutes * MINUTE).toISOString(),
      endsAt: new Date(FROM.getTime() + (minutes + 1) * MINUTE).toISOString(),
      allDay: false,
      location: null,
      attendees: [],
      organizer: null,
      description: null,
      link: null,
    });
    const fetch = vi.mocked(fetchCalendarEvents);
    try {
      const longId = "a".repeat(1_024);
      fetch.mockResolvedValue([event(longId, 0), event("second", 1)]);
      const query = { types: ["meetings"], limit: 1 };
      // The first read only starts the provider read; it never waits on it.
      const loading = await read(query);
      expect(loading.pagination.connectedCalendars?.loading).toMatchObject([
        { connectionId: connection.id },
      ]);
      const first = await vi.waitFor(async () => {
        const page = await read(query);
        expect(page.pagination.connectedCalendars?.loading).toEqual([]);
        return page;
      });
      expect(first.items).toMatchObject([{ eventId: longId }]);
      expect(first.pagination.nextCursor?.length).toBeLessThan(4_096);
      const second = await read({
        ...query,
        cursor: first.pagination.nextCursor ?? undefined,
      });
      expect(second.items).toMatchObject([{ eventId: "second" }]);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(second.pagination.nextCursor).toBeNull();
      connectedCalendarEvents.forget(connection.id);
      fetch.mockResolvedValue([
        event("a".repeat(4_096), 0),
        event("second", 1),
      ]);
      await read(query);
      await vi.waitFor(() =>
        expect(read(query)).rejects.toThrow(
          "Calendar cursor exceeds 4,096 characters",
        ),
      );
    } finally {
      connectedCalendarEvents.forget(connection.id);
      fetch.mockReset();
      await prisma.sokoBotIntegration.delete({ where: { id: connection.id } });
    }
  });

  it("never reads a teammate's private calendar for them", async () => {
    const connection = await prisma.sokoBotIntegration.create({
      data: {
        sokoBotId: world.bots.other,
        provider: "googlecalendar",
        status: "ACTIVE",
        composioAccountId: randomUUID(),
        calendarVisibility: "PRIVATE",
      },
    });
    const fetch = vi.mocked(fetchCalendarEvents);
    try {
      fetch.mockResolvedValue([]);
      const range = { from: FROM, to: new Date(FROM.getTime() + DAY) };
      const asMember = await connectedCalendarEvents.read(
        { workspaceId: world.workspaceId, viewerId: world.memberId },
        range,
        { wait: true },
      );
      expect(asMember.map(({ id }) => id)).not.toContain(connection.id);
      const asOwner = await connectedCalendarEvents.read(
        { workspaceId: world.workspaceId, viewerId: world.otherId },
        range,
        { wait: true },
      );
      expect(asOwner.map(({ id }) => id)).toContain(connection.id);
      const ownOnly = await connectedCalendarEvents.read(
        {
          workspaceId: world.workspaceId,
          viewerId: world.memberId,
          ownOnly: true,
        },
        range,
        { wait: true },
      );
      expect(ownOnly.map(({ id }) => id)).not.toContain(connection.id);
    } finally {
      connectedCalendarEvents.forget(connection.id);
      fetch.mockReset();
      await prisma.sokoBotIntegration.delete({ where: { id: connection.id } });
    }
  });

  it("stamps lastIngestAt on calendar reads without advancing updatedAt or busting the meetings cache", async () => {
    const composioTools = await import(
      "@/services/composio-integration-tools.service"
    );
    const { fetchCalendarEvents: realFetchCalendarEvents, resolveProvider } =
      await vi.importActual<
        typeof import("@/services/soko-bot-integrations.service")
      >("@/services/soko-bot-integrations.service");
    const connection = await prisma.sokoBotIntegration.create({
      data: {
        sokoBotId: world.bots.member,
        provider: "googlecalendar",
        status: "ACTIVE",
        composioAccountId: randomUUID(),
        calendarVisibility: "SHARED",
      },
    });
    const executeSpy = vi
      .spyOn(composioTools, "executeIntegrationTool")
      .mockResolvedValue({ items: [] });
    try {
      await realFetchCalendarEvents(
        {
          id: connection.id,
          sokoBotId: connection.sokoBotId,
          provider: resolveProvider(connection.provider),
          composioAccountId: connection.composioAccountId,
          connectorUserId: connection.connectorUserId,
          cursor: null,
        },
        { from: FROM, to: new Date(FROM.getTime() + DAY), limit: 10 },
      );
      const after = await prisma.sokoBotIntegration.findUniqueOrThrow({
        where: { id: connection.id },
        select: { updatedAt: true, lastIngestAt: true },
      });
      expect(after.lastIngestAt).not.toBeNull();
      expect(after.updatedAt.getTime()).toBe(connection.updatedAt.getTime());
    } finally {
      executeSpy.mockRestore();
      await prisma.sokoBotIntegration.delete({ where: { id: connection.id } });
    }
  });

  it("keeps folded and unfolded Task Schedule Runs aligned when a released Task moves workspaces", async () => {
    const movedTask = await prisma.task.create({
      data: {
        workspaceId: world.personalWorkspaceId,
        ownerId: world.memberId,
        name: "Moved released task",
        status: "COMPLETED",
      },
    });
    const epochId = randomUUID();
    const schedule = await prisma.taskSchedule.create({
      data: {
        workspaceId: world.workspaceId,
        ownerId: world.memberId,
        epochId,
        name: "Schedule with moved released task",
        timezone: "UTC",
        expr: "0 9 * * *",
        anchorAt: FROM,
        ruleEffectiveFrom: FROM,
      },
    });
    const run = await prisma.taskScheduleRun.create({
      data: {
        scheduleId: schedule.id,
        epochId,
        timezone: "UTC",
        originalScheduledAt: FROM,
        effectiveScheduledAt: FROM,
        state: "RELEASED",
        sourceWorkspaceId: world.workspaceId,
        sourceType: "WORKSPACE",
        releasedTaskId: movedTask.id,
      },
    });
    const runId = run.id;
    try {
      const unfolded = await read({ types: ["tasks"] });
      const folded = await read({ types: ["tasks"], collapse: "day" });
      expect(unfolded.items.map((item) => item.id)).toContain(runId);
      expect(folded.items.map((item) => item.id)).toEqual(
        unfolded.items.map((item) => item.id),
      );
      expect(folded.pagination.total).toBe(unfolded.pagination.total);
    } finally {
      await prisma.taskSchedule.delete({ where: { id: schedule.id } });
      await prisma.task.delete({ where: { id: movedTask.id } });
    }
  });

  it("reads Social, Contacts, Leave, Marketing and folded Tasks without per-relation fan-out", async () => {
    const sql = recordStatements();
    try {
      await read({
        types: ["social", "contacts", "leave", "marketing", "tasks"],
        collapse: "day",
      });
      // 1 query each for social, contacts, leave, marketing, plus 2 for tasks (folded runs + runAt tasks).
      expect(sql.texts.length).toBeLessThanOrEqual(7);
    } finally {
      sql.restore();
    }
  });
});
