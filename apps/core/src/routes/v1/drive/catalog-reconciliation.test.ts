import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import prisma from "@/lib/db/prisma";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";
import {
  deleteDriveFolder as deleteFolderMock,
  moveDriveFolder as moveFolderMock,
} from "@/services/drive-folder.service";
import { rebaseDriveFolderShares } from "@/services/drive-share.service";
import { expectCoreLog } from "@/test/core-log";

/**
 * Every route that mutates a Drive object must tell the catalog.
 *
 * Only single-file delete did. Folder delete, file move and folder rename
 * mutated blobs and said nothing, so a deleted document stayed fully indexed
 * — still matching full-text search, still returning content snippets — and
 * a relocated one kept its entry on the vacated pathname, where a later
 * upload inherited its manual tags. That is the case
 * `tombstoneDriveUploadResource`'s own comment says must be impossible.
 *
 * One test per route, because the single-file coverage does not generalise:
 * each route reaches the catalog by a different path, and three of them did
 * not reach it at all.
 */

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const { listMock, headMock, delMock, renameMock } = vi.hoisted(() => ({
  listMock: vi.fn(),
  headMock: vi.fn(),
  delMock: vi.fn(),
  renameMock: vi.fn(),
}));

const { fileFindFirstMock, executeRawMock } = vi.hoisted(() => ({
  fileFindFirstMock: vi.fn(),
  executeRawMock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    $executeRaw: executeRawMock,
    driveFolder: { createMany: vi.fn(), findUnique: vi.fn(async () => null) },
    $queryRaw: async () => [],
    $transaction: (run: (tx: typeof prisma) => Promise<void>) => run(prisma),
    fileResource: { findFirst: fileFindFirstMock },
    dataRoom: {
      findMany: vi.fn(async () => []),
      deleteMany: vi.fn(async () => ({ count: 0 })),
      update: vi.fn(),
    },
  },
}));

// Hoisted with the mocks: `vi.mock` factories run before module scope, so
// the class has to exist by then.
const { BlobNotFoundError } = vi.hoisted(() => ({
  BlobNotFoundError: class BlobNotFoundError extends Error {},
}));

vi.mock("@vercel/blob", () => ({
  list: listMock,
  head: headMock,
  del: delMock,
  rename: renameMock,
  BlobNotFoundError,
}));

const { tombstoneManyMock, reconcileMovesMock, tombstoneOneMock } = vi.hoisted(
  () => ({
    tombstoneManyMock: vi.fn(),
    reconcileMovesMock: vi.fn(),
    tombstoneOneMock: vi.fn(),
  }),
);

vi.mock("@/services/drive-share.service", () => ({
  rebaseDriveFolderShares: vi.fn(async () => undefined),
}));
vi.mock("@/services/drive-folder.service", { spy: true });
vi.mock("@/services/file-catalog.service", () => ({
  tombstoneDriveUploadResources: tombstoneManyMock,
  tombstoneDriveUploadResource: tombstoneOneMock,
  reconcileDriveUploadMoves: reconcileMovesMock,
}));

vi.mock("@/helpers/drive-file-access", () => ({
  drivePathOf: (pathname: string) => pathname.split("/").slice(3).join("/"),
  requireDriveFileAccess: requireDriveFileAccessMock,
}));

vi.mock("@/helpers/drive-tasks-workspace", () => ({
  resolveDriveTasksWorkspace: resolveDriveTasksWorkspaceMock,
}));

vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      BLOB_READ_WRITE_TOKEN: "test-token",
      BETTER_AUTH_SECRET: "test-better-auth-secret",
    }),
  };
});

import mountMove from "./files/move.js";
import mountFolderDelete from "./folders/delete.js";
import mountFolderRename from "./folders/rename.js";

const resolveDriveTasksWorkspaceMock = vi.hoisted(() => vi.fn());

const requireDriveFileAccessMock = vi.hoisted(() => vi.fn());

const USER_AUTH_CONTEXT: AuthenticationContext = {
  actor: "user",
  userId: "user_123",
  organizationId: null,
  role: "user",
  authenticationMethod: "session",
};

function appWith(mount: (app: OpenAPIHonoWithAuth) => void) {
  const app = new OpenAPIHonoWithAuth();
  app.onError(errorHandler);
  app.use("*", async (c, next) => {
    c.set("authContext", USER_AUTH_CONTEXT);
    await next();
  });
  mount(app);
  return app;
}

const PREFIX = "drive/users/user_123/reports/";

