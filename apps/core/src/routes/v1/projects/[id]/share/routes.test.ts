import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";
import type { WorkspaceVariables } from "@/middleware/workspace";
import { TEST_VENDOR_ID } from "@/test-fixtures/vendor.js";

import mountProjectShareRoutes from "./routes.js";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const {
  projectFindFirstMock,
  shareFindUniqueMock,
  shareFindUniqueOrThrowMock,
  executeRawMock,
  shareDeleteManyMock,
} = vi.hoisted(() => ({
  projectFindFirstMock: vi.fn(),
  shareFindUniqueMock: vi.fn(),
  shareFindUniqueOrThrowMock: vi.fn(),
  executeRawMock: vi.fn(),
  shareDeleteManyMock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    $executeRaw: executeRawMock,
    project: { findFirst: projectFindFirstMock },
    publicShare: {
      findUnique: shareFindUniqueMock,
      findUniqueOrThrow: shareFindUniqueOrThrowMock,
      deleteMany: shareDeleteManyMock,
    },
  },
}));

const USER_AUTH_CONTEXT: AuthenticationContext = {
  actor: "user",
  userId: "user_123",
  organizationId: null,
  role: "user",
};

const COWORKER_AUTH_CONTEXT: AuthenticationContext = {
  actor: "coworker",
  coworkerId: "coworker_123",
  vendorId: TEST_VENDOR_ID,
};

const WORKSPACE_ID = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const SHARE = {
  id: "share_1",
  jobId: null,
  taskId: null,
  projectId: PROJECT_ID,
  token: "token_1",
  allowSearchIndexing: false,
  createdAt: new Date("2026-11-29T10:00:00.000Z"),
  updatedAt: new Date("2026-11-29T10:00:00.000Z"),
};

function request(
  method: "GET" | "PUT" | "DELETE",
  authContext: AuthenticationContext = USER_AUTH_CONTEXT,
) {
  const app = new OpenAPIHonoWithAuth();
  app.use("*", async (c, next) => {
    c.set("requestId", "req_123");
    c.set("isAuthenticated", true);
    c.set("authContext", authContext);
    c.set("workspaceContext", {
      workspaceId: WORKSPACE_ID,
      userId: "user_123",
      organizationId: null,
    } satisfies WorkspaceVariables["workspaceContext"]);
    return await next();
  });
  mountProjectShareRoutes(app);
  return app.request(`http://localhost/${PROJECT_ID}/share`, { method });
}

beforeEach(() => {
  vi.clearAllMocks();
  projectFindFirstMock.mockResolvedValue({ id: PROJECT_ID });
  shareFindUniqueMock.mockResolvedValue(null);
  executeRawMock.mockResolvedValue(1);
  shareFindUniqueOrThrowMock.mockResolvedValue(SHARE);
  shareDeleteManyMock.mockResolvedValue({ count: 1 });
});

describe("Project client progress link", () => {
  it("reads null before a link exists", async () => {
    const res = await request("GET");

    expect(res.status).toBe(200);
    expect((await res.json()).data).toBeNull();
  });

  it("creates a link that search engines may not index, scoped to the Workspace", async () => {
    const res = await request("PUT");

    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({
      projectId: PROJECT_ID,
      token: "token_1",
      allowSearchIndexing: false,
    });
    expect(projectFindFirstMock).toHaveBeenCalledWith({
      where: { id: PROJECT_ID, workspaceId: WORKSPACE_ID },
      select: { id: true },
    });
    // One INSERT … ON CONFLICT ("projectId") DO NOTHING, then the winning
    // row: parallel first creates agree and a sent link keeps its token.
    const [strings, ...values] = executeRawMock.mock.calls[0];
    const sql = strings.join("?");
    expect(sql).toContain("INSERT INTO");
    expect(sql).toContain('ON CONFLICT ("projectId") DO NOTHING');
    expect(values).toContain(PROJECT_ID);
    expect(values).toContain(false);
    expect(shareFindUniqueOrThrowMock).toHaveBeenCalledWith({
      where: { projectId: PROJECT_ID },
    });
  });

  it("stops the link by deleting it", async () => {
    const res = await request("DELETE");

    expect(res.status).toBe(200);
    expect(shareDeleteManyMock).toHaveBeenCalledWith({
      where: { projectId: PROJECT_ID },
    });
  });

  it("answers 404 for a Project outside the Workspace", async () => {
    projectFindFirstMock.mockResolvedValue(null);

    for (const method of ["GET", "PUT", "DELETE"] as const) {
      expect((await request(method)).status).toBe(404);
    }
    expect(executeRawMock).not.toHaveBeenCalled();
    expect(shareDeleteManyMock).not.toHaveBeenCalled();
  });

  it("refuses a Coworker key", async () => {
    const res = await request("PUT", COWORKER_AUTH_CONTEXT);

    expect(res.status).toBe(403);
    expect(executeRawMock).not.toHaveBeenCalled();
  });
});
