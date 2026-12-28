import { randomUUID } from "node:crypto";
import { TaskStatus, TaskVisibility } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { errorHandler } from "@/helpers/error-handler";
import prisma from "@/lib/db/prisma";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import { storedColumn } from "@/test/stored-column";
import mountMoveOverdue from "./move-overdue/post";
import mountUndo from "./undo/post";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

// Runs just before a Task's locks are taken, after it was selected: the
// window where a teammate can still change it.
const beforeLock = vi.hoisted(() => ({
  current: null as null | (() => Promise<void>),
}));

vi.mock("@/helpers/calendar-locks", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/helpers/calendar-locks")>();
  return {
    ...actual,
    lockCalendarScope: async (
      ...args: Parameters<typeof actual.lockCalendarScope>
    ) => {
      const hook = beforeLock.current;
      beforeLock.current = null;
      await hook?.();
      return actual.lockCalendarScope(...args);
    },
  };
});

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const TODAY = "2026-11-12";
const TO = "2026-11-13";
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

const adaId = randomUUID();
const bobId = randomUUID();
const organizationId = randomUUID();
const workspaceId = randomUUID();
const adaPersonalWorkspaceId = randomUUID();
const bobPersonalWorkspaceId = randomUUID();

const ids = {
  overdue: randomUUID(),
  assignedToAda: randomUUID(),
  bobsOwn: randomUUID(),
  completed: randomUUID(),
  dueToday: randomUUID(),
  elsewhere: randomUUID(),
  laterFinished: randomUUID(),
  laterReassigned: randomUUID(),
  laterToFuture: randomUUID(),
  laterToOtherOverdue: randomUUID(),
  overlapping: randomUUID(),
};

function createApp(userId: string) {
  const app = new OpenAPIHonoWithAuth();
  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", {
      actor: "user",
      userId,
      organizationId,
      role: "user",
      authenticationMethod: "session",
    });
    c.set("workspaceContext", { workspaceId, userId: null, organizationId });
    await next();
  });
  app.onError(errorHandler);
  mountMoveOverdue(app);
  mountUndo(app);
  return app;
}