beforeEach(() => {
  resolveDriveTasksWorkspaceMock.mockResolvedValue({
    workspaceId: "workspace-1",
  });
  requireDriveFileAccessMock.mockResolvedValue({ hiddenRoomFolders: [] });
  vi.clearAllMocks();
  fileFindFirstMock.mockResolvedValue(null);
  headMock.mockResolvedValue({
    contentType: "text/markdown",
    cacheControl: "",
  });
  renameMock.mockImplementation(async (_from: string, to: string) => ({
    url: `https://store.public.blob.vercel-storage.com/${to}`,
    pathname: to,
  }));
  delMock.mockResolvedValue(undefined);
});

const OUTAGES = ["none", "database", "listing"] as const;

function simulateOutage(
  outage: (typeof OUTAGES)[number],
  { rebasesRooms = false } = {},
) {
  if (outage === "none") return;
  // A move or rename first locks the workspace to rebase its rooms.
  if (rebasesRooms) executeRawMock.mockResolvedValueOnce(1);
  if (outage === "database") {
    expectCoreLog("warn", "Could not update Drive folder rows");
    executeRawMock.mockRejectedValueOnce(new Error("Database unavailable"));
    return;
  }
  expectCoreLog("warn", "Could not restore Drive folder rows");
  executeRawMock.mockResolvedValueOnce(1); // Workspace lock before folder deletion.
  executeRawMock.mockImplementationOnce(async () => {
    listMock.mockRejectedValueOnce(new Error("Blob unavailable"));
    return 1;
  });
}

describe("folder delete", () => {
  it("refuses to delete a folder containing a file confirmed on a CMO Project", async () => {
    fileFindFirstMock.mockResolvedValue({ id: "cmo-file" });

    const response = await appWith(mountFolderDelete).request("/delete", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        scope: "org",
        organizationId: "org_1",
        folderPath: "reports",
      }),
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      kind: "cmo_project_read_only",
    });
    expect(fileFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          workspaceId: "workspace-1",
          sourceId: { startsWith: "drive/organizations/org\\_1/reports/" },
          links: {
            some: {
              state: "CONFIRMED",
              project: {
                workspaceId: "workspace-1",
                sokoBots: {
                  some: expect.objectContaining({
                    archivedAt: null,
                    deletedAt: null,
                  }),
                },
              },
            },
          },
        }),
      }),
    );
    expect(delMock).not.toHaveBeenCalled();
  });

  it.each(OUTAGES)("removes rooms (outage %s)", async (outage) => {
    simulateOutage(outage);
    listMock.mockResolvedValue({
      blobs: [{ pathname: `${PREFIX}q1.md` }, { pathname: `${PREFIX}q2.md` }],
      hasMore: false,
    });

    const response = await appWith(mountFolderDelete).request("/delete", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scope: "me", folderPath: "reports" }),
    });

    expect(response.status).toBe(204);
    expect(tombstoneManyMock).toHaveBeenCalledTimes(1);
    expect(tombstoneManyMock.mock.calls[0][0]).toMatchObject({
      workspaceId: "workspace-1",
      scope: "user",
      pathnames: [`${PREFIX}q1.md`, `${PREFIX}q2.md`],
    });
    expect(prisma.dataRoom.deleteMany).toHaveBeenCalledOnce();
    // Rooms before rows, so the folder backfill cannot restore the row.
    expect(
      vi.mocked(prisma.dataRoom.deleteMany).mock.invocationCallOrder[0],
    ).toBeLessThan(vi.mocked(deleteFolderMock).mock.invocationCallOrder[0]!);
    expect(deleteFolderMock).toHaveBeenCalledExactlyOnceWith({
      workspaceId: "workspace-1",
      scope: "user",
      ownerId: "user_123",
      folderPath: "reports",
    });
  });

  it("keeps the folder's rows when a delete fails part-way", async () => {
    listMock.mockResolvedValue({
      blobs: [{ pathname: `${PREFIX}q1.md` }],
      hasMore: false,
    });
    delMock.mockRejectedValue(new Error("blob store 429"));

    const response = await appWith(mountFolderDelete).request("/delete", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scope: "me", folderPath: "reports" }),
    });

    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(deleteFolderMock).not.toHaveBeenCalled();
  });

  it("preserves rooms and folder rows when Blob returns no objects", async () => {
    listMock.mockResolvedValue({ blobs: [], hasMore: false });

    const response = await appWith(mountFolderDelete).request("/delete", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scope: "me", folderPath: "reports" }),
    });

    expect(response.status).toBe(404);
    expect(tombstoneManyMock).not.toHaveBeenCalled();
    expect(prisma.dataRoom.deleteMany).not.toHaveBeenCalled();
    expect(deleteFolderMock).not.toHaveBeenCalled();
  });
});

