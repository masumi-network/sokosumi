import { randomUUID } from "node:crypto";
import { TaskStatus, TaskVisibility } from "@sokosumi/database";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import prisma from "@/lib/db/prisma";
import { listTasks } from "./task-reads";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const userId = randomUUID();
const otherUserId = randomUUID();
const workspaceId = randomUUID();
const otherWorkspaceId = randomUUID();

describe.skipIf(!enabled)("listTasks totals", () => {
  let parentTaskId: string;

  beforeAll(async () => {
    for (const [id, workspace] of [
      [userId, workspaceId],
      [otherUserId, otherWorkspaceId],
    ])
      await prisma.user.create({
        data: {
          id,
          name: "List totals fixture",
          email: `${id}@example.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
          workspace: { create: { id: workspace } },
        },
      });
    const task = (name: string, data: object = {}) =>
      prisma.task.create({
        data: {
          workspaceId,
          ownerId: userId,
          status: TaskStatus.DRAFT,
          name,
          ...data,
        },
      });
    parentTaskId = (await task("launch plan")).id;
    await task("step one", { parentTaskId, position: 0 });
    await task("step two", {
      parentTaskId,
      position: 1,
      status: TaskStatus.COMPLETED,
    });
    await task("notes", { description: "copy for the launch" });
    await task("launch copy", { status: TaskStatus.FAILED });
    await task("launch review", { status: TaskStatus.INPUT_REQUIRED });
    // Never counted: archived, another member's private Task, another workspace.
    await task("launch archived", { archivedAt: new Date() });
    await task("launch private", {
      ownerId: otherUserId,
      visibility: TaskVisibility.PRIVATE,
    });
    await task("launch elsewhere", {
      workspaceId: otherWorkspaceId,
      ownerId: otherUserId,
    });
  });

  afterAll(async () => {
    const workspaces = { in: [workspaceId, otherWorkspaceId] };
    await prisma.task.deleteMany({ where: { workspaceId: workspaces } });
    await prisma.workspace.deleteMany({ where: { id: workspaces } });
    await prisma.user.deleteMany({
      where: { id: { in: [userId, otherUserId] } },
    });
    await prisma.$disconnect();
  });

  const list = (input: object) =>
    listTasks(
      {} as never,
      {
        turn: { workspaceId, actingUserId: userId },
        reader: { userId, audience: undefined, sharedScope: null },
      } as never,
      input,
    );

  const cases: [string, () => object, Partial<Record<TaskStatus, number>>][] = [
    ["open", () => ({}), { DRAFT: 3, INPUT_REQUIRED: 1 }],
    [
      "every state",
      () => ({ state: "all" }),
      { DRAFT: 3, INPUT_REQUIRED: 1, COMPLETED: 1, FAILED: 1 },
    ],
    ["finished", () => ({ state: "finished" }), { COMPLETED: 1, FAILED: 1 }],
    ["exact status", () => ({ status: ["FAILED"] }), { FAILED: 1 }],
    [
      "words in name or description",
      () => ({ state: "all", query: "launch copy" }),
      { DRAFT: 1, FAILED: 1 },
    ],
    ["sub-tasks", () => ({ parentTaskId }), { DRAFT: 1, COMPLETED: 1 }],
    ["no match", () => ({ query: "nothing-here" }), {}],
  ];

  it.each(cases)(
    "counts every match, not just the page: %s",
    async (_name, input, byStatus) => {
      const total = Object.values(byStatus).reduce((a, b) => a + b, 0);
      const page = await list({ ...input(), limit: 1 });

      expect(page.byStatus).toEqual(byStatus);
      expect(page.total).toBe(total);
      expect(page.tasks).toHaveLength(Math.min(total, 1));
      expect((await list(input())).tasks).toHaveLength(total);
    },
  );
});
