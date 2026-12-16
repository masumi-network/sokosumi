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

const { tx, caller } = vi.hoisted(() => ({
  caller: { userId: "admin_1", role: "admin" },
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

  it("makes themselves the runtime owner of a chat-only Coworker", async () => {
    existing({ chatRuntimeOwnerUserId: null });
    const response = await patch({ chatRuntimeOwnerUserId: "manager" });
    expect(response.status).toBe(200);
    expect(tx.coworker.updateMany.mock.calls[0][0].data).toEqual({
      chatRuntimeOwnerUserId: "manager",
    });
  });

  it.each([
    [
      "another user",
      { chatRuntimeOwnerUserId: null },
      { chatRuntimeOwnerUserId: "user_b" },
      "yourself",
    ],
    [
      "over another owner",
      { chatRuntimeOwnerUserId: "user_b" },
      { chatRuntimeOwnerUserId: "manager" },
      "another runtime owner",
    ],
    [
      "removing the owner",
      { chatRuntimeOwnerUserId: "manager" },
      { chatRuntimeOwnerUserId: null },
      "platform admins",
    ],
    [
      "on a provider Coworker",
      { chatRuntimeOwnerUserId: null, baseURL: "https://provider.example/v1" },
      { chatRuntimeOwnerUserId: "manager" },
      "chat only",
    ],
    [
      "on a Task Coworker",
      { chatRuntimeOwnerUserId: null, capabilities: ["chat", "tasks"] },
      { chatRuntimeOwnerUserId: "manager" },
      "chat only",
    ],
    [
      "a provider URL later",
      { chatRuntimeOwnerUserId: "manager" },
      { baseURL: "https://provider.example/v1" },
      "chat only",
    ],
    [
      "another capability later",
      { chatRuntimeOwnerUserId: "manager" },
      { capabilities: ["chat", "tasks"] },
      "chat only",
    ],
    [
      "no capability later",
      { chatRuntimeOwnerUserId: "manager" },
      { capabilities: [] },
      "chat only",
    ],
    [
      "a URL with the owner at once",
      { chatRuntimeOwnerUserId: null },
      {
        chatRuntimeOwnerUserId: "manager",
        baseURL: "https://provider.example/v1",
      },
      "chat only",
    ],
  ])("refuses %s", async (_name, current, body, message) => {
    existing(current);
    const response = await patch(body);
    expect(response.status).toBe(403);
    expect((await response.json()).message).toContain(message);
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