describe("folder move", () => {
  it.each(OUTAGES)("moves shares (outage %s)", async (outage) => {
    simulateOutage(outage, { rebasesRooms: true });
    listMock.mockImplementation(({ prefix }: { prefix: string }) =>
      prefix === PREFIX
        ? Promise.resolve({
            blobs: [{ pathname: `${PREFIX}2026/q1.md` }],
            hasMore: false,
          })
        : Promise.resolve({ blobs: [], hasMore: false }),
    );
    headMock.mockImplementation((pathname: string) =>
      pathname.startsWith("drive/users/user_123/archive")
        ? Promise.reject(new BlobNotFoundError("gone"))
        : Promise.resolve({ contentType: "text/markdown", cacheControl: "" }),
    );

    const response = await appWith(mountMove).request("/move", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        itemType: "folder",
        sourcePathname: "reports",
        targetFolderPath: "archive",
        scope: "me",
      }),
    });

    expect(response.status).toBe(200);
    expect(reconcileMovesMock.mock.calls[0][0].moves).toEqual([
      {
        fromPathname: `${PREFIX}2026/q1.md`,
        toPathname: "drive/users/user_123/archive/reports/2026/q1.md",
      },
    ]);
    expect(rebaseDriveFolderShares).toHaveBeenCalledExactlyOnceWith(
      vi.mocked(moveFolderMock).mock.calls[0][0],
    );
    expect(moveFolderMock).toHaveBeenCalledExactlyOnceWith({
      workspaceId: "workspace-1",
      scope: "user",
      ownerId: "user_123",
      fromFolderPath: "reports",
      toFolderPath: "archive/reports",
    });
    // After the objects: the rows follow what Blob already shows.
    expect(reconcileMovesMock.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(moveFolderMock).mock.invocationCallOrder[0],
    );
  });
});

describe("file move", () => {
  it("follows a single file to its new pathname", async () => {
    // The route reads the source first, then checks the target is free.
    headMock
      .mockResolvedValueOnce({ contentType: "text/markdown", cacheControl: "" })
      .mockRejectedValueOnce(new BlobNotFoundError("gone"));
    listMock.mockResolvedValue({ blobs: [], hasMore: false });

    const response = await appWith(mountMove).request("/move", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        itemType: "file",
        sourcePathname: `${PREFIX}q1.md`,
        targetFolderPath: "archive",
        scope: "me",
      }),
    });

    expect(response.status).toBe(200);
    expect(renameMock).toHaveBeenCalledTimes(1);
    expect(reconcileMovesMock).toHaveBeenCalledTimes(1);

    const call = reconcileMovesMock.mock.calls[0][0];
    expect(call).toMatchObject({ workspaceId: "workspace-1", scope: "user" });
    expect(call.moves).toEqual([
      {
        fromPathname: `${PREFIX}q1.md`,
        toPathname: "drive/users/user_123/archive/q1.md",
      },
    ]);
  });
});

describe("file move in an organization's Files", () => {
  it.each([undefined, "other_org"])(
    "takes the organization from the pathname when the request organization is %s",
    async (organizationId) => {
      headMock
        .mockResolvedValueOnce({
          contentType: "application/pdf",
          cacheControl: "",
        })
        .mockRejectedValueOnce(new BlobNotFoundError("gone"));
      listMock.mockResolvedValue({ blobs: [], hasMore: false });
      const { resolveDriveTasksWorkspace } = await import(
        "@/helpers/drive-tasks-workspace"
      );

      const response = await appWith(mountMove).request("/move", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          itemType: "file",
          organizationId,
          sourcePathname: "drive/organizations/org_1/deck.pdf",
          targetFolderPath: "Masumi Fundraising",
        }),
      });

      expect(response.status).toBe(200);
      expect(resolveDriveTasksWorkspace).toHaveBeenCalledWith(
        expect.objectContaining({ scope: "org", organizationId: "org_1" }),
      );
      expect(renameMock).toHaveBeenCalledWith(
        "drive/organizations/org_1/deck.pdf",
        "drive/organizations/org_1/Masumi Fundraising/deck.pdf",
        expect.anything(),
      );
    },
  );
});

