import { beforeEach, describe, expect, it, vi } from "vitest";

import { OpenAPIHonoWithAuth } from "@/lib/hono";
import mountPatchCoworker from "./patch";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});
vi.mock("../coworker-management-access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../coworker-management-access")>()),
  requireCoworkerManagementAccess: vi.fn(async () => ({ role: "admin" })),
}));
vi.mock("@/helpers/coworker", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/coworker")>()),
  mapCoworker: (coworker: unknown) => coworker,
}));

const { tx } = vi.hoisted(() => ({
  tx: {
    $queryRaw: vi.fn(async () => []),
    coworker: { findFirst: vi.fn(), updateMany: vi.fn() },
    coworkerApiKey: { updateMany: vi.fn() },
  },
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    user: { findUnique: vi.fn(async () => ({ id: "user_b" })) },
    $transaction: async (callback: (client: typeof tx) => unknown) =>
      await callback(tx),
  },
}));

function patch(body: Record<string, unknown>) {
  const app = new OpenAPIHonoWithAuth();
  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", {
      actor: "user",
      userId: "admin_1",
      organizationId: null,
      role: "admin",
    });
    return await next();
  });
  mountPatchCoworker(app);
  return app.request("http://localhost/cow_1", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("PATCH /coworkers/{id} chat runtime owner", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tx.coworker.updateMany.mockResolvedValue({ count: 1 });
    tx.coworker.findFirst
      .mockResolvedValueOnce({
        metadata: null,
        chatRuntimeOwnerUserId: "user_a",
      })
      .mockResolvedValueOnce({ id: "cow_1" });
  });

  it.each([["user_b"], [null]])(
    "revokes every chat runtime key when the owner changes to %s",
    async (next) => {
      const response = await patch({ chatRuntimeOwnerUserId: next });
      expect(response.status).toBe(200);
      // The row lock comes before the owner is read.
      expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        tx.coworker.findFirst.mock.invocationCallOrder[0],
      );
      expect(tx.coworkerApiKey.updateMany).toHaveBeenCalledWith({
        where: {
          coworkerId: "cow_1",
          chatRoomId: { not: null },
          revokedAt: null,
        },
        data: { revokedAt: expect.any(Date) },
      });
    },
  );

  it("keeps the keys when the owner stays the same or is not named", async () => {
    expect((await patch({ chatRuntimeOwnerUserId: "user_a" })).status).toBe(
      200,
    );
    tx.coworker.findFirst
      .mockResolvedValueOnce({
        metadata: null,
        chatRuntimeOwnerUserId: "user_a",
      })
      .mockResolvedValueOnce({ id: "cow_1" });
    expect((await patch({ name: "Renamed" })).status).toBe(200);
    expect(tx.coworkerApiKey.updateMany).not.toHaveBeenCalled();
  });
});
