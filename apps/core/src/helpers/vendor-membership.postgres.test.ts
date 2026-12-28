import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import {
  buildAccessibleCoworkersWhere,
  prepareVendorsForMemberDeletion,
  requireAssignableVendorMembership,
  requireCoworkerBelongsToVendor,
} from "@/helpers/vendor-membership";
import prisma from "@/lib/db/prisma";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import mountRemoveVendorMember from "@/routes/v1/vendors/[id]/members/[userId]/delete";
import mountPatchVendorMemberRole from "@/routes/v1/vendors/[id]/members/[userId]/patch";
import { backendPid, untilBlockedBy } from "@/test/lock-wait";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const createdUserIds: string[] = [];
const createdVendorIds: string[] = [];

async function createUser() {
  const id = randomUUID();
  createdUserIds.push(id);
  await prisma.user.create({
    data: {
      id,
      name: "Vendor fixture",
      email: `${id}@example.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  });
  return id;
}

async function createVendor(members: Record<string, "admin" | "developer">) {
  const id = randomUUID();
  createdVendorIds.push(id);
  await prisma.vendor.create({
    data: {
      id,
      name: "Vendor fixture",
      slug: `vendor-${id}`,
      vendorMembers: {
        create: Object.entries(members).map(([userId, role]) => ({
          userId,
          role,
        })),
      },
    },
  });
  return id;
}

async function createCoworker(
  vendorId: string,
  archivedAt: Date | null = null,
) {
  const id = randomUUID();
  await prisma.coworker.create({
    data: { id, name: "Vendor fixture", slug: id, vendorId, archivedAt },
  });
  return id;
}

async function roles(vendorId: string) {
  const members = await prisma.vendorMember.findMany({ where: { vendorId } });
  return Object.fromEntries(members.map(({ userId, role }) => [userId, role]));
}

function memberRequest(
  callerId: string,
  vendorId: string,
  targetId: string,
  role: "admin" | "developer" | null,
) {
  const app = new OpenAPIHonoWithAuth();
  app.use("*", async (c, next) => {
    c.set("requestId", "vendor-membership");
    c.set("isAuthenticated", true);
    c.set("authContext", {
      actor: "user",
      userId: callerId,
      organizationId: null,
      role: "user",
    });
    c.set("workspaceContext", null);
    await next();
  });
  app.onError(errorHandler);
  mountPatchVendorMemberRole(app);
  mountRemoveVendorMember(app);
  return app.request(
    `http://localhost/${vendorId}/members/${targetId}`,
    role === null
      ? { method: "DELETE" }
      : {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ role }),
        },
  );
}

