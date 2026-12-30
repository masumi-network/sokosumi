import { randomUUID } from "node:crypto";
import {
  type CoworkerWorkspaceAccessStatus,
  type Prisma,
  TaskVisibility,
} from "@sokosumi/database";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  requireCoworkerCapability,
  requireCoworkerChatCapabilityInWorkspace,
  requireTaskAssignableCoworker,
  requireTaskMoveAccess,
  requireTaskOwnership,
  requireTaskReadForWorkspace,
  requireTaskWriteAccess,
} from "@/helpers/access-control";
import prisma from "@/lib/db/prisma";
import type { UserContext } from "@/middleware/auth";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const suffix = randomUUID();
const ownerId = randomUUID();
const memberId = randomUUID();
const vendorId = randomUUID();
let organizationId: string;
let workspaceId: string;

function userContext(userId: string): UserContext {
  return { source: "context", userId, organizationId };
}

async function createUser(id: string) {
  await prisma.user.create({
    data: {
      id,
      name: "Private work fixture",
      email: `${id}@example.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  });
}

// Real Prisma against the migrated schema: the filters decide who reaches a
// row, so they are checked where they run (ADR 0057).
describe.skipIf(!enabled)("private work against PostgreSQL", () => {
  beforeAll(async () => {
    await createUser(ownerId);
    await createUser(memberId);
    const organization = await prisma.organization.create({
      data: { name: "Private work", slug: `private-work-${suffix}` },
    });
    organizationId = organization.id;
    workspaceId = (await prisma.workspace.create({ data: { organizationId } }))
      .id;
    await prisma.member.createMany({
      data: [
        { userId: ownerId, organizationId, role: "member" },
        { userId: memberId, organizationId, role: "owner" },
      ],
    });
  });

  afterAll(async () => {
    await prisma.coworker.deleteMany({ where: { vendorId } });
    await prisma.vendor.deleteMany({ where: { id: vendorId } });
    await prisma.task.deleteMany({ where: { workspaceId } });
    await prisma.member.deleteMany({ where: { organizationId } });
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await prisma.user.deleteMany({
      where: { id: { in: [ownerId, memberId] } },
    });
    await prisma.$disconnect();
  });

  it("keeps a private Task readable, changeable and movable by its Owner alone", async () => {
    const task = await prisma.task.create({
      data: {
        ownerId,
        creatorUserId: ownerId,
        workspaceId,
        organizationId,
        name: "Private plan",
        visibility: TaskVisibility.PRIVATE,
      },
    });
    const workspace = { workspaceId, userId: null, organizationId };

    await expect(
      requireTaskReadForWorkspace(workspace, task.id, prisma, ownerId),
    ).resolves.toMatchObject({ id: task.id });
    await expect(
      requireTaskWriteAccess(userContext(ownerId), task.id, prisma),
    ).resolves.toMatchObject({ id: task.id });
    await expect(
      requireTaskMoveAccess(userContext(ownerId), task.id, prisma),
    ).resolves.toMatchObject({ id: task.id });

    // Even the Organization owner does not reach another member's private Task.
    await expect(
      requireTaskReadForWorkspace(workspace, task.id, prisma, memberId),
    ).rejects.toThrow("Task not found");
    await expect(
      requireTaskWriteAccess(userContext(memberId), task.id, prisma),
    ).rejects.toThrow("Task not found");
    await expect(
      requireTaskMoveAccess(userContext(memberId), task.id, prisma),
    ).rejects.toThrow("Task not found");
  });

  it("lets an Owner act on a Task only while they belong to its Workspace", async () => {
    const formerId = randomUUID();
    await createUser(formerId);
    const personal = await prisma.workspace.create({
      data: { userId: formerId },
    });
    const createTask = (workspace: string, visibility: TaskVisibility) =>
      prisma.task.create({
        data: {
          ownerId: formerId,
          creatorUserId: formerId,
          workspaceId: workspace,
          name: "Membership fixture",
          visibility,
        },
      });
    const organizationTasks = [
      await createTask(workspaceId, TaskVisibility.PUBLIC),
      await createTask(workspaceId, TaskVisibility.PRIVATE),
    ];
    const personalTask = await createTask(personal.id, TaskVisibility.PRIVATE);
    const checks = [
      requireTaskOwnership,
      requireTaskWriteAccess,
      requireTaskMoveAccess,
    ];
    const membership = { userId: formerId, organizationId, role: "member" };

    try {
      await prisma.member.create({ data: membership });
      for (const check of checks) {
        for (const task of [...organizationTasks, personalTask]) {
          await expect(
            check(userContext(formerId), task.id, prisma),
          ).resolves.toMatchObject({ id: task.id });
        }
      }

      await prisma.member.deleteMany({ where: { userId: formerId } });
      for (const check of checks) {
        for (const task of organizationTasks) {
          await expect(
            check(userContext(formerId), task.id, prisma),
            `${check.name} ${task.visibility}`,
          ).rejects.toThrow("Task not found");
        }
        await expect(
          check(userContext(formerId), personalTask.id, prisma),
        ).resolves.toMatchObject({ id: personalTask.id });
      }
    } finally {
      await prisma.task.deleteMany({ where: { ownerId: formerId } });
      await prisma.member.deleteMany({ where: { userId: formerId } });
      await prisma.workspace.delete({ where: { id: personal.id } });
      await prisma.user.delete({ where: { id: formerId } });
    }
  });

  it("offers a Coworker only for a capability it has, where it has access", async () => {
    const personalWorkspace = await prisma.workspace.create({
      data: { userId: memberId },
    });
    await prisma.vendor.create({
      data: { id: vendorId, name: "Capability fixture", slug: vendorId },
    });
    const createCoworker = async (
      data: Partial<Prisma.CoworkerUncheckedCreateInput>,
    ) => {
      const id = randomUUID();
      await prisma.coworker.create({
        data: {
          id,
          name: "Capability fixture",
          slug: id,
          vendorId,
          baseURL: "https://coworker.example.test",
          capabilities: ["chat", "tasks"],
          isWhitelisted: true,
          ...data,
        },
      });
      return id;
    };
    const access = (
      workspace: string,
      status: CoworkerWorkspaceAccessStatus,
    ) => ({
      isWhitelisted: false,
      workspaceAccess: { create: { workspaceId: workspace, status } },
    });
    const allowed = (check: Promise<unknown>, refusal: string) =>
      check.then(
        () => true,
        (error: Error) => {
          expect(error.message).toContain(refusal);
          return false;
        },
      );

    // [may act on Tasks, assignable to a Task here, may chat here]
    const cases: [
      string,
      Partial<Prisma.CoworkerUncheckedCreateInput>,
      [boolean, boolean, boolean],
    ][] = [
      ["whitelisted", {}, [true, true, true]],
      ["chat only", { capabilities: ["chat"] }, [false, false, true]],
      ["tasks only", { capabilities: ["tasks"] }, [true, true, false]],
      ["no capability", { capabilities: [] }, [false, false, false]],
      ["archived", { archivedAt: new Date() }, [false, false, false]],
      ["no base URL", { baseURL: "" }, [true, true, false]],
      ["no access", { isWhitelisted: false }, [true, false, false]],
      ["granted here", access(workspaceId, "GRANTED"), [true, true, true]],
      ["revoked here", access(workspaceId, "REVOKED"), [true, false, false]],
      [
        "granted elsewhere",
        access(personalWorkspace.id, "GRANTED"),
        [true, false, false],
      ],
    ];
    for (const [label, data, expected] of cases) {
      const id = await createCoworker(data);
      expect(
        [
          await allowed(
            requireCoworkerCapability(id, "tasks"),
            "not allowed to use tasks",
          ),
          await allowed(
            requireTaskAssignableCoworker(id, workspaceId),
            "not usable in this workspace",
          ),
          await allowed(
            requireCoworkerChatCapabilityInWorkspace(id, workspaceId),
            "Coworker chat is not available",
          ),
        ],
        label,
      ).toEqual(expected);
    }
  });
});
