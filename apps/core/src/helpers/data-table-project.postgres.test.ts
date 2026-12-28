/**
 * A person puts a table on a Project, or takes it off, through the table's own
 * metadata update. Only an open Project of the same workspace is accepted, and
 * no Coworker or Soko Bot changes it.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { conflict } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import {
  createDataTable,
  listDataTables,
  mutateDataTable,
  type TableActor,
} from "./data-table";

// Stands in for a live Cuso: the lock's own rule is tested with it. Here it
// proves the move checks both ends inside the write's transaction.
const cmo = vi.hoisted(() => ({ projectId: "", calls: [] as unknown[][] }));
vi.mock("@/services/cmo-cuso.service", () => ({
  requireNotCmoProject: async (...args: unknown[]) => {
    cmo.calls.push(args);
    if (args[0] === cmo.projectId) throw conflict("CMO Project is read-only");
  },
}));

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const userId = randomUUID();
// Workspace.userId is unique: the foreign workspace needs its own owner.
const otherUserId = randomUUID();
const workspaceId = randomUUID();
const otherWorkspaceId = randomUUID();
const actor: TableActor = {
  workspaceId,
  userId,
  actorId: userId,
  actorKind: "user",
};

async function newTable() {
  return createDataTable(actor, {
    key: randomUUID(),
    title: "Leads",
    description: "",
    columns: [
      {
        id: randomUUID(),
        name: "Company",
        type: "text",
        description: "",
        options: [],
      },
    ],
    rows: [],
  });
}

describe.runIf(enabled)("table Project on PostgreSQL", () => {
  let projectId = "";
  let closedProjectId = "";
  let foreignProjectId = "";
  let cmoProjectId = "";

  beforeAll(async () => {
    for (const id of [userId, otherUserId])
      await prisma.user.create({
        data: {
          id,
          name: "Table project test",
          email: `table-project-${id}@sokosumi.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
    await prisma.workspace.create({ data: { id: workspaceId, userId } });
    await prisma.workspace.create({
      data: { id: otherWorkspaceId, userId: otherUserId },
    });
    projectId = (
      await prisma.project.create({ data: { workspaceId, name: "Launch" } })
    ).id;
    closedProjectId = (
      await prisma.project.create({
        data: { workspaceId, name: "Old", closedAt: new Date() },
      })
    ).id;
    cmoProjectId = (
      await prisma.project.create({ data: { workspaceId, name: "CMO" } })
    ).id;
    cmo.projectId = cmoProjectId;
    foreignProjectId = (
      await prisma.project.create({
        data: { workspaceId: otherWorkspaceId, name: "Elsewhere" },
      })
    ).id;
  });
  afterAll(async () => {
    await prisma.dataTable.deleteMany({ where: { workspaceId } });
    await prisma.workspace.deleteMany({
      where: { id: { in: [workspaceId, otherWorkspaceId] } },
    });
    await prisma.user.deleteMany({
      where: { id: { in: [userId, otherUserId] } },
    });
  });

  it("puts a table on a Project, lists it there, and takes it off again", async () => {
    const table = await newTable();
    const moved = await mutateDataTable(actor, table.id, {
      key: randomUUID(),
      version: table.version,
      projectId,
    });
    expect(moved.projectId).toBe(projectId);
    const listed = await listDataTables(actor, { projectId, limit: 10 });
    expect(listed.items.map((item) => item.id)).toContain(table.id);

    const cleared = await mutateDataTable(actor, table.id, {
      key: randomUUID(),
      version: moved.version,
      projectId: null,
    });
    expect(cleared.projectId).toBeNull();
  });

  it("leaves the Project alone when a write does not name it", async () => {
    const table = await newTable();
    const moved = await mutateDataTable(actor, table.id, {
      key: randomUUID(),
      version: table.version,
      projectId,
    });
    const renamed = await mutateDataTable(actor, table.id, {
      key: randomUUID(),
      version: moved.version,
      title: "Leads 2026",
    });
    expect(renamed.projectId).toBe(projectId);
  });

  it("refuses a closed Project and a Project of another workspace", async () => {
    const table = await newTable();
    for (const target of [closedProjectId, foreignProjectId])
      await expect(
        mutateDataTable(actor, table.id, {
          key: randomUUID(),
          version: table.version,
          projectId: target,
        }),
      ).rejects.toThrow("Project not found");
    const unchanged = await prisma.dataTable.findUniqueOrThrow({
      where: { id: table.id },
    });
    expect(unchanged.projectId).toBeNull();
  });

  it("moves a table neither onto nor off a CMO Project, checked in the write", async () => {
    const table = await newTable();
    cmo.calls.length = 0;
    await expect(
      mutateDataTable(actor, table.id, {
        key: randomUUID(),
        version: table.version,
        projectId: cmoProjectId,
      }),
    ).rejects.toThrow("read-only");
    // The transaction client, not the shared one: the check sees the write's state.
    expect(cmo.calls[0]?.[2]).toBeDefined();
    expect(cmo.calls[0]?.[2]).not.toBe(prisma);

    await prisma.dataTable.update({
      where: { id: table.id },
      data: { projectId: cmoProjectId },
    });
    await expect(
      mutateDataTable(actor, table.id, {
        key: randomUUID(),
        version: table.version,
        projectId: null,
      }),
    ).rejects.toThrow("read-only");
    const kept = await prisma.dataTable.findUniqueOrThrow({
      where: { id: table.id },
    });
    expect(kept.projectId).toBe(cmoProjectId);
  });

  it("keeps a Soko Bot from changing a table's Project", async () => {
    const table = await newTable();
    await expect(
      mutateDataTable(
        { ...actor, actorKind: "sokoBot", projectScope: projectId },
        table.id,
        { key: randomUUID(), version: table.version, projectId: null },
      ),
    ).rejects.toThrow("Only a person");
  });
});
