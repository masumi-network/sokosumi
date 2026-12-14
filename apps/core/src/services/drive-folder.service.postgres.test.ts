import { randomUUID } from "node:crypto";

import { FileSourceScope } from "@sokosumi/database";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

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
  });

  afterAll(async () => {
    if (!enabled) return;
    await prisma.fileEvidenceScope.deleteMany({ where: { workspaceId } });
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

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

    it("cuts the old path by characters, not UTF-16 units", async () => {
      await seed(["📁 Docs", "📁 Docs/sub"]);

      await moveDriveFolder({
        ...store(),
        fromFolderPath: "📁 Docs",
        toFolderPath: "Docs 📁📁",
      });

      expect(await folders()).toEqual(["Docs 📁📁", "Docs 📁📁/sub"]);
    });

    it("drops the rows an emptied folder left at the target", async () => {
      await seed(["old", "old/kept", "new", "new/gone"]);

      await moveDriveFolder({
        ...store(),
        fromFolderPath: "old",
        toFolderPath: "new",
      });

      expect(await folders()).toEqual(["new", "new/kept"]);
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
    it("forgets the folder and its subfolders only", async () => {
      await seed(["a_b", "a_b/x", "aXb", "aXb/x", "a_b2"]);
      await seed(["a_b"], otherOwnerId);

      await deleteDriveFolder({ ...store(), folderPath: "a_b" });

      expect(await folders()).toEqual(["aXb", "aXb/x", "a_b2"]);
      expect(await folders(otherOwnerId)).toEqual(["a_b"]);
    });
  });
});
