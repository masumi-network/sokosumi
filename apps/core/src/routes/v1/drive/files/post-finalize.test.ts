import { beforeEach, describe, expect, it, vi } from "vitest";
import { conflict, notFound } from "@/helpers/error";
import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";
import mountFinalize from "./finalize";
import mountPost from "./post";

const {
  requireAuthorizedUserContextMock,
  requireUserDriveFileUploadAccessMock,
  requireOrganizationDriveFileUploadAccessMock,
  resolveDriveTasksWorkspaceMock,
  resolveFileRequestContextMock,
  requireProjectAccessMock,
  requireNotCmoProjectMock,
  driveExistsMock,
  driveHasAnyMock,
  driveHeadMock,
  driveWriteStoreMock,
  createBlobUploadGrantMock,
  reserveDriveUploadResourceMock,
  activateDriveUploadResourceMock,
  nudgeFileIndexingMock,
  requireTaskReadForWorkspaceMock,
} = vi.hoisted(() => ({
  requireAuthorizedUserContextMock: vi.fn(),
  requireUserDriveFileUploadAccessMock: vi.fn(),
  requireOrganizationDriveFileUploadAccessMock: vi.fn(),
  resolveDriveTasksWorkspaceMock: vi.fn(),
  resolveFileRequestContextMock: vi.fn(),
  requireProjectAccessMock: vi.fn(),
  requireNotCmoProjectMock: vi.fn(),
  driveExistsMock: vi.fn(),
  driveHasAnyMock: vi.fn(),
  driveHeadMock: vi.fn(),
  driveWriteStoreMock: vi.fn(),
  createBlobUploadGrantMock: vi.fn(),
  reserveDriveUploadResourceMock: vi.fn(),
  activateDriveUploadResourceMock: vi.fn(),
  nudgeFileIndexingMock: vi.fn(),
  requireTaskReadForWorkspaceMock: vi.fn(),
}));

vi.mock("@/helpers/access-control", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/access-control")>()),
  requireTaskReadForWorkspace: requireTaskReadForWorkspaceMock,
}));

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

vi.mock("@/helpers/coworker-user-context-binding", () => ({
  requireAuthorizedUserContext: requireAuthorizedUserContextMock,
}));

vi.mock("@/helpers/drive-file-access", () => ({
  requireUserDriveFileUploadAccess: requireUserDriveFileUploadAccessMock,
  requireOrganizationDriveFileUploadAccess:
    requireOrganizationDriveFileUploadAccessMock,
}));

vi.mock("@/helpers/drive-tasks-workspace", () => ({
  resolveDriveTasksWorkspace: resolveDriveTasksWorkspaceMock,
}));

vi.mock("@/helpers/file-workspace", () => ({
  resolveFileRequestContext: resolveFileRequestContextMock,
}));

vi.mock("@/lib/image-studio/access", () => ({
  requireProjectAccess: requireProjectAccessMock,
}));

vi.mock("@/services/cmo-cuso.service", () => ({
  requireNotCmoProject: requireNotCmoProjectMock,
}));

vi.mock("@/lib/drive-blob", () => ({
  driveExists: driveExistsMock,
  driveHasAny: driveHasAnyMock,
  driveHead: driveHeadMock,
  driveWriteStore: driveWriteStoreMock,
}));

vi.mock("@/lib/blob-upload-grant", () => ({
  createBlobUploadGrant: createBlobUploadGrantMock,
}));

vi.mock("@/services/file-catalog.service", () => ({
  reserveDriveUploadResource: reserveDriveUploadResourceMock,
  activateDriveUploadResource: activateDriveUploadResourceMock,
}));

vi.mock("@/lib/files/in-process-indexer", () => ({
  nudgeFileIndexing: nudgeFileIndexingMock,
}));

const USER_AUTH_CONTEXT: AuthenticationContext = {
  actor: "user",
  userId: "user_123",
  organizationId: null,
  role: "user",
  authenticationMethod: "session",
};

const PROJECT_ID = "019a0000-0000-7000-8000-000000000001";
const TASK_ID = "019a0000-0000-7000-8000-000000000002";

function createApp() {
  const app = new OpenAPIHonoWithAuth();
  app.onError(errorHandler);
  app.use("*", async (c, next) => {
    c.set("requestId", "req_123");
    c.set("isAuthenticated", true);
    c.set("authContext", USER_AUTH_CONTEXT);
    await next();
  });
  mountPost(app);
  mountFinalize(app);
  return app;
}

