import { beforeEach, describe, expect, it, vi } from "vitest";

import { coworkerInclude } from "@/helpers/coworker";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";
import { testVendor } from "@/test-fixtures/vendor";
import { buildRuntimeCoworkerVisibilityWhere } from "../self-service";
import mountGetCoworkerById from "./get";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const { coworkerFindFirstMock } = vi.hoisted(() => ({
  coworkerFindFirstMock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    coworker: {
      findFirst: coworkerFindFirstMock,
    },
  },
}));

const coworkerAuth: AuthenticationContext = {
  actor: "coworker",
  coworkerId: "cow_456",
  vendorId: testVendor.id,
};

function createApp(
  authContext: AuthenticationContext = {
    actor: "user",
    userId: "user_123",
    organizationId: null,
    role: "user",
  },
) {
  const app = new OpenAPIHonoWithAuth();

  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", authContext);
    return await next();
  });

  mountGetCoworkerById(app);
  return app;
}

describe("GET /coworkers/{id}", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 404 when coworker is missing", async () => {
    coworkerFindFirstMock.mockResolvedValue(null);
    const app = createApp();

    const response = await app.request("http://localhost/cow_123");
    expect(response.status).toBe(404);
    expect(coworkerFindFirstMock).toHaveBeenCalledWith({
      where: {
        id: "cow_123",
        AND: [
          buildRuntimeCoworkerVisibilityWhere({
            actor: "user",
            userId: "user_123",
            organizationId: null,
            role: "user",
          }),
        ],
      },
      include: coworkerInclude,
    });
  });

  it("returns isWhitelisted field in response", async () => {
    coworkerFindFirstMock.mockResolvedValue({
      id: "cow_123",
      createdAt: new Date("2026-02-25T10:00:00.000Z"),
      updatedAt: new Date("2026-02-25T10:00:00.000Z"),
      archivedAt: null,
      isWhitelisted: true,
      priority: 10,
      capabilities: ["chat"],
      slug: "ops-agent",
      name: "Ops Agent",
      baseURL: null,
      vendor: testVendor,
    });

    const app = createApp();
    const response = await app.request("http://localhost/cow_123");
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.isWhitelisted).toBe(true);
    expect(body.data.priority).toBe(10);
    expect(body.data.capabilities).toEqual(["chat"]);
    expect(body.data.baseURL).toBeNull();
  });

  it.each([
    [
      "names the runtime owner only on an owned read",
      "?scope=owned",
      "owner_1",
    ],
    ["hides the runtime owner on a plain read", "", undefined],
  ])("%s", async (_name, query, owner) => {
    coworkerFindFirstMock.mockResolvedValue({
      id: "cow_123",
      createdAt: new Date("2026-02-25T10:00:00.000Z"),
      updatedAt: new Date("2026-02-25T10:00:00.000Z"),
      archivedAt: null,
      isWhitelisted: false,
      priority: 0,
      capabilities: ["chat"],
      slug: "ops-agent",
      name: "Ops Agent",
      baseURL: null,
      chatRuntimeOwnerUserId: "owner_1",
      vendor: testVendor,
    });
    const response = await createApp().request(
      `http://localhost/cow_123${query}`,
    );
    expect(response.status).toBe(200);
    expect((await response.json()).data.chatRuntimeOwnerUserId).toBe(owner);
  });

  it("returns archived coworker when it exists", async () => {
    coworkerFindFirstMock.mockResolvedValue({
      id: "cow_123",
      createdAt: new Date("2026-02-25T10:00:00.000Z"),
      updatedAt: new Date("2026-02-25T10:00:00.000Z"),
      archivedAt: new Date("2026-02-25T11:00:00.000Z"),
      isWhitelisted: true,
      priority: 0,
      capabilities: ["chat", "tasks"],
      slug: "ops-agent",
      name: "Ops Agent",
      baseURL: "https://responses.example.com/v1",
      vendor: testVendor,
    });

    const app = createApp();
    const response = await app.request("http://localhost/cow_123");
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.archivedAt).toBe("2026-02-25T11:00:00.000Z");
    expect(body.data.capabilities).toEqual(["chat", "tasks"]);
    expect(body.data.baseURL).toBe("https://responses.example.com/v1");
  });

  it("allows authenticated coworker API keys (same as session users)", async () => {
    coworkerFindFirstMock.mockResolvedValue({
      id: "cow_123",
      createdAt: new Date("2026-02-25T10:00:00.000Z"),
      updatedAt: new Date("2026-02-25T10:00:00.000Z"),
      archivedAt: null,
      isWhitelisted: true,
      priority: 10,
      capabilities: ["chat"],
      slug: "ops-agent",
      name: "Ops Agent",
      baseURL: null,
      vendor: testVendor,
    });

    const app = createApp(coworkerAuth);
    const response = await app.request("http://localhost/cow_123");

    expect(response.status).toBe(200);
    expect(coworkerFindFirstMock).toHaveBeenCalledWith({
      where: {
        id: "cow_123",
        AND: [buildRuntimeCoworkerVisibilityWhere(coworkerAuth)],
      },
      include: coworkerInclude,
    });
  });

  it("scopes owned reads to active membership-accessible coworkers", async () => {
    coworkerFindFirstMock.mockResolvedValue({
      id: "cow_123",
      createdAt: new Date("2026-02-25T10:00:00.000Z"),
      updatedAt: new Date("2026-02-25T10:00:00.000Z"),
      archivedAt: null,
      isWhitelisted: true,
      priority: 10,
      capabilities: ["chat"],
      slug: "ops-agent",
      name: "Ops Agent",
      baseURL: null,
      vendor: testVendor,
    });

    const app = createApp();
    const response = await app.request("http://localhost/cow_123?scope=owned");

    expect(response.status).toBe(200);
    expect(coworkerFindFirstMock).toHaveBeenCalledWith({
      where: {
        id: "cow_123",
        archivedAt: null,
        OR: [
          {
            vendor: {
              vendorMembers: {
                some: {
                  userId: "user_123",
                  role: "admin",
                },
              },
            },
          },
          {
            assignments: {
              some: {
                userId: "user_123",
              },
            },
          },
        ],
      },
      include: coworkerInclude,
    });
  });

  it("returns 404 when owned coworker is missing", async () => {
    coworkerFindFirstMock.mockResolvedValue(null);
    const app = createApp();

    const response = await app.request(
      "http://localhost/cow_other?scope=owned",
    );
    expect(response.status).toBe(404);
  });

  it("rejects coworker actors for scope=owned with 403", async () => {
    const app = createApp(coworkerAuth);
    const response = await app.request("http://localhost/cow_123?scope=owned");

    expect(response.status).toBe(403);
    expect(coworkerFindFirstMock).not.toHaveBeenCalled();
  });

  it("rejects invalid scope values with 422", async () => {
    const app = createApp();
    const response = await app.request("http://localhost/cow_123?scope=all");

    expect(response.status).toBe(422);
    expect(coworkerFindFirstMock).not.toHaveBeenCalled();
  });
});
