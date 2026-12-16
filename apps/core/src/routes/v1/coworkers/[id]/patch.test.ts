import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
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
  requireCoworkerManagementAccess: vi.fn(async () => ({
    userId: caller.userId,
    role: caller.role,
  })),
}));
vi.mock("@/helpers/coworker", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/coworker")>()),
  mapManagedCoworker: (coworker: unknown) => coworker,
}));

const { tx, caller, userFindUnique } = vi.hoisted(() => ({
  userFindUnique: vi.fn(async () => ({ id: "user_b" })),
  caller: { userId: "admin_1", role: "admin" },
  tx: {
    $queryRaw: vi.fn(async () => []),
    coworker: { findFirst: vi.fn(), updateMany: vi.fn() },
    coworkerApiKey: { updateMany: vi.fn() },
  },
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    user: { findUnique: userFindUnique },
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
      userId: caller.userId,
      organizationId: null,
      role: caller.role,
    });
    return await next();
  });
  app.onError(errorHandler);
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
    tx.coworker.findFirst.mockReset();
    caller.userId = "admin_1";
    caller.role = "admin";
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

describe("PATCH /coworkers/{id} by a Vendor manager who is not a platform admin", () => {
  const chatOnly = {
    metadata: null,
    baseURL: null,
    capabilities: ["chat"],
  };
  function existing(fields: Record<string, unknown>) {
    tx.coworker.findFirst
      .mockResolvedValueOnce({ ...chatOnly, ...fields })
      .mockResolvedValueOnce({ id: "cow_1" });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    tx.coworker.findFirst.mockReset();
    caller.userId = "manager";
    caller.role = "user";
    tx.coworker.updateMany.mockResolvedValue({ count: 1 });
  });

  it.each([
    ["themselves", null, "manager"],
    ["another user", null, "user_b"],
    ["over another owner", "user_b", "manager"],
    ["nobody", "manager", null],
  ])(
    "refuses a runtime owner change to %s before any read or user lookup",
    async (_name, current, next) => {
      existing({ chatRuntimeOwnerUserId: current });
      const response = await patch({ chatRuntimeOwnerUserId: next });
      expect(response.status).toBe(403);
      expect(tx.coworker.findFirst).not.toHaveBeenCalled();
      expect(userFindUnique).not.toHaveBeenCalled();
      expect(tx.coworker.updateMany).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      "a provider URL",
      { chatRuntimeOwnerUserId: "manager" },
      { baseURL: "https://provider.example/v1" },
    ],
    [
      "another capability",
      { chatRuntimeOwnerUserId: "manager" },
      { capabilities: ["chat", "tasks"] },
    ],
    [
      "no capability",
      { chatRuntimeOwnerUserId: "manager" },
      { capabilities: [] },
    ],
  ])("refuses %s on a runtime Coworker", async (_name, current, body) => {
    existing(current);
    const response = await patch(body);
    expect(response.status).toBe(403);
    expect((await response.json()).message).toContain("chat only");
    expect(tx.coworker.updateMany).not.toHaveBeenCalled();
    expect(tx.coworkerApiKey.updateMany).not.toHaveBeenCalled();
  });

  it("refuses priority before any read", async () => {
    const response = await patch({ priority: 5 });
    expect(response.status).toBe(403);
    expect(tx.coworker.findFirst).not.toHaveBeenCalled();
  });

  it("edits the display fields of a runtime Coworker", async () => {
    existing({ chatRuntimeOwnerUserId: "manager" });
    const response = await patch({
      name: "Renamed",
      description: "Answers in #lab",
      capabilities: ["chat"],
      baseURL: null,
    });
    expect(response.status).toBe(200);
  });

  it("renames a runtime Coworker a platform admin gave Task capability", async () => {
    existing({
      chatRuntimeOwnerUserId: "manager",
      capabilities: ["chat", "tasks"],
    });
    expect((await patch({ name: "Renamed" })).status).toBe(200);
  });

  it("still sets a provider URL on a Coworker without a runtime owner", async () => {
    existing({ chatRuntimeOwnerUserId: null, capabilities: [] });
    const response = await patch({
      baseURL: "https://provider.example/v1",
      capabilities: ["chat", "tasks"],
    });
    expect(response.status).toBe(200);
  });
});
