import { randomUUID } from "node:crypto";

import { FileSourceScope } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

// A folder delete or move looks at Blob once more after it removed rows.
const { listMock } = vi.hoisted(() => ({ listMock: vi.fn() }));
vi.mock("@vercel/blob", () => ({ list: listMock }));
vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({ ...actual.getEnv(), BLOB_READ_WRITE_TOKEN: "t" }),
  };
});

import prisma from "@/lib/db/prisma";
import {
  deleteDriveFolder,
  ensureDriveFolder,
  moveDriveFolder,
} from "@/services/drive-folder.service";
import {
  activateDriveUploadResource,
  adoptDriveUploadResource,
  reconcileDriveUploadMoves,
  reserveDriveUploadResource,
} from "@/services/file-catalog.service";

/**
 * Every Drive write that puts a file or a folder at a path records the folder
 * rows. Against a real database, because the claims are about rows: a prefix
 * match that must not treat `_` as a wildcard, a path cut that must count
 * characters as PostgreSQL does, and an insert that must not fail on a row
 * another write already made.
 */

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const suffix = randomUUID().slice(0, 8);
/** A second store in the same workspace, to show a write stays in its own. */
const otherOwnerId = `org-${suffix}`;
let userId = "";
let workspaceId = "";

function key(path: string) {
  return {
    workspaceId,
    scope: "user" as const,
    ownerId: userId,
    pathname: `drive/users/${userId}/${path}`,
  };
}

async function folders(ownerId = userId): Promise<string[]> {
  const rows = await prisma.driveFolder.findMany({
    where: { ownerId },
    select: { path: true },
  });
  // Sorted here: the database's collation decides `orderBy`, and it differs
  // between servers.
  return rows.map((row) => row.path).sort();
}

async function seed(paths: string[], ownerId = userId) {
  await prisma.driveFolder.createMany({
    data: paths.map((path) => ({
      workspaceId,
      sourceScope:
        ownerId === userId
          ? FileSourceScope.USER
          : FileSourceScope.ORGANIZATION,
      ownerId,
      path,
    })),
  });
}

/** What Blob lists, as paths within the owner's store. */
function blobHolds(paths: string[]) {
  listMock.mockImplementation(async ({ prefix }: { prefix: string }) => ({
    blobs: paths
      .map((path) => ({ pathname: key(path).pathname }))
      .filter((blob) => blob.pathname.startsWith(prefix)),
    hasMore: false,
  }));
}

const store = () => ({ workspaceId, scope: "user" as const, ownerId: userId });