async function call<T>(path: string, body: unknown): Promise<T> {
  const response = await createApp(adaId).request(`http://localhost${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await response.json()) as { data: T };
  expect(response.status, JSON.stringify(json)).toBe(200);
  return json.data;
}

interface Moved {
  moved: Array<{ id: string; from: string; version: string }>;
  skipped: number;
}

async function dueOf(id: string): Promise<string | undefined> {
  const task = await prisma.task.findUniqueOrThrow({ where: { id } });
  return task.dueOn?.toISOString().slice(0, 10);
}

// Real Prisma against migrations: locks, @updatedAt and the locked recheck.
async function movedLater(taskIds: string[]) {
  const rows = await prisma.taskDueDateChange.findMany({
    where: { taskId: { in: taskIds } },
  });
  rows.sort((a, b) => taskIds.indexOf(a.taskId) - taskIds.indexOf(b.taskId));
  return rows.map((row) => [
    row.taskId,
    row.fromDueOn.toISOString().slice(0, 10),
    row.toDueOn.toISOString().slice(0, 10),
    row.actorUserId,
  ]);
}

describe.skipIf(!enabled)("moving overdue Tasks", () => {
  beforeAll(async () => {
    for (const [id, personalWorkspaceId] of [
      [adaId, adaPersonalWorkspaceId],
      [bobId, bobPersonalWorkspaceId],
    ]) {
      await prisma.user.create({
        data: {
          id,
          name: "Due date fixture",
          email: `${id}@example.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
          workspace: { create: { id: personalWorkspaceId } },
        },
      });
    }
    await prisma.organization.create({
      data: {
        id: organizationId,
        name: "Acme",
        slug: `acme-${organizationId}`,
        createdAt: new Date(),
        members: {
          create: [
            { userId: adaId, role: "owner" },
            { userId: bobId, role: "owner" },
          ],
        },
        workspace: { create: { id: workspaceId } },
      },
    });
    const base = {
      workspaceId,
      ownerId: adaId,
      organizationId,
      status: TaskStatus.DRAFT,
      visibility: TaskVisibility.PUBLIC,
    };
    await prisma.task.createMany({
      data: [
        { ...base, id: ids.overdue, name: "Overdue", dueOn: day("2026-11-02") },
        {
          ...base,
          id: ids.assignedToAda,
          name: "Bob's, assigned to Ada",
          ownerId: bobId,
          assigneeUserId: adaId,
          dueOn: day("2026-11-05"),
        },
        {
          ...base,
          id: ids.bobsOwn,
          name: "Bob's own",
          ownerId: bobId,
          dueOn: day("2026-11-05"),
        },
        {
          ...base,
          id: ids.completed,
          name: "Completed",
          status: TaskStatus.COMPLETED,
          dueOn: day("2026-11-01"),
        },
        { ...base, id: ids.dueToday, name: "Due today", dueOn: day(TODAY) },
        {
          ...base,
          id: ids.elsewhere,
          name: "Personal",
          workspaceId: adaPersonalWorkspaceId,
          dueOn: day("2026-11-01"),
        },
      ],
    });
  });

  afterAll(async () => {
    const workspaceIds = [
      workspaceId,
      adaPersonalWorkspaceId,
      bobPersonalWorkspaceId,
    ];
    await prisma.task.deleteMany({
      where: { workspaceId: { in: workspaceIds } },
    });
    await prisma.workspace.deleteMany({
      where: { id: { in: workspaceIds } },
    });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await prisma.user.deleteMany({ where: { id: { in: [adaId, bobId] } } });
    await prisma.$disconnect();
  });

  it("moves only the caller's open overdue Tasks in the active workspace, then Undo puts back only untouched ones", async () => {
    const result = await call<Moved>("/due-dates/move-overdue", {
      today: TODAY,
      to: TO,
    });

    expect(result.moved.map((task) => [task.id, task.from])).toEqual([
      [ids.overdue, "2026-11-02"],
      [ids.assignedToAda, "2026-11-05"],
    ]);
    expect(result.skipped).toBe(0);
    expect(await dueOf(ids.overdue)).toBe(TO);
    expect(await dueOf(ids.assignedToAda)).toBe(TO);
    expect(await dueOf(ids.bobsOwn)).toBe("2026-11-05");
    expect(await dueOf(ids.completed)).toBe("2026-11-01");
    expect(await dueOf(ids.dueToday)).toBe(TODAY);
    expect(await dueOf(ids.elsewhere)).toBe("2026-11-01");
    // Each forward move is a "due date moved later" moment for followers.
    expect(await movedLater([ids.overdue, ids.assignedToAda])).toEqual([
      [ids.overdue, "2026-11-02", TO, adaId],
      [ids.assignedToAda, "2026-11-05", TO, adaId],
    ]);

    // A teammate changes the date and then deliberately back to the same
    // day. The date matches, but the Task is no longer as the move left it.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await prisma.task.update({
      where: { id: ids.overdue },
      data: { dueOn: day("2026-11-14") },
    });
    await prisma.task.update({
      where: { id: ids.overdue },
      data: { dueOn: day(TO) },
    });

    const undone = await call<{ restored: string[]; skipped: number }>(
      "/due-dates/undo",
      { to: TO, tasks: result.moved },
    );

    expect(undone).toEqual({ restored: [ids.assignedToAda], skipped: 1 });
    expect(await dueOf(ids.overdue)).toBe(TO);
    expect(await dueOf(ids.assignedToAda)).toBe("2026-11-05");
    // Undo moves earlier, which is no moment.
    expect(await movedLater([ids.assignedToAda])).toHaveLength(1);

    // A second Undo of the same move changes nothing.
    expect(
      await call<{ restored: string[] }>("/due-dates/undo", {
        to: TO,
        tasks: result.moved,
      }),
    ).toEqual({ restored: [], skipped: 2 });
  });

  it("moves a date-only day unshifted when the process is far from UTC", async () => {
    const id = randomUUID();
    process.env.TZ = "Pacific/Kiritimati";
    try {
      expect(new Date(0).getTimezoneOffset()).not.toBe(0);
      await prisma.task.create({
        data: {
          id,
          name: "Year end",
          workspaceId,
          ownerId: adaId,
          organizationId,
          dueOn: new Date("2026-10-31T23:59:59.999Z"),
        },
      });
      const result = await call<Moved>("/due-dates/move-overdue", {
        today: TODAY,
        to: TO,
      });
      expect(result.moved).toContainEqual(
        expect.objectContaining({ id, from: "2026-10-31" }),
      );
      expect(await storedColumn(sharedTable("task"), "dueOn", id)).toBe(TO);
      expect(
        await storedColumn(
          sharedTable("task_due_date_change"),
          "fromDueOn",
          id,
          "taskId",
        ),
      ).toBe("2026-10-31");
      expect(
        (await prisma.task.findUniqueOrThrow({ where: { id } })).dueOn,
      ).toStrictEqual(day(TO));
      await call("/due-dates/undo", { to: TO, tasks: result.moved });
    } finally {
      await prisma.task.deleteMany({ where: { id } });
      process.env.TZ = "UTC";
    }
  });

  it("re-checks each selected Task under lock, so one finished or reassigned since keeps its day", async () => {
    await prisma.task.createMany({
      data: [
        {
          id: ids.laterFinished,
          name: "Finished meanwhile",
          workspaceId,
          ownerId: adaId,
          organizationId,
          dueOn: day("2026-11-03"),
        },
        {
          id: ids.laterReassigned,
          name: "Reassigned meanwhile",
          workspaceId,
          ownerId: bobId,
          assigneeUserId: adaId,
          organizationId,
          dueOn: day("2026-11-04"),
        },
      ],
    });
    // Both change after the selection, before the move locks them.
    beforeLock.current = async () => {
      await prisma.task.update({
        where: { id: ids.laterFinished },
        data: { status: TaskStatus.COMPLETED },
      });
      await prisma.task.update({
        where: { id: ids.laterReassigned },
        data: { assigneeUserId: bobId },
      });
    };

    const result = await call<Moved>("/due-dates/move-overdue", {
      today: TODAY,
      to: TO,
    });

    // The Task the first test put back is overdue again and still moves.
    expect(result.moved.map((task) => task.id)).toEqual([ids.assignedToAda]);
    expect(result.skipped).toBe(2);
    expect(await dueOf(ids.laterFinished)).toBe("2026-11-03");
    expect(await dueOf(ids.laterReassigned)).toBe("2026-11-04");
  });

  it("keeps a due day someone set after the selection, later or still overdue", async () => {
    await prisma.task.createMany({
      data: [
        { id: ids.laterToFuture, dueOn: day("2026-11-06") },
        { id: ids.laterToOtherOverdue, dueOn: day("2026-11-07") },
      ].map((task) => ({
        ...task,
        name: "Re-dated meanwhile",
        workspaceId,
        ownerId: adaId,
        organizationId,
      })),
    });
    // A teammate re-dates both after the move picked them.
    beforeLock.current = async () => {
      await prisma.task.update({
        where: { id: ids.laterToFuture },
        data: { dueOn: day("2026-11-20") },
      });
      await prisma.task.update({
        where: { id: ids.laterToOtherOverdue },
        data: { dueOn: day("2026-11-09") },
      });
    };

    const result = await call<Moved>("/due-dates/move-overdue", {
      today: TODAY,
      to: TO,
    });

    const movedIds = result.moved.map((task) => task.id);
    expect(movedIds).not.toContain(ids.laterToFuture);
    expect(movedIds).not.toContain(ids.laterToOtherOverdue);
    expect(result.skipped).toBe(2);
    expect(await dueOf(ids.laterToFuture)).toBe("2026-11-20");
    expect(await dueOf(ids.laterToOtherOverdue)).toBe("2026-11-09");
  });

  it("lets only one of two overlapping moves re-date a Task", async () => {
    await prisma.task.create({
      data: {
        id: ids.overlapping,
        name: "Picked by two moves",
        workspaceId,
        ownerId: adaId,
        organizationId,
        dueOn: day("2026-11-08"),
      },
    });
    // A second move (another tab) picks the same Task and finishes first.
    let first: Moved | undefined;
    beforeLock.current = async () => {
      first = await call<Moved>("/due-dates/move-overdue", {
        today: TODAY,
        to: "2026-11-16",
      });
    };

    const second = await call<Moved>("/due-dates/move-overdue", {
      today: TODAY,
      to: TO,
    });

    expect(first?.moved.map((task) => task.id)).toContain(ids.overlapping);
    expect(second.moved.map((task) => task.id)).not.toContain(ids.overlapping);
    expect(await dueOf(ids.overlapping)).toBe("2026-11-16");
  });
});
