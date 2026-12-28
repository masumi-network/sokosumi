import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { RETIRED_RUNTIME_COWORKER_METADATA } from "@/helpers/coworker";
import { errorHandler } from "@/helpers/error-handler";
import prisma from "@/lib/db/prisma";
import { OpenAPIHonoWithAuth } from "@/lib/hono";

import mountGetCoworkerById from "./[id]/get";
import mountPatchCoworker from "./[id]/patch";
import mountUnarchiveCoworker from "./[id]/unarchive/post";
import mountPostWorkspaceAccess from "./[id]/workspace-access/post";
import mountGetCoworkers from "./get";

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

/**
 * A Coworker answered by one person's own runtime stays private: only its
 * Vendor managers, platform admins and members of a Workspace with access see
 * it, and it is offered only to Workspaces its requester belongs to.
 */
describe.skipIf(!enabled)("runtime Coworker visibility", () => {
  const owner = randomUUID();
  const stranger = randomUUID();
  const member = randomUUID();
  const admin = randomUUID();
  const vendorId = randomUUID();
  const organizationId = randomUUID();
  const coworkerId = randomUUID();
  const archivedId = randomUUID();
  const users = [owner, stranger, member, admin];
  let strangerWorkspaceId = "";

  function app(userId: string, role = "user") {
    const instance = new OpenAPIHonoWithAuth();
    instance.use("*", async (c, next) => {
      c.set("requestId", "runtime-visibility");
      c.set("isAuthenticated", true);
      c.set("authContext", {
        actor: "user",
        userId,
        organizationId: null,
        role,
      });
      c.set("workspaceContext", null);
      await next();
    });
    instance.onError(errorHandler);
    mountGetCoworkers(instance);
    mountGetCoworkerById(instance);
    mountPatchCoworker(instance);
    mountUnarchiveCoworker(instance);
    mountPostWorkspaceAccess(instance);
    return instance;
  }

  async function listed(userId: string, scope: string, role?: string) {
    const response = await app(userId, role).request(
      `http://localhost/?scope=${scope}`,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { id: string }[] };
    return body.data.map(({ id }) => id);
  }

  beforeAll(async () => {
    for (const id of users) {
      await prisma.user.create({
        data: {
          id,
          name: "Runtime visibility fixture",
          email: `${id}@example.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
          workspace: { create: {} },
        },
      });
    }
    strangerWorkspaceId = (
      await prisma.workspace.findUniqueOrThrow({
        where: { userId: stranger },
        select: { id: true },
      })
    ).id;
    await prisma.vendor.create({
      data: {
        id: vendorId,
        name: "Runtime visibility fixture",
        slug: `runtime-visibility-${vendorId}`,
        createdByUserId: owner,
        listed: false,
        vendorMembers: { create: { userId: owner, role: "admin" } },
      },
    });
    await prisma.organization.create({
      data: {
        id: organizationId,
        name: "Runtime visibility fixture",
        slug: `runtime-visibility-${organizationId}`,
        members: { create: { userId: member, role: "member" } },
        workspace: { create: {} },
      },
    });
    const organizationWorkspace = await prisma.workspace.findUniqueOrThrow({
      where: { organizationId },
      select: { id: true },
    });
    for (const [id, archivedAt] of [
      [coworkerId, null],
      [archivedId, new Date()],
    ] as const) {
      await prisma.coworker.create({
        data: {
          id,
          name: "Runtime visibility fixture",
          slug: `runtime-visibility-${id}`,
          vendorId,
          capabilities: ["chat"],
          chatRuntimeOwnerUserId: owner,
          archivedAt,
          workspaceAccess: {
            create: {
              workspaceId: organizationWorkspace.id,
              status: "GRANTED",
            },
          },
        },
      });
    }
  });

  afterAll(async () => {
    await prisma.coworker.deleteMany({ where: { vendorId } });
    await prisma.vendorMember.deleteMany({ where: { vendorId } });
    await prisma.vendor.deleteMany({ where: { id: vendorId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
  });

  it.each(["all", "archived"])(
    "lists scope=%s only to managers, admins and members of a Workspace with access",
    async (scope) => {
      const id = scope === "all" ? coworkerId : archivedId;
      expect(await listed(owner, scope)).toContain(id);
      expect(await listed(admin, scope, "admin")).toContain(id);
      expect(await listed(member, scope)).toContain(id);
      expect(await listed(stranger, scope)).not.toContain(id);
    },
  );

  it("answers 404 by id to everyone else", async () => {
    for (const [userId, role, status] of [
      [owner, "user", 200],
      [admin, "admin", 200],
      [member, "user", 200],
      [stranger, "user", 404],
    ] as const) {
      const response = await app(userId, role).request(
        `http://localhost/${coworkerId}`,
      );
      expect(response.status).toBe(status);
    }
  });

  it.each([
    ["clearing", null],
    ["editing", { channels: { email: "agent@example.test" } }],
  ])(
    "keeps a retired Coworker private after %s its metadata",
    async (_, metadata) => {
      const id = randomUUID();
      await prisma.coworker.create({
        data: {
          id,
          name: "Retired Coworker",
          slug: id,
          vendorId,
          archivedAt: new Date(),
          metadata: RETIRED_RUNTIME_COWORKER_METADATA,
        },
      });

      const adminApp = app(admin, "admin");
      const url = `http://localhost/${id}`;
      const patch = await adminApp.request(url, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ metadata }),
      });
      expect(patch.status).toBe(200);
      expect((await patch.json()).data.metadata.channels).toEqual(
        metadata?.channels ?? {},
      );
      expect((await app(stranger).request(url)).status).toBe(404);
      expect(await listed(stranger, "archived")).not.toContain(id);
      expect(
        (await adminApp.request(`${url}/unarchive`, { method: "POST" })).status,
      ).toBe(404);
      expect(await listed(admin, "archived", "admin")).toContain(id);
    },
  );

  it("allows an admin to unarchive a Coworker with ordinary metadata", async () => {
    const id = randomUUID();
    await prisma.coworker.create({
      data: {
        id,
        name: "Archived Coworker",
        slug: id,
        vendorId,
        archivedAt: new Date(),
        metadata: { channels: { email: "agent@example.test" } },
      },
    });

    expect(await listed(stranger, "archived")).toContain(id);
    const response = await app(admin, "admin").request(
      `http://localhost/${id}/unarchive`,
      { method: "POST" },
    );
    expect(response.status).toBe(200);
    expect(await listed(stranger, "all")).toContain(id);
  });

  it("is offered only to a Workspace its requester belongs to", async () => {
    const response = await app(owner).request(
      `http://localhost/${coworkerId}/workspace-access`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspaceId: strangerWorkspaceId }),
      },
    );
    expect(response.status).toBe(403);
    expect(
      await prisma.coworkerWorkspaceAccess.count({
        where: { coworkerId, workspaceId: strangerWorkspaceId },
      }),
    ).toBe(0);
  });
});
