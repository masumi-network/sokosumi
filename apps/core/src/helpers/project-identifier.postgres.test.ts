import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isProjectIdentifierUniqueConstraintError } from "@/helpers/prisma";
import prisma from "@/lib/db/prisma";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const workspaceA = randomUUID();
const workspaceB = randomUUID();
const userIds: string[] = [];

// A workspace needs an owner (DB check), so each one comes with a user.
async function createWorkspace(id: string): Promise<void> {
  const userId = randomUUID();
  userIds.push(userId);
  await prisma.user.create({
    data: {
      id: userId,
      name: "Project identifier fixture",
      email: `${userId}@example.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      workspace: { create: { id } },
    },
  });
}

async function identifiers(workspaceId: string): Promise<string[]> {
  const rows = await prisma.project.findMany({
    where: { workspaceId },
    orderBy: { createdAt: "asc" },
    select: { identifier: true },
  });
  return rows.map((row) => row.identifier ?? "<null>");
}

// Real migration SQL, real Prisma. The backfill test replays the migration on
// a stub table holding pre-migration rows; the rest uses the migrated schema.
describe.skipIf(!enabled)("project identifier against PostgreSQL", () => {
  beforeAll(async () => {
    await createWorkspace(workspaceA);
    await createWorkspace(workspaceB);
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });

  it("derives the identifier from the name on insert and suffixes collisions", async () => {
    for (const name of ["Sokosumi", "Sokosumi Web", "sok"]) {
      await prisma.project.create({ data: { workspaceId: workspaceA, name } });
    }
    await prisma.project.create({
      data: { workspaceId: workspaceB, name: "Sokosumi" },
    });

    expect(await identifiers(workspaceA)).toEqual(["SOK", "SOK2", "SOK3"]);
    expect(await identifiers(workspaceB)).toEqual(["SOK"]);
  });

  it("keeps an explicit identifier and skips it when deriving", async () => {
    const ws = randomUUID();
    await createWorkspace(ws);
    try {
      await prisma.project.create({
        data: { workspaceId: ws, name: "Whatever", identifier: "ABC" },
      });
      await prisma.project.create({ data: { workspaceId: ws, name: "abc" } });
      expect(await identifiers(ws)).toEqual(["ABC", "ABC2"]);
    } finally {
      await prisma.project.deleteMany({ where: { workspaceId: ws } });
    }
  });

  it("stays unique when many projects are created at once", async () => {
    const ws = randomUUID();
    await createWorkspace(ws);
    try {
      await Promise.all(
        Array.from({ length: 12 }, () =>
          prisma.project.create({ data: { workspaceId: ws, name: "Race" } }),
        ),
      );
      const values = await identifiers(ws);
      expect(new Set(values).size).toBe(12);
      expect(values).toContain("RAC");
      expect(values).toContain("RAC12");
    } finally {
      await prisma.project.deleteMany({ where: { workspaceId: ws } });
    }
  });

  it("rejects a duplicate explicit identifier with a recognisable error", async () => {
    const ws = randomUUID();
    await createWorkspace(ws);
    try {
      await prisma.project.create({
        data: { workspaceId: ws, name: "One", identifier: "DUP" },
      });
      const error = await prisma.project
        .create({ data: { workspaceId: ws, name: "Two", identifier: "DUP" } })
        .catch((e: unknown) => e);
      expect(isProjectIdentifierUniqueConstraintError(error)).toBe(true);
    } finally {
      await prisma.project.deleteMany({ where: { workspaceId: ws } });
    }
  });

  it("allocates past a retired prefix instead of reusing it", async () => {
    const ws = randomUUID();
    await createWorkspace(ws);
    try {
      const retired = await prisma.project.create({
        data: { workspaceId: ws, name: "Home", identifier: "HOM" },
      });
      await prisma.project.update({
        where: { id: retired.id },
        data: { identifier: "AWAY" },
      });

      const next = await prisma.project.create({
        data: { workspaceId: ws, name: "Home" },
      });

      expect(next.identifier).toBe("HOM2");
    } finally {
      await prisma.project.deleteMany({ where: { workspaceId: ws } });
    }
  });

  it("rejects identifiers outside the allowed format", async () => {
    for (const identifier of ["sok", "S", "1AB", "ABCDEFGH", "S-K"]) {
      await expect(
        prisma.project.create({
          data: { workspaceId: workspaceB, name: "Bad", identifier },
        }),
      ).rejects.toThrow();
    }
  });

  it("keeps auto-alloc when a concurrent PATCH claims the same identifier", async () => {
    const ws = randomUUID();
    await createWorkspace(ws);
    try {
      const holder = await prisma.project.create({
        data: { workspaceId: ws, name: "Holder", identifier: "HOLD" },
      });

      const outcomes = await Promise.allSettled([
        prisma.project.create({ data: { workspaceId: ws, name: "Foo" } }),
        prisma.project.update({
          where: { id: holder.id },
          data: { identifier: "FOO" },
        }),
      ]);

      const createResult = outcomes[0];
      expect(createResult.status).toBe("fulfilled");
      if (createResult.status !== "fulfilled") return;

      const values = await identifiers(ws);
      expect(new Set(values).size).toBe(values.length);
      expect(values).toContain("FOO");
      expect(values.some((value) => value === "FOO" || value === "FOO2")).toBe(
        true,
      );
    } finally {
      await prisma.project.deleteMany({ where: { workspaceId: ws } });
    }
  });
});
