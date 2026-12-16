import { beforeEach, describe, expect, it, vi } from "vitest";

import { selfServiceCoworkerWhere } from "@/helpers/coworker";
import { OpenAPIHonoWithAuth } from "@/lib/hono";

import mountDeleteCoworkerApiKey from "./delete";
import mountGetCoworkerApiKeys from "./get";
import mountPatchCoworkerApiKey from "./patch";
import mountPostCoworkerApiKey from "./post";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const {
  userFindUniqueMock,
  coworkerFindFirstMock,
  vendorMemberFindFirstMock,
  coworkerAssignmentFindFirstMock,
  coworkerApiKeyFindManyMock,
  prismaTransactionMock,
} = vi.hoisted(() => ({
  userFindUniqueMock: vi.fn(),
  coworkerFindFirstMock: vi.fn(),
  vendorMemberFindFirstMock: vi.fn(),
  coworkerAssignmentFindFirstMock: vi.fn(),
  coworkerApiKeyFindManyMock: vi.fn(),
  prismaTransactionMock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    user: {
      findUnique: userFindUniqueMock,
    },
    coworker: {
      findFirst: coworkerFindFirstMock,
    },
    vendorMember: {
      findFirst: vendorMemberFindFirstMock,
    },
    coworkerAssignment: {
      findFirst: coworkerAssignmentFindFirstMock,
    },
    coworkerApiKey: {
      findMany: coworkerApiKeyFindManyMock,
    },
    $transaction: prismaTransactionMock,
  },
}));

interface TransactionMock {
  $executeRaw?: ReturnType<typeof vi.fn>;
  $queryRaw?: ReturnType<typeof vi.fn>;
  chatRoom?: { findFirst: ReturnType<typeof vi.fn> };
  coworker: {
    updateMany: ReturnType<typeof vi.fn>;
    findFirst?: ReturnType<typeof vi.fn>;
  };
  coworkerApiKey: {
    create: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
    findFirst: ReturnType<typeof vi.fn>;
  };
}

function createApiKeyRecord(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: "cokey_123",
    coworkerId: "cow_123",
    name: "Primary key",
    keyStart: "coworker_abcdefgh",
    expiresAt: null,
    revokedAt: null,
    lastUsedAt: null,
    chatRoomId: null,
    createdAt: new Date("2026-02-20T10:00:00.000Z"),
    updatedAt: new Date("2026-02-20T10:00:00.000Z"),
    ...overrides,
  };
}

function createApp(userId = "owner_123", role = "user") {
  const app = new OpenAPIHonoWithAuth();

  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", {
      actor: "user",
      userId,
      organizationId: null,
      role,
    });
    c.set("networkScope", { network: "mainnet" } as never);
    return await next();
  });

  mountGetCoworkerApiKeys(app);
  mountPostCoworkerApiKey(app);
  mountPatchCoworkerApiKey(app);
  mountDeleteCoworkerApiKey(app);

  return app;
}

function mockTransaction(tx: TransactionMock) {
  prismaTransactionMock.mockImplementation(async (callback) => {
    return await callback(tx);
  });
}

const vendorId = "01960001-0001-7001-8001-000000000001";
const DAY_MS = 24 * 60 * 60 * 1000;
const inDays = (days: number) =>
  new Date(Date.now() + days * DAY_MS).toISOString();

function mockAssignedDeveloperAccess() {
  coworkerFindFirstMock.mockResolvedValue({
    id: "cow_123",
    vendorId,
  });
  vendorMemberFindFirstMock.mockResolvedValue(null);
  coworkerAssignmentFindFirstMock.mockResolvedValue({ id: "assign_1" });
}