describe.skipIf(!enabled)("Drive folder rows", () => {
  beforeAll(async () => {
    const user = await prisma.user.create({
      data: {
        name: "Folder owner",
        email: `drive-folder-${suffix}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    userId = user.id;
    workspaceId = (
      await prisma.workspace.create({
        data: { userId },
        select: { id: true },
      })
    ).id;
  });

  beforeEach(async () => {
    await prisma.driveFolder.deleteMany({ where: { workspaceId } });
    blobHolds([]);
  });

  afterAll(async () => {
    if (!enabled) return;
    await prisma.fileEvidenceScope.deleteMany({ where: { workspaceId } });
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  it.each(["move", "delete"])(
    "locks the workspace before writing folder rows on %s",
    async (operation) => {
      // An existing destination lets the move skip the insert's foreign key check.
      await seed(["Source", "Target"]);
      const { writer, available } = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM ${sharedTable("workspace")} WHERE id = ${workspaceId}::uuid FOR UPDATE`;
        const writer =
          operation === "move"
            ? moveDriveFolder({
                ...store(),
                fromFolderPath: "Source",
                toFolderPath: "Target",
              })
            : deleteDriveFolder({ ...store(), folderPath: "Source" });
        await vi.waitFor(
          async () => {
            const waiters = await tx.$queryRaw<{ pid: number }[]>`
          SELECT pid FROM pg_locks WHERE NOT granted
            AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`;
            expect(waiters).toHaveLength(1);
          },
          { timeout: 3000 },
        );
        // A workspace cascade must still be able to lock both rows.
        const available = await tx.$queryRaw<{ path: string }[]>`
        SELECT path FROM ${sharedTable("drive_folder")}
        WHERE "workspaceId" = ${workspaceId}::uuid FOR UPDATE SKIP LOCKED`;
        return { writer, available };
      });
      await writer;
      expect(available).toHaveLength(2);
      expect(await folders()).toEqual(["Target"]);
    },
  );

  describe("file writes", () => {
    it("records a reserved upload's folder and its ancestors, once", async () => {
      const upload = {
        key: key("Media/Youtube/intro.mp4"),
        displayName: "intro.mp4",
        mimeType: "video/mp4",
        sizeBytes: 1,
      };
      await reserveDriveUploadResource(upload);
      // Replacing the bytes reserves the same pathname again.
      await reserveDriveUploadResource(upload);

      expect(await folders()).toEqual(["Media", "Media/Youtube"]);
    });

    it("records nothing for an upload at the top level", async () => {
      await reserveDriveUploadResource({
        key: key("notes.md"),
        displayName: "notes.md",
        mimeType: "text/markdown",
        sizeBytes: 1,
      });

      expect(await folders()).toEqual([]);
    });

    it("records the folder again when it was deleted before the bytes landed", async () => {
      const upload = key("Reports/q1.pdf");
      await reserveDriveUploadResource({
        key: upload,
        displayName: "q1.pdf",
        mimeType: "application/pdf",
        sizeBytes: 1,
      });
      await deleteDriveFolder({ ...store(), folderPath: "Reports" });
      expect(await folders()).toEqual([]);

      await activateDriveUploadResource({
        key: upload,
        sizeBytes: 1,
        mimeType: "application/pdf",
      });

      expect(await folders()).toEqual(["Reports"]);
    });

    it("records the folder of an object adopted from storage", async () => {
      await adoptDriveUploadResource({
        key: key("Old/2019/scan.png"),
        displayName: "scan.png",
        mimeType: "image/png",
        sizeBytes: 1,
        uploadedAt: new Date(0),
      });

      expect(await folders()).toEqual(["Old", "Old/2019"]);
    });

    it("records where moved objects landed, catalogued or not", async () => {
      await reconcileDriveUploadMoves({
        workspaceId,
        scope: "user",
        moves: [
          {
            fromPathname: key("inbox/a.md").pathname,
            toPathname: key("Archive/2026/a.md").pathname,
          },
          {
            fromPathname: key("inbox/empty/__drive_folder__").pathname,
            toPathname: key("Archive/empty/__drive_folder__").pathname,
          },
        ],
      });

      expect(await folders()).toEqual([
        "Archive",
        "Archive/2026",
        "Archive/empty",
      ]);
    });
  });

  describe("New folder", () => {
    it("records who made it, and leaves the ancestors that were there", async () => {
      await seed(["Marketing"]);

      await ensureDriveFolder({
        ...store(),
        folderPath: "/Marketing/Q4/Plans/",
        createdByUserId: userId,
      });

      const rows = await prisma.driveFolder.findMany({
        where: { ownerId: userId },
        orderBy: { path: "asc" },
        select: { path: true, createdByUserId: true },
      });
      expect(rows).toEqual([
        { path: "Marketing", createdByUserId: null },
        { path: "Marketing/Q4", createdByUserId: userId },
        { path: "Marketing/Q4/Plans", createdByUserId: userId },
      ]);
    });
  });

  describe("New folder over a row an emptied folder left", () => {
    it("records who made it again, and not who made its ancestors", async () => {
      await seed(["Marketing", "Marketing/Q4"]);

      await ensureDriveFolder({
        ...store(),
        folderPath: "Marketing/Q4",
        createdByUserId: userId,
      });

      const rows = await prisma.driveFolder.findMany({
        where: { ownerId: userId },
        orderBy: { path: "asc" },
        select: { path: true, createdByUserId: true },
      });
      expect(rows).toEqual([
        { path: "Marketing", createdByUserId: null },
        { path: "Marketing/Q4", createdByUserId: userId },
      ]);
    });
  });

  describe("folder rename and move", () => {
    it("moves the folder and its subfolders, and nothing that only looks alike", async () => {
      // `aXb` matches `a_b` under LIKE; `a_b2` shares the prefix without the slash.
      await seed(["a_b", "a_b/x", "a_b/x/y", "aXb", "aXb/x", "a_b2"]);
      await seed(["a_b", "a_b/x"], otherOwnerId);

      await moveDriveFolder({
        ...store(),
        fromFolderPath: "a_b",
        toFolderPath: "archive/a_b",
      });

      expect(await folders()).toEqual([
        "aXb",
        "aXb/x",
        "a_b2",
        "archive",
        "archive/a_b",
        "archive/a_b/x",
        "archive/a_b/x/y",
      ]);
      expect(await folders(otherOwnerId)).toEqual(["a_b", "a_b/x"]);
    });

    it("keeps emoji intact when slicing the old path", async () => {
      await seed(["📁 Docs", "📁 Docs/sub"]);

      await moveDriveFolder({
        ...store(),
        fromFolderPath: "📁 Docs",
        toFolderPath: "Docs 📁📁",
      });

      expect(await folders()).toEqual(["Docs 📁📁", "Docs 📁📁/sub"]);
    });

    it("lands on rows already at the target without failing their unique key", async () => {
      // Left by an emptied folder, or made by a write that got there first.
      await seed(["old", "old/kept", "new", "new/there"]);

      await moveDriveFolder({
        ...store(),
        fromFolderPath: "old",
        toFolderPath: "new",
      });

      expect(await folders()).toEqual(["new", "new/kept", "new/there"]);
    });

    it("keeps the nested folders of a folder that had no rows, as the routes call it", async () => {
      // A folder from before these rows: the routes record where each object
      // landed, then move the folder's rows.
      await reconcileDriveUploadMoves({
        workspaceId,
        scope: "user",
        moves: [
          {
            fromPathname: key("legacy/sub/deep/file.md").pathname,
            toPathname: key("new/sub/deep/file.md").pathname,
          },
          {
            fromPathname: key("legacy/empty/__drive_folder__").pathname,
            toPathname: key("new/empty/__drive_folder__").pathname,
          },
        ],
      });
      await moveDriveFolder({
        ...store(),
        fromFolderPath: "legacy",
        toFolderPath: "new",
      });

      expect(await folders()).toEqual([
        "new",
        "new/empty",
        "new/sub",
        "new/sub/deep",
      ]);
    });

    it("keeps who made a moved folder", async () => {
      await ensureDriveFolder({
        ...store(),
        folderPath: "plans",
        createdByUserId: userId,
      });

      const createdAt = new Date("2024-01-02T03:04:05Z");
      await prisma.driveFolder.updateMany({
        where: { ownerId: userId, path: "plans" },
        data: { createdAt },
      });
      await reconcileDriveUploadMoves({
        workspaceId,
        scope: "user",
        moves: [
          {
            fromPathname: key("plans/__drive_folder__").pathname,
            toPathname: key("archive/plans/__drive_folder__").pathname,
          },
        ],
      });

      await moveDriveFolder({
        ...store(),
        fromFolderPath: "plans",
        toFolderPath: "archive/plans",
      });

      expect(
        await prisma.driveFolder.findMany({
          where: { ownerId: userId, path: "archive/plans" },
          select: { createdByUserId: true, createdAt: true },
        }),
      ).toEqual([{ createdByUserId: userId, createdAt }]);
    });

    it("preserves an explicit creator already at the target", async () => {
      await ensureDriveFolder({
        ...store(),
        folderPath: "old",
        createdByUserId: userId,
      });
      await ensureDriveFolder({
        ...store(),
        folderPath: "new",
        createdByUserId: "another-user",
      });
      await moveDriveFolder({
        ...store(),
        fromFolderPath: "old",
        toFolderPath: "new",
      });

      expect(
        await prisma.driveFolder.findMany({
          where: { ownerId: userId },
          select: { path: true, createdByUserId: true },
        }),
      ).toEqual([{ path: "new", createdByUserId: "another-user" }]);
    });

    it("keeps the rows of an upload that landed in the old folder during the move", async () => {
      await seed(["old", "old/sub"]);
      blobHolds(["old/sub/late.md"]);

      await moveDriveFolder({
        ...store(),
        fromFolderPath: "old",
        toFolderPath: "new",
      });

      expect(await folders()).toEqual(["new", "new/sub", "old", "old/sub"]);
    });

    it("records the target of a folder that has no rows yet", async () => {
      await moveDriveFolder({
        ...store(),
        fromFolderPath: "legacy",
        toFolderPath: "kept/legacy",
      });

      expect(await folders()).toEqual(["kept", "kept/legacy"]);
    });
  });

  describe("folder delete", () => {
    it("skips the repair listing when no rows were deleted", async () => {
      listMock.mockClear();
      await deleteDriveFolder({ ...store(), folderPath: "missing" });
      expect(listMock).not.toHaveBeenCalled();
    });

    it("forgets the folder and its subfolders only", async () => {
      await seed(["a_b", "a_b/x", "aXb", "aXb/x", "a_b2"]);
      await seed(["a_b"], otherOwnerId);

      await deleteDriveFolder({ ...store(), folderPath: "a_b" });

      expect(await folders()).toEqual(["aXb", "aXb/x", "a_b2"]);
      expect(await folders(otherOwnerId)).toEqual(["a_b"]);
    });

    // The route lists Blob, finds it empty, then deletes the rows. A write
    // can land on either side of that delete.
    it("keeps the rows of a write that landed before the rows were deleted", async () => {
      await ensureDriveFolder({ ...store(), folderPath: "Reports/2026" });
      blobHolds(["Reports/2026/__drive_folder__", "Reports/late.pdf"]);

      await deleteDriveFolder({ ...store(), folderPath: "Reports" });

      expect(await folders()).toEqual(["Reports", "Reports/2026"]);
    });

    it("keeps the rows of a write that landed after the rows were deleted", async () => {
      await seed(["Reports"]);

      await deleteDriveFolder({ ...store(), folderPath: "Reports" });
      // The writer's own record after its object, as New folder and a
      // finalized upload make it.
      await ensureDriveFolder({ ...store(), folderPath: "Reports/2026" });

      expect(await folders()).toEqual(["Reports", "Reports/2026"]);
    });
  });
});
