import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { errorHandler } from "@/helpers/error-handler";
import prisma from "@/lib/db/prisma";
import { OpenAPIHonoWithAuth } from "@/lib/hono";

import mountPostCoworker from "./post";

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
 * Self-service Coworkers against a real database: concurrent creates for one
 * Vendor wait on its row lock, so the per-Vendor cap holds under a race.
 */
describe.skipIf(!enabled)("self-service Coworker creation", () => {
  const userId = randomUUID();
  const vendorId = randomUUID();

  function create(name: string) {
    const app = new OpenAPIHonoWithAuth();
    app.use("*", async (c, next) => {
      c.set("requestId", "self-service-race");
      c.set("isAuthenticated", true);
      c.set("authContext", {
        actor: "user",
        userId,
        organizationId: null,
        role: "user",
      });
      await next();
    });
    app.onError(errorHandler);
    mountPostCoworker(app);
    return app.request("http://localhost/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ vendorId, name }),
    });
  }

  beforeAll(async () => {
    await prisma.user.create({
      data: {
        id: userId,
        name: "Self-service fixture",
        email: `${userId}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    await prisma.vendor.create({
      data: {
        id: vendorId,
        name: "Self-service fixture",
        slug: `self-service-${vendorId}`,
        createdByUserId: userId,
        listed: false,
        vendorMembers: { create: { userId, role: "admin" } },
      },
    });
  });

  afterAll(async () => {
    await prisma.coworker.deleteMany({ where: { vendorId } });
    await prisma.vendorMember.deleteMany({ where: { vendorId } });
    await prisma.vendor.deleteMany({ where: { id: vendorId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  it("creates at most 3 when 6 requests race", async () => {
    const statuses = await Promise.all(
      Array.from(
        { length: 6 },
        async (_, index) =>
          (await create(`Race ${vendorId.slice(0, 8)} ${index}`)).status,
      ),
    );
    expect(statuses.filter((status) => status === 201)).toHaveLength(3);
    expect(statuses.filter((status) => status === 409)).toHaveLength(3);
    const rows = await prisma.coworker.findMany({
      where: { vendorId },
      select: {
        capabilities: true,
        baseURL: true,
        isWhitelisted: true,
        chatRuntimeOwnerUserId: true,
      },
    });
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row).toEqual({
        capabilities: ["chat"],
        baseURL: null,
        isWhitelisted: false,
        chatRuntimeOwnerUserId: userId,
      });
    }
  });

  it("frees a slot when one is archived", async () => {
    const [first] = await prisma.coworker.findMany({
      where: { vendorId },
      select: { id: true },
    });
    await prisma.coworker.update({
      where: { id: first!.id },
      data: { archivedAt: new Date() },
    });
    expect((await create(`Again ${vendorId.slice(0, 8)}`)).status).toBe(201);
    expect((await create(`Over ${vendorId.slice(0, 8)}`)).status).toBe(409);
  });

  it("stops archive and recreate at 10 Coworkers per Vendor", async () => {
    let status = 201;
    for (let round = 0; status === 201 && round < 20; round += 1) {
      const active = await prisma.coworker.findFirst({
        where: { vendorId, archivedAt: null },
        select: { id: true },
      });
      await prisma.coworker.update({
        where: { id: active!.id },
        data: { archivedAt: new Date() },
      });
      const response = await create(`Loop ${vendorId.slice(0, 8)} ${round}`);
      status = response.status;
      if (status !== 201) {
        expect((await response.json()).message).toContain("at most 10");
      }
    }
    expect(status).toBe(409);
    expect(await prisma.coworker.count({ where: { vendorId } })).toBe(10);
  });
});