describe.skipIf(!enabled)("vendor membership against PostgreSQL", () => {
  let admin: string;
  let developer: string;
  let foreignAdmin: string;
  let vendorId: string;
  let foreignVendorId: string;

  beforeEach(async () => {
    admin = await createUser();
    developer = await createUser();
    foreignAdmin = await createUser();
    vendorId = await createVendor({
      [admin]: "admin",
      [developer]: "developer",
    });
    foreignVendorId = await createVendor({ [foreignAdmin]: "admin" });
  });

  afterAll(async () => {
    const vendors = { in: createdVendorIds };
    await prisma.coworker.deleteMany({ where: { vendorId: vendors } });
    await prisma.vendor.deleteMany({ where: { id: vendors } });
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    await prisma.$disconnect();
  });

  it("lets only an admin of this Vendor change its members", async () => {
    const before = await roles(vendorId);
    for (const caller of [developer, foreignAdmin]) {
      expect(
        (await memberRequest(caller, vendorId, developer, "admin")).status,
      ).toBe(403);
      expect(
        (await memberRequest(caller, vendorId, developer, null)).status,
      ).toBe(403);
    }
    expect(await roles(vendorId)).toEqual(before);

    expect(
      (await memberRequest(admin, vendorId, developer, "admin")).status,
    ).toBe(200);
    expect(await roles(vendorId)).toEqual({
      [admin]: "admin",
      [developer]: "admin",
    });
  });

  it("keeps the last admin, and lets one of two go", async () => {
    const before = await roles(vendorId);
    for (const role of ["developer", null] as const) {
      const refused = await memberRequest(admin, vendorId, admin, role);
      expect(refused.status).toBe(400);
      expect((await refused.json()).message).toBe(
        "Cannot remove or demote the last vendor admin",
      );
    }
    expect(await roles(vendorId)).toEqual(before);

    await memberRequest(admin, vendorId, developer, "admin");
    expect((await memberRequest(admin, vendorId, admin, null)).status).toBe(
      204,
    );
    expect(await roles(vendorId)).toEqual({ [developer]: "admin" });
  });

  it("keeps an admin who steps down while the other admin's account is deleted", async () => {
    await memberRequest(admin, vendorId, developer, "admin");
    let steppingDown: Promise<Response> | undefined;

    await prisma.$transaction(
      async (tx) => {
        await prepareVendorsForMemberDeletion(admin, tx);
        const pid = await backendPid(tx);
        steppingDown = Promise.resolve(
          memberRequest(developer, vendorId, developer, "developer"),
        );
        await untilBlockedBy(pid);
        await tx.vendorMember.deleteMany({ where: { userId: admin } });
      },
      { timeout: 20_000 },
    );

    expect((await steppingDown)?.status).toBe(400);
    expect(await roles(vendorId)).toEqual({ [developer]: "admin" });
  });

  it("revokes open invites only of Vendors the deleted user alone administers", async () => {
    const shared = await createVendor({
      [admin]: "admin",
      [foreignAdmin]: "admin",
    });
    const asDeveloper = await createVendor({
      [admin]: "developer",
      [foreignAdmin]: "admin",
    });
    const vendorIds = [vendorId, shared, asDeveloper, foreignVendorId];
    await prisma.vendorMemberInvite.createMany({
      data: vendorIds.map((id) => ({
        vendorId: id,
        email: "invitee@example.test",
        role: "developer" as const,
        expiresAt: new Date(Date.now() + 86_400_000),
      })),
    });

    await prisma.$transaction((tx) =>
      prepareVendorsForMemberDeletion(admin, tx),
    );

    const invites = await prisma.vendorMemberInvite.findMany({
      where: { vendorId: { in: vendorIds } },
    });
    expect(
      Object.fromEntries(invites.map((row) => [row.vendorId, row.status])),
    ).toEqual({
      [vendorId]: "REVOKED",
      [shared]: "PENDING",
      [asDeveloper]: "PENDING",
      [foreignVendorId]: "PENDING",
    });
  });

  it("shows a developer only the Coworkers assigned to them", async () => {
    const assigned = await createCoworker(vendorId);
    const unassigned = await createCoworker(vendorId);
    const foreign = await createCoworker(foreignVendorId);
    await prisma.coworkerAssignment.create({
      data: { coworkerId: assigned, userId: developer },
    });
    const accessible = async (userId: string) =>
      (
        await prisma.coworker.findMany({
          where: buildAccessibleCoworkersWhere(userId),
          select: { id: true },
        })
      )
        .map(({ id }) => id)
        .sort();

    expect(await accessible(developer)).toEqual([assigned]);
    expect(await accessible(admin)).toEqual([assigned, unassigned].sort());
    expect(await accessible(foreignAdmin)).toEqual([foreign]);
  });

  it("assigns only this Vendor's members to its active Coworkers", async () => {
    for (const userId of [admin, developer]) {
      await expect(
        requireAssignableVendorMembership(userId, vendorId),
      ).resolves.toBeUndefined();
    }
    await expect(
      requireAssignableVendorMembership(foreignAdmin, vendorId),
    ).rejects.toThrow("Target user must be a member of this vendor");

    await expect(
      requireCoworkerBelongsToVendor(await createCoworker(vendorId), vendorId),
    ).resolves.toBeUndefined();
    for (const coworkerId of [
      await createCoworker(foreignVendorId),
      await createCoworker(vendorId, new Date()),
    ]) {
      await expect(
        requireCoworkerBelongsToVendor(coworkerId, vendorId),
      ).rejects.toThrow("Coworker not found");
    }
  });
});
