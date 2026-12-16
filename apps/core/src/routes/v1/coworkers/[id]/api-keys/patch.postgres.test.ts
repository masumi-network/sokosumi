import { randomUUID } from "node:crypto";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { errorHandler } from "@/helpers/error-handler";
import prisma from "@/lib/db/prisma";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import { client, waiterOn } from "@/test-fixtures/preprod-task-payment";

import mountPatchCoworkerApiKey from "./patch";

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

const DAY_MS = 24 * 60 * 60 * 1000;

/** Chat key renewal against a real database: the guarded UPDATE runs. */
describe.skipIf(!enabled)("chat runtime key renewal", () => {
  const owner = randomUUID();
  const vendorId = randomUUID();
  const organizationId = randomUUID();
  const roomId = randomUUID();
  const coworkerId = randomUUID();

  function renew(keyId: string, expiresAt: Date) {
    const app = new OpenAPIHonoWithAuth();
    app.use("*", async (c, next) => {
      c.set("requestId", "chat-key-renewal");
      c.set("isAuthenticated", true);
      c.set("authContext", {
        actor: "user",
        userId: owner,
        organizationId: null,
        role: "user",
      });
      await next();
    });
    app.onError(errorHandler);
    mountPatchCoworkerApiKey(app);
    return app.request(`http://localhost/${coworkerId}/api-keys/${keyId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expiresAt: expiresAt.toISOString() }),
    });
  }

  function key(overrides: { revokedAt?: Date; expiresAt?: Date } = {}) {
    const id = randomUUID();
    return prisma.coworkerApiKey.create({
      data: {
        id,
        coworkerId,
        chatRoomId: roomId,
        network: "mainnet",
        keyHash: `hash-${id}`,
        keyStart: "coworker_test",
        expiresAt: new Date(Date.now() + DAY_MS),
        ...overrides,
      },
    });
  }

  beforeAll(async () => {
    await prisma.user.create({
      data: {
        id: owner,
        name: "Renewal fixture",
        email: `${owner}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    await prisma.vendor.create({
      data: {
        id: vendorId,
        name: "Renewal fixture",
        slug: `renewal-${vendorId}`,
        createdByUserId: owner,
        listed: false,
        vendorMembers: { create: { userId: owner, role: "admin" } },
      },
    });
    await prisma.organization.create({
      data: {
        id: organizationId,
        name: "Renewal fixture",
        slug: `renewal-${organizationId}`,
      },
    });
    await prisma.chatRoom.create({
      data: {
        id: roomId,
        organizationId,
        name: "renewal",
        slug: `renewal-${roomId.slice(0, 8)}`,
        discoverability: "public",
        createdByUserId: owner,
      },
    });
    await prisma.coworker.create({
      data: {
        id: coworkerId,
        name: "Renewal fixture",
        slug: `renewal-${coworkerId}`,
        vendorId,
        capabilities: ["chat"],
        chatRuntimeOwnerUserId: owner,
      },
    });
  });

  afterAll(async () => {
    await prisma.coworker.deleteMany({ where: { vendorId } });
    await prisma.chatRoom.deleteMany({ where: { id: roomId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await prisma.vendorMember.deleteMany({ where: { vendorId } });
    await prisma.vendor.deleteMany({ where: { id: vendorId } });
    await prisma.user.deleteMany({ where: { id: owner } });
  });

  it("renews a live key for its owner", async () => {
    const { id } = await key();
    const expiresAt = new Date(Date.now() + 30 * DAY_MS);
    expect((await renew(id, expiresAt)).status).toBe(200);
    expect(
      (await prisma.coworkerApiKey.findUniqueOrThrow({ where: { id } }))
        .expiresAt,
    ).toEqual(expiresAt);
  });

  it("leaves a revoked key revoked", async () => {
    const { id, expiresAt } = await key({ revokedAt: new Date() });
    expect((await renew(id, new Date(Date.now() + 30 * DAY_MS))).status).toBe(
      400,
    );
    expect(
      (await prisma.coworkerApiKey.findUniqueOrThrow({ where: { id } }))
        .expiresAt,
    ).toEqual(expiresAt);
  });

  it("does not renew a key that expires while waiting on its row lock", async () => {
    const expiresAt = new Date(Date.now() + 2_000);
    const { id } = await key({ expiresAt });
    const watch = await client();
    let renewal: ReturnType<typeof renew> | undefined;
    try {
      await prisma.$transaction(async (tx) => {
        const [holder] = await tx.$queryRaw<{ pid: number }[]>`
          SELECT pg_backend_pid() AS pid`;
        await tx.$queryRaw`
          SELECT "id" FROM ${sharedTable("coworker_api_key")}
          WHERE "id" = ${id} FOR UPDATE`;
        renewal = renew(id, new Date(Date.now() + 30 * DAY_MS));
        await waiterOn(watch, holder.pid);
        await watch.query("SELECT pg_sleep_until($1::timestamptz)", [
          expiresAt.toISOString(),
        ]);
      });
    } finally {
      await watch.end();
    }

    expect((await renewal)?.status).toBe(400);
    expect(
      (await prisma.coworkerApiKey.findUniqueOrThrow({ where: { id } }))
        .expiresAt,
    ).toEqual(expiresAt);
  }, 15_000);
});