describe("folder rename", () => {
  it.each(OUTAGES)("renames shares (outage %s)", async (outage) => {
    simulateOutage(outage, { rebasesRooms: true });
    listMock.mockImplementation(({ prefix }: { prefix: string }) =>
      prefix === PREFIX
        ? Promise.resolve({
            blobs: [{ pathname: `${PREFIX}q1.md` }],
            hasMore: false,
          })
        : Promise.resolve({ blobs: [], hasMore: false }),
    );
    // Three head calls, in order: the route first checks no *file* occupies
    // the new folder name, then that the per-file target is free, then reads
    // the source's metadata. The first two must be absent.
    headMock
      .mockRejectedValueOnce(new BlobNotFoundError("gone"))
      .mockRejectedValueOnce(new BlobNotFoundError("gone"))
      .mockResolvedValue({ contentType: "text/markdown", cacheControl: "" });

    const response = await appWith(mountFolderRename).request("/rename", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        scope: "me",
        oldFolderPath: "reports",
        newFolderPath: "archive",
      }),
    });

    expect(response.status).toBe(200);
    expect(renameMock).toHaveBeenCalledTimes(1);
    expect(reconcileMovesMock).toHaveBeenCalledTimes(1);

    const call = reconcileMovesMock.mock.calls[0][0];
    expect(call).toMatchObject({ workspaceId: "workspace-1", scope: "user" });
    expect(call.moves).toEqual([
      {
        fromPathname: `${PREFIX}q1.md`,
        toPathname: "drive/users/user_123/archive/q1.md",
      },
    ]);
    expect(rebaseDriveFolderShares).toHaveBeenCalledExactlyOnceWith(
      vi.mocked(moveFolderMock).mock.calls[0][0],
    );
    expect(moveFolderMock).toHaveBeenCalledExactlyOnceWith({
      workspaceId: "workspace-1",
      scope: "user",
      ownerId: "user_123",
      fromFolderPath: "reports",
      toFolderPath: "archive",
    });
  });

  it("reconciles what moved when one file fails part-way", async () => {
    // `Promise.all` rejected before the reconcile line, so a folder that
    // half-moved left every already-renamed document indexed at a pathname
    // it had left — findable, snippet-returning, and with its vacated
    // pathname free for the next upload to inherit its manual tags.
    listMock.mockImplementation(({ prefix }: { prefix: string }) =>
      prefix === PREFIX
        ? Promise.resolve({
            blobs: [
              { pathname: `${PREFIX}q1.md` },
              { pathname: `${PREFIX}q2.md` },
              { pathname: `${PREFIX}q3.md` },
            ],
            hasMore: false,
          })
        : Promise.resolve({ blobs: [], hasMore: false }),
    );
    // First head: no file occupies the new folder name. Then, per file, a
    // target check that finds nothing and a source read that succeeds.
    headMock.mockImplementation((pathname: string) =>
      pathname.startsWith("drive/users/user_123/archive")
        ? Promise.reject(new BlobNotFoundError("gone"))
        : Promise.resolve({ contentType: "text/markdown", cacheControl: "" }),
    );
    // One file hits a transient failure; the other two commit.
    renameMock.mockImplementation((from: string, to: string) =>
      from === `${PREFIX}q2.md`
        ? Promise.reject(new Error("blob store 429"))
        : Promise.resolve({ url: `https://store.example/${to}`, pathname: to }),
    );

    const response = await appWith(mountFolderRename).request("/rename", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        scope: "me",
        oldFolderPath: "reports",
        newFolderPath: "archive",
      }),
    });

    // The request still fails — the caller must know it did not complete.
    expect(response.status).toBeGreaterThanOrEqual(500);

    // But the two that did move are reconciled, rather than none of them.
    expect(reconcileMovesMock).toHaveBeenCalledTimes(1);
    const moves = reconcileMovesMock.mock.calls[0][0].moves as {
      fromPathname: string;
    }[];
    expect(moves.map((move) => move.fromPathname).sort()).toEqual([
      `${PREFIX}q1.md`,
      `${PREFIX}q3.md`,
    ]);
    // The old folder still holds a file, so its rows stay where they are.
    expect(moveFolderMock).not.toHaveBeenCalled();
  });

  it("reconciles a file that a previous attempt had already moved", async () => {
    // The retry path skipped a file whose target already existed and
    // returned without recording the pair, so retrying a half-completed
    // rename reconciled only the files that had *not* moved yet. The ones
    // that moved first time round were skipped forever.
    listMock.mockImplementation(({ prefix }: { prefix: string }) =>
      prefix === PREFIX
        ? Promise.resolve({
            blobs: [{ pathname: `${PREFIX}q1.md` }],
            hasMore: false,
          })
        : Promise.resolve({ blobs: [], hasMore: false }),
    );
    // The folder-name check finds nothing; the per-file target check finds
    // the file already sitting at its destination.
    headMock
      .mockRejectedValueOnce(new BlobNotFoundError("gone"))
      .mockResolvedValue({ contentType: "text/markdown", cacheControl: "" });

    const response = await appWith(mountFolderRename).request("/rename", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        scope: "me",
        oldFolderPath: "reports",
        newFolderPath: "archive",
      }),
    });

    expect(response.status).toBe(200);
    expect(renameMock).not.toHaveBeenCalled();
    expect(reconcileMovesMock).toHaveBeenCalledTimes(1);
    expect(reconcileMovesMock.mock.calls[0][0].moves).toEqual([
      {
        fromPathname: `${PREFIX}q1.md`,
        toPathname: "drive/users/user_123/archive/q1.md",
      },
    ]);
  });
});
