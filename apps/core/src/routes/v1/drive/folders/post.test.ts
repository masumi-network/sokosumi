import { beforeEach, describe, expect, it, vi } from "vitest";

const { listMock, headMock, putMock, BlobError, BlobNotFoundError } =
  vi.hoisted(() => {
    class BlobError extends Error {}
    class BlobNotFoundError extends BlobError {}
    return {
      listMock: vi.fn(),
      headMock: vi.fn(),
      putMock: vi.fn(),
      BlobError,
      BlobNotFoundError,
    };
  });
vi.mock("@vercel/blob", () => ({
  list: listMock,
  head: headMock,
  put: putMock,
  BlobError,
  BlobNotFoundError,
}));
vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});
vi.mock("@/lib/db/prisma", () => ({
  default: { dataRoom: { findMany: vi.fn(async () => []) } },
}));
const { ensureFolderMock } = vi.hoisted(() => ({ ensureFolderMock: vi.fn() }));
vi.mock("@/services/drive-folder.service", () => ({
  ensureDriveFolder: ensureFolderMock,
}));
vi.mock("@/helpers/drive-file-access", () => ({
  requireUserDriveFileUploadAccess: vi.fn(async () => undefined),
  requireOrganizationDriveFileUploadAccess: vi.fn(async () => undefined),
}));
vi.mock("@/helpers/drive-tasks-workspace", () => ({
  resolveDriveTasksWorkspace: vi.fn(async () => ({ workspaceId: "ws_1" })),
}));
vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({ ...actual.getEnv(), BLOB_READ_WRITE_TOKEN: "t" }),
  };
});

import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import mountPost from "./post.js";

function create(body: Record<string, unknown>) {
  const app = new OpenAPIHonoWithAuth();
  app.onError(errorHandler);
  app.use("*", async (c, next) => {
    c.set("authContext", {
      actor: "user",
      userId: "u1",
      organizationId: "org_1",
      role: "user",
      authenticationMethod: "session",
    });
    await next();
  });
  mountPost(app);
  return app.request("/", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const NEW_FOLDER = {
  scope: "org",
  organizationId: "org_1",
  folderPath: "Marketing/Q4",
};

beforeEach(() => {
  vi.clearAllMocks();
  listMock.mockResolvedValue({ blobs: [], hasMore: false });
  headMock.mockRejectedValue(new BlobNotFoundError("gone"));
  putMock.mockResolvedValue({ url: "u", pathname: "p" });
});

describe("POST /v1/drive/folders", () => {
  it("records the folder before the marker, and again after it", async () => {
    const response = await create(NEW_FOLDER);

    expect(response.status).toBe(201);
    const folder = {
      workspaceId: "ws_1",
      scope: "organization",
      ownerId: "org_1",
      folderPath: "Marketing/Q4",
      createdByUserId: "u1",
    };
    expect(ensureFolderMock.mock.calls).toEqual([[folder], [folder]]);
    // After the marker: a folder delete that listed Blob before the marker
    // removes the first row and re-checks Blob only once.
    expect(putMock.mock.invocationCallOrder[0]).toBeLessThan(
      ensureFolderMock.mock.invocationCallOrder[1],
    );
    expect(putMock).toHaveBeenCalledWith(
      "drive/organizations/org_1/Marketing/Q4/__drive_folder__",
      " ",
      expect.anything(),
    );
    expect(ensureFolderMock.mock.invocationCallOrder[0]).toBeLessThan(
      putMock.mock.invocationCallOrder[0],
    );
  });

  it("rejects a folder path too large for the index before writing", async () => {
    const response = await create({
      ...NEW_FOLDER,
      folderPath: "界".repeat(950),
    });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("Folder path is too long");
    expect(ensureFolderMock).not.toHaveBeenCalled();
    expect(putMock).not.toHaveBeenCalled();
  });

  it("records nothing for a folder that already exists", async () => {
    listMock.mockResolvedValue({
      blobs: [{ pathname: "drive/organizations/org_1/Marketing/Q4/plan.md" }],
      hasMore: false,
    });

    const response = await create(NEW_FOLDER);

    expect(response.status).toBe(409);
    expect(ensureFolderMock).not.toHaveBeenCalled();
    expect(putMock).not.toHaveBeenCalled();
  });

  it("answers 503 when storage refuses the marker, so the retry writes both", async () => {
    putMock.mockRejectedValue(new BlobError("store down"));

    const response = await create(NEW_FOLDER);

    expect(response.status).toBe(503);
    expect(ensureFolderMock).toHaveBeenCalledTimes(1);
  });
});
