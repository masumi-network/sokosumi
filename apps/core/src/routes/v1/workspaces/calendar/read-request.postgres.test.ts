import { randomUUID } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import prisma from "@/lib/db/prisma";
import { createNestedOpenAPIHono } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";
import mountProject from "@/routes/v1/projects/[id]/calendar/get";
import { recordStatements } from "@/test/record-statements";
import {
  cleanScheduleReadersWorld,
  type ScheduleReadersWorld,
  seedScheduleReadersWorld,
} from "@/test-fixtures/schedule-readers-world";

import mountWorkspace from "./get";

const FROM = new Date("2026-03-24T00:00:00.000Z");
const TO = new Date("2026-03-25T00:00:00.000Z");
const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  Boolean(process.env.DATABASE_URL?.startsWith("postgres"));

describe.runIf(enabled)("Calendar request checks on both routes", () => {
  let world: ScheduleReadersWorld;
  let projectId: string;
  let foreignProjectId: string;
  let projectTaskId: string;
  let meetingId: string;
  let leaveId: string;
  let accountlessLeaveId: string;

  beforeAll(async () => {
    world = await seedScheduleReadersWorld(FROM);
    const { workspaceId, memberId, otherId } = world;
    projectId = (
      await prisma.project.create({
        data: {
          workspaceId,
          name: "Closed Project",
          closedAt: FROM,
        },
      })
    ).id;
    foreignProjectId = (
      await prisma.project.create({
        data: {
          workspaceId: world.personalWorkspaceId,
          name: "Foreign Project",
        },
      })
    ).id;
    projectTaskId = (
      await prisma.task.create({
        data: {
          workspaceId,
          projectId,
          name: "Queued in closed Project",
          status: "QUEUED",
          runAt: FROM,
          ownerId: memberId,
          assigneeUserId: memberId,
        },
      })
    ).id;
    await prisma.task.createMany({
      data: [
        {
          workspaceId,
          projectId,
          name: "Archived",
          status: "QUEUED",
          runAt: FROM,
          archivedAt: FROM,
        },
        {
          workspaceId,
          name: "Workspace source",
          status: "QUEUED",
          runAt: FROM,
        },
      ],
    });
    meetingId = (
      await prisma.calendarEvent.create({
        data: {
          workspaceId,
          userId: otherId,
          title: "Team meeting",
          visibility: "SHARED",
          description: "Owner-only note",
          startsAt: FROM,
          endsAt: TO,
        },
      })
    ).id;
    const person = await prisma.companyPerson.create({
      data: { workspaceId, userId: otherId, name: "Company alias" },
    });
    const accountless = await prisma.companyPerson.create({
      data: { workspaceId, name: "External Team member" },
    });
    leaveId = (
      await prisma.companyLeave.create({
        data: {
          workspaceId,
          personId: person.id,
          startsOn: FROM,
          endsOn: FROM,
          kind: "SICK",
        },
      })
    ).id;
    accountlessLeaveId = (
      await prisma.companyLeave.create({
        data: {
          workspaceId,
          personId: accountless.id,
          startsOn: FROM,
          endsOn: FROM,
        },
      })
    ).id;
    await prisma.contact.create({
      data: { workspaceId, name: "Follow up", followUpAt: FROM },
    });
  });

  afterAll(async () => {
    if (!world) return;
    await cleanScheduleReadersWorld(world, ["mainnet"]);
  });

  function request(
    path: string,
    query: Record<string, string> = {},
    authContext?: AuthenticationContext,
  ) {
    const { workspaceId, organizationId, memberId } = world;
    const app = createNestedOpenAPIHono().onError(errorHandler);
    app.use("*", async (c, next) => {
      c.set("requestId", "req_calendar_test");
      c.set("isAuthenticated", true);
      c.set(
        "authContext",
        authContext ?? {
          actor: "user",
          userId: memberId,
          organizationId,
          role: "user",
        },
      );
      c.set("workspaceContext", { workspaceId, organizationId, userId: null });
      await next();
    });
    mountWorkspace(app);
    mountProject(app);
    const params = new URLSearchParams({
      from: FROM.toISOString(),
      to: TO.toISOString(),
      ...query,
    });
    return app.request(`${path}?${params}`);
  }

  async function seedRun(
    schedule: Partial<Prisma.TaskScheduleUncheckedCreateInput> = {},
    run: Partial<Prisma.TaskScheduleRunUncheckedCreateInput> = {},
  ) {
    const epochId = randomUUID();
    const row = await prisma.taskSchedule.create({
      data: {
        workspaceId: world.workspaceId,
        epochId,
        name: "A schedule",
        timezone: "UTC",
        expr: "0 * * * *",
        anchorAt: FROM,
        ruleEffectiveFrom: FROM,
        ...schedule,
      },
    });
    return prisma.taskScheduleRun.create({
      data: {
        scheduleId: row.id,
        epochId,
        originalScheduledAt: FROM,
        effectiveScheduledAt: FROM,
        sourceWorkspaceId: world.workspaceId,
        sourceType: "PROJECT",
        sourceProjectId: projectId,
        state: "PLANNED",
        timezone: "UTC",
        ...run,
      },
    });
  }

  it("uses the moved time, reads released Runs through their Task and pages past archived or hidden rows", async () => {
    vi.setSystemTime(new Date(FROM.getTime() - 3_600_000));
    const releasedTask = await prisma.task.create({
      data: {
        workspaceId: world.workspaceId,
        projectId,
        name: "Created report",
        status: "COMPLETED",
        ownerId: world.otherId,
        assigneeUserId: world.memberId,
      },
    });
    const archived = await prisma.task.create({
      data: {
        workspaceId: world.workspaceId,
        projectId,
        name: "Archived release",
        status: "COMPLETED",
        archivedAt: FROM,
      },
    });
    try {
      const orphaned = await seedRun(
        { ownerId: null },
        {
          id: "ffffffff-ffff-7fff-bfff-ffffffffffff",
          originalScheduledAt: new Date(FROM.getTime() - 60_000),
        },
      );
      const released = await seedRun(
        { ownerId: world.otherId, visibility: "PRIVATE", state: "PAUSED" },
        {
          state: "RELEASED",
          releasedTaskId: releasedTask.id,
        },
      );
      await seedRun({ ownerId: world.otherId, visibility: "PRIVATE" });
      await seedRun({ state: "PAUSED" });
      await seedRun({}, { state: "RELEASED", releasedTaskId: archived.id });
      await seedRun({}, { state: "SKIPPED" });
      await seedRun({}, { state: "CANCELED" });
      await seedRun({}, { effectiveScheduledAt: TO });
      await seedRun(
        { ownerId: world.otherId },
        { sourceType: "WORKSPACE", sourceProjectId: null },
      );
      const path = `/${projectId}/calendar`;
      for (const collapse of [undefined, "day"]) {
        const query = { limit: "2", ...(collapse ? { collapse } : {}) };
        const first = await request(path, query);
        expect(first.status).toBe(200);
        const body = await first.json();
        expect(body.data.map((item: { id: string }) => item.id)).toEqual([
          projectTaskId,
          released.id,
        ]);
        expect(body.data[1]).toMatchObject({
          taskId: releasedTask.id,
          taskStatus: "COMPLETED",
          taskName: "Created report",
          canChangeRun: false,
          person: { id: world.memberId },
        });
        expect(body.meta.pagination.total).toBe(3);
        const second = await request(path, {
          ...query,
          cursor: body.meta.pagination.nextCursor,
        });
        expect(await second.json()).toMatchObject({
          data: [
            {
              id: orphaned.id,
              kind: "RUN",
              taskOwnerId: null,
              canChangeRun: true,
              scheduledAt: FROM.toISOString(),
              originalScheduledAt: orphaned.originalScheduledAt.toISOString(),
            },
          ],
          meta: { pagination: { total: 3, nextCursor: null } },
        });
      }
      const status = await request(path, {
        status: "COMPLETED",
        collapse: "day",
      });
      expect(await status.json()).toMatchObject({
        data: [{ id: released.id }],
      });
      const assigned = await request(path, { assigneeUserId: world.memberId });
      expect(await assigned.json()).toMatchObject({
        data: [{ id: projectTaskId }, { id: released.id }],
      });
      const owned = await request(path, { scope: "owned" });
      expect(await owned.json()).toMatchObject({
        data: [{ id: projectTaskId }],
      });
    } finally {
      vi.useRealTimers();
      await prisma.taskSchedule.deleteMany({
        where: { workspaceId: world.workspaceId },
      });
      await prisma.task.deleteMany({
        where: { id: { in: [releasedTask.id, archived.id] } },
      });
    }
  });

  it("keeps Coworker schedules behind the workspace grant and changes inside its vendor family", async () => {
    vi.setSystemTime(new Date(FROM.getTime() - 3_600_000));
    const vendor = await prisma.vendor.create({
      data: {
        name: "Calendar vendor",
        slug: `calendar-${randomUUID()}`,
        trustTier: "FIRST_PARTY",
      },
    });
    const coworker = await prisma.coworker.create({
      data: {
        vendorId: vendor.id,
        name: "Calendar coworker",
        slug: `calendar-${randomUUID()}`,
        capabilities: ["tasks"],
      },
    });
    const sibling = await prisma.coworker.create({
      data: {
        vendorId: vendor.id,
        name: "Calendar sibling",
        slug: `calendar-${randomUUID()}`,
        capabilities: ["tasks"],
      },
    });
    const baseline = await prisma.task.create({
      data: {
        workspaceId: world.workspaceId,
        projectId,
        name: "Assigned",
        ownerId: world.memberId,
        status: "QUEUED",
        runAt: FROM,
        assigneeId: coworker.id,
      },
    });
    const activeBindingTask = await prisma.task.create({
      data: {
        workspaceId: world.workspaceId,
        projectId,
        name: "Active binding task",
        ownerId: world.memberId,
        status: "READY",
        assigneeId: coworker.id,
      },
    });
    const actor = {
      actor: "coworker",
      coworkerId: coworker.id,
      vendorId: vendor.id,
      trustTier: "FIRST_PARTY",
      context: { userId: world.memberId, organizationId: world.organizationId },
    } satisfies AuthenticationContext;
    try {
      const family = await seedRun({
        assigneeId: sibling.id,
        ownerId: world.memberId,
        visibility: "PRIVATE",
      });
      const publicRun = await seedRun({ ownerId: world.otherId });
      const hidden = await seedRun({
        assigneeId: sibling.id,
        ownerId: world.otherId,
        visibility: "PRIVATE",
      });
      const path = `/${projectId}/calendar`;
      expect(await (await request(path, {}, actor)).json()).toMatchObject({
        data: [{ id: baseline.id }],
      });
      await prisma.vendorGrant.create({
        data: {
          vendorId: vendor.id,
          workspaceId: world.workspaceId,
          permission: "workspace",
          status: "GRANTED",
        },
      });
      for (const query of [{}, { collapse: "day" }] as Record<
        string,
        string
      >[]) {
        const response = await request(path, query, actor);
        expect(response.status).toBe(200);
        const { data } = await response.json();
        expect(data).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: family.id, canChangeRun: true }),
            expect.objectContaining({ id: publicRun.id, canChangeRun: false }),
            expect.objectContaining({ id: baseline.id }),
          ]),
        );
        expect(data).not.toEqual(
          expect.arrayContaining([expect.objectContaining({ id: hidden.id })]),
        );
      }
      const filter = await request("/calendar", {
        types: "tasks,leave,meetings,social",
        assigneeId: sibling.id,
        collapse: "day",
      });
      expect(await filter.json()).toMatchObject({ data: [{ id: family.id }] });
      expect(
        (await request(path, { includeSocialPosts: "true" }, actor)).status,
      ).toBe(403);
    } finally {
      vi.useRealTimers();
      await prisma.taskSchedule.deleteMany({
        where: { workspaceId: world.workspaceId },
      });
      await prisma.task.delete({ where: { id: activeBindingTask.id } });
      await prisma.task.delete({ where: { id: baseline.id } });
      await prisma.vendorGrant.deleteMany({ where: { vendorId: vendor.id } });
      await prisma.coworker.deleteMany({ where: { vendorId: vendor.id } });
      await prisma.vendor.delete({ where: { id: vendor.id } });
    }
  });

  it("rejects viewAs from a member through either route", async () => {
    for (const path of ["/calendar", `/${projectId}/calendar`]) {
      const response = await request(path, {
        types: "meetings",
        viewAs: world.otherId,
      });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        message:
          "Only the organization's owner or an admin may view as someone else",
      });
    }
  });

  it.each(["owner", "admin"])(
    "allows an %s to use viewAs through both routes",
    async (role) => {
      const where = {
        userId_organizationId: {
          userId: world.memberId,
          organizationId: world.organizationId,
        },
      };
      const membership = await prisma.member.update({ where, data: { role } });
      const verified: AuthenticationContext | undefined =
        role === "owner"
          ? {
              actor: "user",
              userId: world.memberId,
              organizationId: world.organizationId,
              role: "user",
              activeOrganizationMembership: { id: membership.id, role },
            }
          : undefined;
      const sql = recordStatements();
      try {
        const query = { types: "meetings,leave", viewAs: world.otherId };
        const workspace = await request("/calendar", query, verified);
        expect(workspace.status).toBe(200);
        const { data } = await workspace.json();
        expect(data).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              eventId: meetingId,
              own: true,
              description: "Owner-only note",
            }),
            expect.objectContaining({ leaveId, leaveKind: "SICK" }),
            expect.objectContaining({
              leaveId: accountlessLeaveId,
              userId: null,
              person: null,
              leaveKind: "HOLIDAY",
            }),
          ]),
        );
        const project = await request(
          `/${projectId}/calendar`,
          query,
          verified,
        );
        expect(project.status).toBe(200);
        expect(await project.json()).toMatchObject({ data: [] });
        // Both requests check the seat. A verified role needs no second
        // membership read. The connected calendars' filter on members who
        // left is part of reading them, not a seat check.
        expect(
          sql.texts.filter(
            (text) =>
              /\bFROM "[^"]+"\."member"/.test(text) &&
              !/"soko_bot_integration"/.test(text),
          ),
        ).toHaveLength(verified ? 2 : 4);
      } finally {
        sql.restore();
        await prisma.member.update({ where, data: { role: "member" } });
      }
    },
  );

  it("keeps Meeting notes and teammates' Days away kinds private for an ordinary member", async () => {
    const workspace = await request("/calendar", { types: "meetings,leave" });
    expect(workspace.status).toBe(200);
    expect(await workspace.json()).toMatchObject({
      data: [
        {
          leaveId,
          leaveKind: null,
          personName: "Other member",
          person: { id: world.otherId, name: "Other member" },
        },
        {
          eventId: meetingId,
          own: false,
          title: "Team meeting",
          description: null,
        },
      ],
    });
  });

  it("enforces Project and source boundaries through both routes", async () => {
    for (const [path, query] of [
      [`/${foreignProjectId}/calendar`, {}],
      ["/calendar", { projectId: foreignProjectId }],
      [
        "/calendar",
        {
          sourceId: `workspace:${world.personalWorkspaceId}`,
          types: "meetings",
        },
      ],
    ] as const) {
      expect((await request(path, query)).status).toBe(404);
    }
    for (const query of [
      { projectId },
      { sourceId: `workspace:${world.workspaceId}` },
    ] as Record<string, string>[]) {
      expect((await request(`/${projectId}/calendar`, query)).status).toBe(422);
    }
    expect(
      (
        await request("/calendar", {
          projectId,
          sourceId: `workspace:${world.workspaceId}`,
        })
      ).status,
    ).toBe(422);
    const workspace = await request("/calendar", {
      sourceId: `workspace:${world.workspaceId}`,
    });
    expect(await workspace.json()).toMatchObject({
      data: [{ taskName: "Workspace source" }],
    });
  });

  it("keeps Run at in closed Projects and drops the workspace Layers under a Project", async () => {
    const query = { types: "tasks,contacts,meetings,leave" };
    const project = await request(`/${projectId}/calendar`, query);
    expect(project.status).toBe(200);
    expect(await project.json()).toMatchObject({
      data: [{ id: projectTaskId, kind: "RUN_AT", sourceProjectId: projectId }],
    });
    const workspace = await request("/calendar", { ...query, projectId });
    expect(await workspace.json()).toMatchObject({
      data: [{ id: projectTaskId }],
    });
    const queued = await request(`/${projectId}/calendar`, {
      status: "QUEUED",
    });
    expect(await queued.json()).toMatchObject({
      data: [{ id: projectTaskId }],
    });
  });

  it("drops other Layers for Task-only filters and refuses those Layers to agent keys", async () => {
    const types =
      "tasks,contacts,meetings,leave,sokoBot,social,newsletter,marketing";
    for (const path of ["/calendar", `/${projectId}/calendar`]) {
      const response = await request(path, {
        types,
        assigneeUserId: world.memberId,
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        data: [{ id: projectTaskId }],
      });
      const agent = await request(
        path,
        { types },
        {
          actor: "sokoBot",
          scope: "personal",
          sokoBotId: world.bots.member,
          userId: world.memberId,
          workspaceId: world.workspaceId,
          organizationId: world.organizationId,
        },
      );
      expect(agent.status).toBe(403);
    }
    const filtered = await request("/calendar", { status: "READY" });
    expect(await filtered.json()).toMatchObject({ data: [] });
  });

  it("rejects a malformed cursor, an unknown Layer, and overlong or reversed ranges", async () => {
    for (const [query, message] of [
      [{ cursor: "!garbled" }, "cursor is invalid"],
      [{ types: "calendar" }, "types must be a comma-separated list"],
      [{ from: TO.toISOString() }, "to must be after from"],
      [
        { to: "2027-01-01T00:00:00.000Z" },
        "Calendar range cannot exceed 90 days",
      ],
    ] as const) {
      const response = await request("/calendar", query);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        message: expect.stringContaining(message),
      });
    }
    for (const invalid of [
      { from: "not-a-date" },
      { timeZone: "Mars/Base" },
    ] as Record<string, string>[]) {
      expect((await request("/calendar", invalid)).status).toBe(422);
    }
    const missing = await request(`/${randomUUID()}/calendar`);
    expect(missing.status).toBe(404);
  });
});
