import { randomUUID } from "node:crypto";
import { sharedTable } from "@sokosumi/database/sql-tables";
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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Account deletion locks the User row, then the Vendor row
 * (`user-deletion-tasks.ts`). A self-service create must take the same order,
 * or the two deadlock when they overlap.
 */
describe.skipIf(!enabled)(
  "self-service create against account deletion",
  () => {
    const userId = randomUUID();
    const vendorId = randomUUID();

    function create(name: string) {
      const app = new OpenAPIHonoWithAuth();
      app.use("*", async (c, next) => {
        c.set("requestId", "lock-order");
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

    /** Deletion's lock order, holding each lock until `release` resolves. */
    function deletionLocks(steps: {
      afterUser?: Promise<unknown>;
      afterVendor?: Promise<unknown>;
    }) {
      return prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM ${sharedTable("user")} WHERE "id" = ${userId} FOR UPDATE`;
          await steps.afterUser;
          await tx.$queryRaw`SELECT "id" FROM ${sharedTable("vendor")} WHERE "id" = ${vendorId}::uuid FOR UPDATE`;
          await steps.afterVendor;
        },
        { timeout: 15_000 },
      );
    }

    beforeAll(async () => {
      await prisma.user.create({
        data: {
          id: userId,
          name: "Lock order fixture",
          email: `${userId}@example.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      await prisma.vendor.create({
        data: {
          id: vendorId,
          name: "Lock order fixture",
          slug: `lock-order-${vendorId}`,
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

    it("waits when deletion holds the User first", async () => {
      let request: Promise<Response> | Response | undefined;
      const deletion = deletionLocks({
        afterUser: (async () => {
          request = create(`First ${vendorId.slice(0, 8)}`);
          await sleep(300);
        })(),
      });
      await expect(deletion).resolves.toBeUndefined();
      expect((await request!).status).toBe(201);
    });

    it("lets deletion wait when create holds the User first", async () => {
      let releaseVendor = () => {};
      // A third transaction parks the create between its User and Vendor locks.
      const blocker = prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM ${sharedTable("vendor")} WHERE "id" = ${vendorId}::uuid FOR UPDATE`;
          await new Promise<void>((resolve) => {
            releaseVendor = resolve;
          });
        },
        { timeout: 15_000 },
      );
      await sleep(100);
      const request = create(`Second ${vendorId.slice(0, 8)}`);
      await sleep(300);
      const deletion = deletionLocks({});
      await sleep(300);
      releaseVendor();
      await blocker;
      await expect(deletion).resolves.toBeUndefined();
      expect((await request).status).toBe(201);
    });
  },
);