describe("coworker API key protected endpoints", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    userFindUniqueMock.mockResolvedValue({
      role: "user",
    });
    mockAssignedDeveloperAccess();
  });

  it("creates a key and only returns creation fields", async () => {
    const tx: TransactionMock = {
      coworker: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findFirst: vi.fn().mockResolvedValue(null),
      },
      coworkerApiKey: {
        create: vi.fn().mockResolvedValue(createApiKeyRecord()),
        updateMany: vi.fn(),
        findFirst: vi.fn(),
      },
    };
    mockTransaction(tx);

    const app = createApp();
    const response = await app.request("http://localhost/cow_123/api-keys", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Primary key",
      }),
    });

    expect(response.status).toBe(201);

    const body = await response.json();
    expect(body.data.id).toBe("cokey_123");
    expect(body.data.token).toEqual(expect.stringMatching(/^coworker_/));
    expect(body.data.name).toBe("Primary key");
    expect(body.data.expiresAt).toBeNull();
    expect(body.data.coworkerId).toBeUndefined();
    expect(body.data.keyStart).toBeUndefined();
    expect(body.data.keyHash).toBeUndefined();
    expect(body.data.revokedAt).toBeUndefined();
    expect(body.data.createdAt).toBeUndefined();
    expect(body.data.updatedAt).toBeUndefined();
    expect(tx.coworker.updateMany).toHaveBeenCalledWith({
      where: {
        id: "cow_123",
        archivedAt: null,
      },
      data: {
        updatedAt: expect.any(Date),
      },
    });
    expect(tx.coworkerApiKey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          keyHash: expect.any(String),
          keyStart: expect.any(String),
        }),
      }),
    );
  });

  it("creates a chat runtime key for the Coworker's owner in the Room, revoking the last one", async () => {
    const roomId = "01960001-0001-7001-8001-0000000000a1";
    const tx: TransactionMock = {
      chatRoom: { findFirst: vi.fn().mockResolvedValue({ id: roomId }) },
      coworker: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      coworkerApiKey: {
        create: vi
          .fn()
          .mockResolvedValue(
            createApiKeyRecord({ chatRoomId: roomId, expiresAt: new Date() }),
          ),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findFirst: vi.fn(),
      },
    };
    mockTransaction(tx);

    const response = await createApp().request(
      "http://localhost/cow_123/api-keys",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatRoomId: roomId,
          expiresAt: inDays(365),
        }),
      },
    );

    expect(response.status).toBe(201);
    expect((await response.json()).data.chatRoomId).toBe(roomId);
    expect(tx.chatRoom?.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userMembers: { some: { userId: "owner_123" } },
          coworkerMembers: {
            some: {
              coworkerId: "cow_123",
              coworker: { chatRuntimeOwnerUserId: "owner_123" },
            },
          },
        }),
      }),
    );
    expect(tx.coworkerApiKey.updateMany).toHaveBeenCalledWith({
      where: {
        coworkerId: "cow_123",
        chatRoomId: roomId,
        network: "mainnet",
        revokedAt: null,
      },
      data: { revokedAt: expect.any(Date) },
    });
    expect(tx.coworkerApiKey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          chatRoomId: roomId,
          network: "mainnet",
        }),
      }),
    );
  });

  it("refuses a chat runtime key to anyone but the owner in the Room", async () => {
    const tx: TransactionMock = {
      chatRoom: { findFirst: vi.fn().mockResolvedValue(null) },
      coworker: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      coworkerApiKey: {
        create: vi.fn(),
        updateMany: vi.fn(),
        findFirst: vi.fn(),
      },
    };
    mockTransaction(tx);

    const response = await createApp().request(
      "http://localhost/cow_123/api-keys",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatRoomId: "01960001-0001-7001-8001-0000000000a1",
          expiresAt: inDays(365),
        }),
      },
    );

    expect(response.status).toBe(400);
    expect(tx.coworkerApiKey.create).not.toHaveBeenCalled();
    expect(tx.coworkerApiKey.updateMany).not.toHaveBeenCalled();
  });

  it("refuses a chat runtime key that lives longer than 365 days", async () => {
    const response = await createApp().request(
      "http://localhost/cow_123/api-keys",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatRoomId: "01960001-0001-7001-8001-0000000000a1",
          expiresAt: inDays(366),
        }),
      },
    );
    expect(response.status).toBe(422);
    expect(await response.text()).toContain("365 days");
    expect(prismaTransactionMock).not.toHaveBeenCalled();
  });

  it.each([
    ["a Vendor manager", "user", 403],
    ["a platform admin", "admin", 201],
  ])(
    "gives %s any other key for a runtime Coworker: %s",
    async (_name, role, status) => {
      const tx: TransactionMock = {
        coworker: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          findFirst: vi.fn().mockResolvedValue({ id: "cow_123" }),
        },
        coworkerApiKey: {
          create: vi.fn().mockResolvedValue(createApiKeyRecord()),
          updateMany: vi.fn(),
          findFirst: vi.fn(),
        },
      };
      mockTransaction(tx);
      userFindUniqueMock.mockResolvedValue({ role });
      const response = await createApp("owner_123", role).request(
        "http://localhost/cow_123/api-keys",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Task key" }),
        },
      );
      expect(response.status).toBe(status);
      if (role === "user") {
        expect(tx.coworker.findFirst).toHaveBeenCalledWith({
          // Only a self-service Coworker: an admin-configured one keeps ordinary keys.
          where: { id: "cow_123", ...selfServiceCoworkerWhere },
          select: { id: true },
        });
        expect(tx.coworkerApiKey.create).not.toHaveBeenCalled();
      }
    },
  );

  const created = new Date(Date.now() - 10 * DAY_MS);
  const chatKey = (overrides: Record<string, unknown> = {}) => ({
    createdAt: created,
    expiresAt: new Date(Date.now() + DAY_MS),
    revokedAt: null,
    coworker: { chatRuntimeOwnerUserId: "owner_123" },
    ...overrides,
  });

  it.each([
    ["renews for its owner", chatKey(), "owner_123", inDays(300), 200],
    [
      "refuses a date past 365 days from creation",
      chatKey(),
      "owner_123",
      new Date(created.getTime() + 366 * DAY_MS).toISOString(),
      400,
    ],
    [
      "refuses an expired key",
      chatKey({ expiresAt: new Date(Date.now() - DAY_MS) }),
      "owner_123",
      inDays(30),
      400,
    ],
    [
      "refuses a revoked key",
      chatKey({ revokedAt: new Date() }),
      "owner_123",
      inDays(30),
      400,
    ],
    ["refuses no expiry", chatKey(), "owner_123", null, 400],
    ["refuses another manager", chatKey(), "manager_456", inDays(30), 403],
    ["allows a Task key past 365 days", null, "owner_123", inDays(400), 200],
  ])(
    "chat runtime key renewal %s",
    async (_name, existing, userId, expiresAt, status) => {
      const tx: TransactionMock = {
        $executeRaw: vi.fn().mockResolvedValue(1),
        $queryRaw: vi.fn().mockResolvedValue([{ id: "cokey_123" }]),
        coworker: { updateMany: vi.fn() },
        coworkerApiKey: {
          create: vi.fn(),
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          findFirst: vi
            .fn()
            .mockResolvedValueOnce(existing)
            .mockResolvedValueOnce(createApiKeyRecord()),
        },
      };
      mockTransaction(tx);
      const response = await createApp(userId).request(
        "http://localhost/cow_123/api-keys/cokey_123",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ expiresAt }),
        },
      );
      expect(response.status).toBe(status);
      expect(tx.coworkerApiKey.findFirst.mock.calls[0][0]).toEqual({
        where: {
          id: "cokey_123",
          coworkerId: "cow_123",
          chatRoomId: { not: null },
        },
        select: {
          createdAt: true,
          expiresAt: true,
          revokedAt: true,
          coworker: { select: { chatRuntimeOwnerUserId: true } },
        },
      });
      if (status !== 200) {
        expect(tx.coworkerApiKey.updateMany).not.toHaveBeenCalled();
      }
    },
  );

  it.each([
    ["renews when the key is still live at the write", 1, 200],
    ["refuses when it expired or was revoked before the write", 0, 400],
  ])("chat runtime key renewal %s", async (_name, written, status) => {
    const tx: TransactionMock = {
      $executeRaw: vi.fn().mockResolvedValue(written),
      $queryRaw: vi.fn().mockResolvedValue([{ id: "cokey_123" }]),
      coworker: { updateMany: vi.fn() },
      coworkerApiKey: {
        create: vi.fn(),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findFirst: vi
          .fn()
          .mockResolvedValueOnce(chatKey())
          .mockResolvedValueOnce(createApiKeyRecord()),
      },
    };
    mockTransaction(tx);
    const response = await createApp("owner_123").request(
      "http://localhost/cow_123/api-keys/cokey_123",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expiresAt: inDays(30) }),
      },
    );
    expect(response.status).toBe(status);
    // The write itself holds the key live, unrevoked and owned, on the database clock.
    const sql = tx.$executeRaw!.mock.calls[0]![0].join("?");
    expect(sql).toContain('"revokedAt" IS NULL');
    expect(sql).toContain(
      "\"expiresAt\" > (clock_timestamp() AT TIME ZONE 'UTC')",
    );
    expect(sql).toContain('"chatRuntimeOwnerUserId" = ?');
    expect(tx.$executeRaw!.mock.calls[0]).toContain("owner_123");
    // Only the name goes through the ordinary update.
    for (const [args] of tx.coworkerApiKey.updateMany.mock.calls) {
      expect(args.data.expiresAt).toBeUndefined();
    }
  });

  it("lists keys without exposing keyHash", async () => {
    coworkerApiKeyFindManyMock.mockResolvedValue([createApiKeyRecord()]);
    const app = createApp();

    const response = await app.request("http://localhost/cow_123/api-keys");
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(body.data[0].keyHash).toBeUndefined();
    expect(body.data[0].keyStart).toBe("coworker_abcdefgh");
  });

  it("updates key metadata", async () => {
    const tx: TransactionMock = {
      coworker: {
        updateMany: vi.fn(),
      },
      coworkerApiKey: {
        create: vi.fn(),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findFirst: vi
          .fn()
          .mockResolvedValue(
            createApiKeyRecord({ name: "Updated key", expiresAt: null }),
          ),
      },
    };
    mockTransaction(tx);

    const app = createApp();
    const response = await app.request(
      "http://localhost/cow_123/api-keys/cokey_123",
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "Updated key",
        }),
      },
    );

    expect(response.status).toBe(200);
    expect(tx.coworkerApiKey.updateMany).toHaveBeenCalledWith({
      where: {
        id: "cokey_123",
        coworkerId: "cow_123",
        coworker: {
          archivedAt: null,
        },
      },
      data: {
        name: "Updated key",
        expiresAt: undefined,
      },
    });
  });

  it("soft-revokes a key and supports idempotent delete", async () => {
    const firstTx: TransactionMock = {
      coworker: {
        updateMany: vi.fn(),
      },
      coworkerApiKey: {
        create: vi.fn(),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findFirst: vi
          .fn()
          .mockResolvedValue(
            createApiKeyRecord({ revokedAt: new Date("2026-02-20T11:00:00Z") }),
          ),
      },
    };
    mockTransaction(firstTx);

    const app = createApp();
    const firstResponse = await app.request(
      "http://localhost/cow_123/api-keys/cokey_123",
      {
        method: "DELETE",
      },
    );
    expect(firstResponse.status).toBe(200);
    expect(firstTx.coworkerApiKey.updateMany).toHaveBeenCalledWith({
      where: {
        id: "cokey_123",
        coworkerId: "cow_123",
        revokedAt: null,
        coworker: {
          archivedAt: null,
        },
      },
      data: {
        revokedAt: expect.any(Date),
      },
    });

    const secondTx: TransactionMock = {
      coworker: {
        updateMany: vi.fn(),
      },
      coworkerApiKey: {
        create: vi.fn(),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        findFirst: vi
          .fn()
          .mockResolvedValue(
            createApiKeyRecord({ revokedAt: new Date("2026-02-20T11:00:00Z") }),
          ),
      },
    };
    mockTransaction(secondTx);

    const secondResponse = await app.request(
      "http://localhost/cow_123/api-keys/cokey_123",
      {
        method: "DELETE",
      },
    );
    expect(secondResponse.status).toBe(200);
    expect(secondTx.coworkerApiKey.updateMany).toHaveBeenCalledWith({
      where: {
        id: "cokey_123",
        coworkerId: "cow_123",
        revokedAt: null,
        coworker: {
          archivedAt: null,
        },
      },
      data: {
        revokedAt: expect.any(Date),
      },
    });
    expect(secondTx.coworkerApiKey.findFirst).toHaveBeenCalledWith({
      where: {
        id: "cokey_123",
        coworkerId: "cow_123",
        coworker: {
          archivedAt: null,
        },
      },
      select: {
        id: true,
        coworkerId: true,
        name: true,
        keyStart: true,
        expiresAt: true,
        revokedAt: true,
        lastUsedAt: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  });

  it("allows platform admin to create an API key for any coworker", async () => {
    coworkerFindFirstMock.mockResolvedValue({
      id: "cow_123",
      vendorId,
    });

    const tx: TransactionMock = {
      coworker: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      coworkerApiKey: {
        create: vi.fn().mockResolvedValue(createApiKeyRecord()),
        updateMany: vi.fn(),
        findFirst: vi.fn(),
      },
    };
    mockTransaction(tx);

    const app = createApp("admin_123", "admin");
    const response = await app.request("http://localhost/cow_123/api-keys", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Admin managed key",
      }),
    });

    expect(response.status).toBe(201);
    expect(coworkerFindFirstMock).not.toHaveBeenCalled();
    expect(tx.coworkerApiKey.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          coworkerId: "cow_123",
          name: "Admin managed key",
        }),
      }),
    );
  });

  it.each([
    { method: "GET", path: "/cow_123/api-keys" },
    {
      method: "POST",
      path: "/cow_123/api-keys",
      body: {
        name: "Primary key",
      },
    },
    {
      method: "PATCH",
      path: "/cow_123/api-keys/cokey_123",
      body: {
        name: "Updated key",
      },
    },
    { method: "DELETE", path: "/cow_123/api-keys/cokey_123" },
  ])(
    "returns 403 when user lacks membership access and calls $method $path",
    async ({ method, path, body }) => {
      coworkerFindFirstMock.mockResolvedValue({
        id: "cow_123",
        vendorId,
      });
      vendorMemberFindFirstMock.mockResolvedValue(null);
      coworkerAssignmentFindFirstMock.mockResolvedValue(null);

      const app = createApp("user_999");

      const response = await app.request(`http://localhost${path}`, {
        method,
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });

      expect(response.status).toBe(403);
    },
  );
});