describe("Drive file upload projectId linking", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireAuthorizedUserContextMock.mockResolvedValue({
      userId: "user_123",
      organizationId: null,
    });
    requireUserDriveFileUploadAccessMock.mockResolvedValue(undefined);
    resolveDriveTasksWorkspaceMock.mockResolvedValue({
      workspaceId: "ws_personal",
    });
    resolveFileRequestContextMock.mockResolvedValue({
      workspaceId: "ws_personal",
      scope: "user",
      ownerId: "user_123",
      actor: { userId: "user_123", organizationId: null, kind: "interactive" },
    });
    requireProjectAccessMock.mockResolvedValue(undefined);
    requireNotCmoProjectMock.mockResolvedValue(undefined);
    driveExistsMock.mockResolvedValue(false);
    driveHasAnyMock.mockResolvedValue(false);
    driveWriteStoreMock.mockResolvedValue({
      access: "public",
      token: "blob-token",
    });
    createBlobUploadGrantMock.mockResolvedValue({
      uploadUrl: "https://blob.example/upload?sig=1",
      pathname: "drive/users/user_123/Untitled.md",
      access: "public",
      expiresAt: "2026-12-03T12:00:00.000Z",
    });
    reserveDriveUploadResourceMock.mockResolvedValue({
      resourceId: "res_1",
      versionId: "ver_1",
    });
    driveHeadMock.mockResolvedValue({
      size: 12,
      contentType: "text/markdown",
    });
    activateDriveUploadResourceMock.mockResolvedValue({
      resourceId: "res_1",
    });
  });

  it("records the Task a file was saved from once the uploader can read that Task", async () => {
    requireTaskReadForWorkspaceMock.mockResolvedValue({ id: TASK_ID });
    const app = createApp();
    const res = await app.request("http://localhost/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: "Plan.md",
        contentType: "text/markdown",
        size: 12,
        scope: "me",
        sourceTaskId: TASK_ID,
      }),
    });

    expect(res.status).toBe(201);
    expect(requireTaskReadForWorkspaceMock).toHaveBeenCalledWith(
      { workspaceId: "ws_personal" },
      TASK_ID,
      expect.anything(),
      "user_123",
    );
    expect(reserveDriveUploadResourceMock).toHaveBeenCalledWith(
      expect.objectContaining({ sourceTaskId: TASK_ID }),
    );
  });

  it("refuses a source Task the uploader cannot read before touching Blob", async () => {
    requireTaskReadForWorkspaceMock.mockRejectedValue(
      notFound("Task not found"),
    );
    const app = createApp();
    const res = await app.request("http://localhost/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: "Plan.md",
        contentType: "text/markdown",
        size: 12,
        scope: "me",
        sourceTaskId: TASK_ID,
      }),
    });

    expect(res.status).toBe(404);
    expect(createBlobUploadGrantMock).not.toHaveBeenCalled();
    expect(reserveDriveUploadResourceMock).not.toHaveBeenCalled();
  });

  it("validates project access and non-CMO status when minting an upload session with projectId", async () => {
    const app = createApp();
    const res = await app.request("http://localhost/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: "Untitled.md",
        contentType: "text/markdown",
        size: 12,
        scope: "me",
        projectId: PROJECT_ID,
      }),
    });

    expect(res.status).toBe(201);
    expect(requireProjectAccessMock).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      workspaceId: "ws_personal",
      userId: "user_123",
    });
    expect(requireNotCmoProjectMock).toHaveBeenCalledWith(
      PROJECT_ID,
      "ws_personal",
    );
    expect(createBlobUploadGrantMock).toHaveBeenCalledTimes(1);
  });

  it("refuses minting an upload grant for a read-only CMO project before touching Blob", async () => {
    requireNotCmoProjectMock.mockRejectedValue(
      conflict("CMO projects are read-only in Sokosumi"),
    );

    const app = createApp();
    const res = await app.request("http://localhost/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: "Untitled.md",
        contentType: "text/markdown",
        size: 12,
        scope: "me",
        projectId: PROJECT_ID,
      }),
    });

    expect(res.status).toBe(409);
    expect(createBlobUploadGrantMock).not.toHaveBeenCalled();
  });

  it("refuses minting an upload grant when the caller cannot access the target project", async () => {
    requireProjectAccessMock.mockRejectedValue(notFound("Project not found"));

    const app = createApp();
    const res = await app.request("http://localhost/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        filename: "Untitled.md",
        contentType: "text/markdown",
        size: 12,
        scope: "me",
        projectId: PROJECT_ID,
      }),
    });

    expect(res.status).toBe(404);
    expect(createBlobUploadGrantMock).not.toHaveBeenCalled();
  });

  it("forwards projectId and actorUserId to activateDriveUploadResource on finalize", async () => {
    const app = createApp();
    const res = await app.request("http://localhost/finalize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scope: "me",
        pathname: "drive/users/user_123/Untitled.md",
        projectId: PROJECT_ID,
      }),
    });

    expect(res.status).toBe(200);
    expect(requireProjectAccessMock).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      workspaceId: "ws_personal",
      userId: "user_123",
    });
    expect(requireNotCmoProjectMock).toHaveBeenCalledWith(
      PROJECT_ID,
      "ws_personal",
    );
    expect(activateDriveUploadResourceMock).toHaveBeenCalledWith({
      key: {
        workspaceId: "ws_personal",
        scope: "user",
        ownerId: "user_123",
        pathname: "drive/users/user_123/Untitled.md",
      },
      sizeBytes: 12,
      mimeType: "text/markdown",
      projectId: PROJECT_ID,
      actorUserId: "user_123",
    });
  });

  it.each([
    ["page.html", "text/html"],
    ["page.htm", "application/octet-stream"],
    ["app.js", "text/javascript"],
  ])(
    "grants Drive upload %s (%s) as text/plain only",
    async (filename, contentType) => {
      const app = createApp();
      const res = await app.request("http://localhost/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filename,
          contentType,
          size: 42,
          scope: "me",
        }),
      });

      expect(res.status).toBe(201);
      expect(createBlobUploadGrantMock).toHaveBeenCalledWith(
        expect.objectContaining({ contentType: "text/plain" }),
      );
      expect(reserveDriveUploadResourceMock).toHaveBeenCalledWith(
        expect.objectContaining({ mimeType: "text/plain" }),
      );
    },
  );
});
