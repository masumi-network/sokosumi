import { beforeEach, describe, expect, it, vi } from "vitest";
import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";
import mount from "./post";

const mocks = vi.hoisted(() => ({
  vendor: vi.fn(),
  member: vi.fn(),
  existing: vi.fn(),
  create: vi.fn(),
  count: vi.fn(),
  lock: vi.fn(),
  user: vi.fn(),
}));
vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});
vi.mock("@/helpers/coworker", () => ({
  coworkerInclude: {},
  mapManagedCoworker: (value: object) => value,
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    user: { findUnique: mocks.user },
    $transaction: async (callback: (tx: object) => Promise<object>) =>
      callback({
        $queryRaw: mocks.lock,
        vendor: { findUnique: mocks.vendor },
        vendorMember: { findFirst: mocks.member },
        coworker: {
          findUnique: mocks.existing,
          create: mocks.create,
          count: mocks.count,
        },
      }),
  },
}));

const user = {
  actor: "user",
  userId: "participant",
  organizationId: null,
  role: "user",
} as const;
const vendorId = "01960001-0001-7001-8001-000000000001";
function request(actor: AuthenticationContext = user, fields: object = {}) {
  const app = new OpenAPIHonoWithAuth();
  app.use("*", async (c, next) => {
    c.set("requestId", "self-service-test");
    c.set("isAuthenticated", true);
    c.set("authContext", actor);
    await next();
  });
  app.onError(errorHandler);
  mount(app);
  return app.request("http://localhost/", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      vendorId,
      name: "Participant demo",
      ...fields,
    }),
  });
}

describe("private Coworker creation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.vendor.mockResolvedValue({ id: vendorId });
    mocks.member.mockResolvedValue({ id: "vendor-admin" });
    mocks.existing.mockResolvedValue(null);
    mocks.count.mockResolvedValue(0);
    mocks.lock.mockResolvedValue([{ id: "participant" }]);
    mocks.user.mockResolvedValue({ id: "user_b" });
    mocks.create.mockImplementation(async ({ data }) => ({
      id: "coworker",
      ...data,
    }));
  });

  it("creates a chat-only Coworker owned by a Vendor admin who is not a platform admin", async () => {
    const response = await request();
    expect(response.status).toBe(201);
    // The owner's User row, then the Vendor row: account deletion's order.
    expect(mocks.lock).toHaveBeenCalledTimes(2);
    expect(mocks.lock.mock.calls[0][0].join("")).toContain("FOR KEY SHARE");
    expect(mocks.lock.mock.calls[0]).toContain("participant");
    expect(mocks.lock.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.member.mock.invocationCallOrder[0],
    );
    expect(mocks.lock.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.count.mock.invocationCallOrder[0],
    );
    expect(mocks.member.mock.calls[0][0].where).toEqual({
      vendorId,
      userId: "participant",
      role: "admin",
    });
    expect(mocks.count.mock.calls[0][0].where).toEqual({
      vendorId,
      archivedAt: null,
      chatRuntimeOwnerUserId: { not: null },
    });
    const { data } = mocks.create.mock.calls[0][0];
    expect(data).toMatchObject({
      vendorId,
      isWhitelisted: false,
      capabilities: ["chat"],
      baseURL: null,
      priority: 0,
      chatRuntimeOwnerUserId: "participant",
    });
  });

  it.each([
    [{ capabilities: ["chat"] }],
    [{ capabilities: [] }],
    [{ chatRuntimeOwnerUserId: "participant" }],
  ])("accepts %j from a Vendor admin", async (fields) => {
    expect((await request(user, fields)).status).toBe(201);
    expect(mocks.create.mock.calls[0][0].data).toMatchObject({
      capabilities: ["chat"],
      chatRuntimeOwnerUserId: "participant",
    });
  });

  it.each([
    [{ priority: 0 }, "priority"],
    [{ baseURL: "https://provider.example/v1" }, "chat only"],
    [{ capabilities: ["tasks"] }, "chat only"],
    [{ capabilities: ["chat", "tasks"] }, "chat only"],
    [{ chatRuntimeOwnerUserId: "user_b" }, "yourself"],
  ])(
    "refuses %j from anyone but a platform admin before the Vendor lock",
    async (fields, message) => {
      const response = await request(user, fields);
      expect(response.status).toBe(403);
      expect((await response.json()).message).toContain(message);
      expect(mocks.lock).not.toHaveBeenCalled();
      expect(mocks.create).not.toHaveBeenCalled();
    },
  );

  it("rejects listing fields", async () => {
    expect((await request(user, { isWhitelisted: true })).status).toBe(422);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("rejects foreign Vendor users and developer memberships", async () => {
    mocks.member.mockResolvedValue(null);
    const response = await request();
    expect(response.status).toBe(403);
    expect((await response.json()).message).toContain("admin of this Vendor");
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("stops at 3 active runtime Coworkers per Vendor", async () => {
    mocks.count.mockResolvedValue(3);
    const response = await request();
    expect(response.status).toBe(409);
    expect((await response.json()).message).toContain("at most 3");
    expect(mocks.create).not.toHaveBeenCalled();
    mocks.count.mockResolvedValue(2);
    expect((await request()).status).toBe(201);
  });

  it("stops at 10 Coworkers per Vendor, archived included", async () => {
    const total = (count: number) =>
      mocks.count.mockImplementation(async ({ where }) =>
        "archivedAt" in where ? 0 : count,
      );
    total(10);
    const response = await request();
    expect(response.status).toBe(409);
    expect((await response.json()).message).toContain("at most 10");
    expect(mocks.count).toHaveBeenCalledWith({ where: { vendorId } });
    expect(mocks.create).not.toHaveBeenCalled();
    total(9);
    expect((await request()).status).toBe(201);
  });

  it("rejects runtime actors", async () => {
    expect(
      (await request({ actor: "coworker", coworkerId: "coworker", vendorId }))
        .status,
    ).toBe(403);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("lets a platform admin set every field, any owner, with no Vendor role or cap", async () => {
    mocks.member.mockResolvedValue(null);
    mocks.count.mockResolvedValue(99);
    const response = await request(
      { ...user, role: "admin" },
      {
        priority: 4,
        capabilities: ["tasks", "chat"],
        baseURL: "https://provider.example/v1",
        chatRuntimeOwnerUserId: "user_b",
      },
    );
    expect(response.status).toBe(201);
    expect(mocks.lock).toHaveBeenCalledTimes(2); // owner User, then Vendor
    expect(mocks.member).not.toHaveBeenCalled();
    expect(mocks.count).not.toHaveBeenCalled();
    expect(mocks.create.mock.calls[0][0].data).toMatchObject({
      vendorId,
      isWhitelisted: false,
      priority: 4,
      capabilities: ["chat", "tasks"],
      chatRuntimeOwnerUserId: "user_b",
    });
  });

  it("creates a provider Coworker for a platform admin who names no owner", async () => {
    expect((await request({ ...user, role: "admin" })).status).toBe(201);
    expect(mocks.create.mock.calls[0][0].data).toMatchObject({
      capabilities: [],
      chatRuntimeOwnerUserId: null,
    });
  });

  it("refuses an owner who is no user", async () => {
    mocks.user.mockResolvedValue(null);
    const response = await request(
      { ...user, role: "admin" },
      { chatRuntimeOwnerUserId: "ghost" },
    );
    expect(response.status).toBe(400);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("preserves slug conflicts without creating a second Coworker", async () => {
    mocks.existing.mockResolvedValue({ id: "existing" });
    expect((await request({ ...user, role: "admin" })).status).toBe(409);
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
