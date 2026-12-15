import { randomUUID } from "node:crypto";

import {
  FileSourceKind,
  FileSourceScope,
  type Prisma,
} from "@sokosumi/database";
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

const blob = vi.hoisted(() => {
  class BlobNotFoundError extends Error {}
  return { list: vi.fn(), head: vi.fn(), BlobNotFoundError };
});
vi.mock("@vercel/blob", () => blob);
// A folder delete lists Blob once more after it removed rows.
vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({ ...actual.getEnv(), BLOB_READ_WRITE_TOKEN: "t" }),
  };
});

import prisma from "@/lib/db/prisma";
import type { DriveBlobStore } from "@/lib/drive-blob";
import { deleteDataRoomsUnder } from "@/services/data-room-paths.service";
import {
  deleteDriveFolder,
  lockDriveFolderStores,
  moveDriveFolder,
} from "@/services/drive-folder.service";
import {
  describeDriveFoldersError,
  runDriveFoldersCommand,
} from "@/services/drive-folder-backfill.command";
import {
  applyDriveFolderPlan,
  planDriveFolderBackfill,
  reportDriveFolderDrift,
  runDriveFolderBackfill,
} from "@/services/drive-folder-backfill.service";

/**
 * The slice 2 backfill and drift report against a real database. Other suites
 * may share it, so assertions look at this suite's owners only.
 */

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const suffix = randomUUID().slice(0, 8);
let userId = "";
let organizationId = "";
let userWorkspaceId = "";
let orgWorkspaceId = "";
/** An organization with files and Blob objects but no workspace. */
const ownerlessOrgId = `gone-${suffix}`;

const userPath = (path: string) => `drive/users/${userId}/${path}`;
const orgPath = (path: string) =>
  `drive/organizations/${organizationId}/${path}`;
const PUBLIC = [{ access: "public" as const, token: "t" }];

async function seedFile(
  sourceId: string,
  options: { workspaceId?: string; tombstoned?: boolean } = {},
) {
  return prisma.fileResource.create({
    data: {
      workspaceId: options.workspaceId ?? userWorkspaceId,
      sourceKind: FileSourceKind.DRIVE_UPLOAD,
      sourceScope: sourceId.startsWith("drive/organizations/")
        ? FileSourceScope.ORGANIZATION
        : FileSourceScope.USER,
      sourceId,
      displayName: "file",
      normalizedName: "file",
      ...(options.tombstoned
        ? { lifecycle: "TOMBSTONED" as const, tombstonedAt: new Date() }
        : {}),
    },
    select: { id: true },
  });
}

async function rowsOf(ownerId: string) {
  const rows = await prisma.driveFolder.findMany({
    where: { ownerId },
    select: { path: true, workspaceId: true, createdByUserId: true },
  });
  return rows.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

const pathsOf = async (ownerId: string) =>
  (await rowsOf(ownerId)).map((row) => row.path);

/** What Blob lists in one page, by full pathname. */
function blobHolds(pathnames: string[]) {
  blob.list.mockImplementation(async () => ({
    blobs: pathnames.map((pathname, index) => ({
      pathname,
      uploadedAt: new Date(Date.UTC(2026, 0, 1 + index)),
    })),
    hasMore: false,
  }));
}

const mine = (ownerId: string) =>
  ownerId === userId ||
  ownerId === organizationId ||
  ownerId === ownerlessOrgId;

describe.skipIf(!enabled)("Drive folder backfill", () => {
  beforeAll(async () => {
    userId = (
      await prisma.user.create({
        data: {
          name: "Backfill owner",
          email: `drive-backfill-${suffix}@example.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      })
    ).id;
    organizationId = (
      await prisma.organization.create({
        data: { name: "Backfill org", slug: `drive-backfill-${suffix}` },
      })
    ).id;
    userWorkspaceId = (
      await prisma.workspace.create({ data: { userId }, select: { id: true } })
    ).id;
    orgWorkspaceId = (
      await prisma.workspace.create({
        data: { organizationId },
        select: { id: true },
      })
    ).id;
  });

  beforeEach(async () => {
    const owners = [userId, organizationId, ownerlessOrgId];
    await prisma.driveFolder.deleteMany({ where: { ownerId: { in: owners } } });
    await prisma.dataRoom.deleteMany({ where: { ownerId: { in: owners } } });
    await prisma.fileResource.deleteMany({
      where: { workspaceId: { in: [userWorkspaceId, orgWorkspaceId] } },
    });
    blob.list.mockReset();
    blob.head.mockReset();
    blob.head.mockResolvedValue({});
    blobHolds([]);
  });

  afterAll(async () => {
    if (!enabled) return;
    await prisma.fileEvidenceScope.deleteMany({
      where: { workspaceId: { in: [userWorkspaceId, orgWorkspaceId] } },
    });
    await prisma.workspace.deleteMany({
      where: { id: { in: [userWorkspaceId, orgWorkspaceId] } },
    });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  async function seedCatalog() {
    // Nested, duplicated in one folder, at the top level, tombstoned, with an
    // empty segment, and a pathname outside Drive.
    await seedFile(userPath("Media/Youtube/intro.mp4"));
    await seedFile(userPath("Media/Youtube/outro.mp4"));
    await seedFile(userPath("Media/cover.png"));
    await seedFile(userPath("top.txt"));
    await seedFile(userPath("Old/gone.txt"), { tombstoned: true });
    await seedFile(userPath("a//b/c.txt"));
    await seedFile(`task-output/${suffix}/a/b.txt`);
    // The same organization path catalogued in two workspaces.
    await seedFile(orgPath("Deals/2026/q1.pdf"), {
      workspaceId: orgWorkspaceId,
    });
    await seedFile(orgPath("Deals/2026/q1.pdf"), {
      workspaceId: userWorkspaceId,
    });
    // An empty folder a data room is on.
    return prisma.dataRoom.create({
      data: {
        workspaceId: orgWorkspaceId,
        sourceScope: FileSourceScope.ORGANIZATION,
        ownerId: organizationId,
        folderPath: "Rooms/Seed",
        createdByUserId: userId,
        token: `room-${suffix}`,
      },
    });
  }

  const apply = (
    rowsPerBatch = 50,
    blobStores: readonly DriveBlobStore[] | null = PUBLIC,
  ) => runDriveFolderBackfill({ dryRun: false, rowsPerBatch, blobStores });

  it("records every catalog folder and its ancestors, in the owner's workspace only", async () => {
    await seedCatalog();

    await apply(1, null);

    expect(await pathsOf(userId)).toEqual([
      "Media",
      "Media/Youtube",
      "a",
      "a/b",
    ]);
    const orgRows = await rowsOf(organizationId);
    expect(orgRows.map((row) => row.path)).toEqual([
      "Deals",
      "Deals/2026",
      "Rooms",
      "Rooms/Seed",
    ]);
    // The copy catalogued in the user's workspace still lands in the org's.
    expect(new Set(orgRows.map((row) => row.workspaceId))).toEqual(
      new Set([orgWorkspaceId]),
    );
    expect(orgRows.every((row) => row.createdByUserId === null)).toBe(true);
  });

  it("skips and counts a store whose owner has no workspace, whatever workspace catalogued it", async () => {
    await seedFile(`drive/organizations/${ownerlessOrgId}/Secret/plan.pdf`);
    blobHolds([`drive/organizations/${ownerlessOrgId}/Empty/__drive_folder__`]);

    const result = await apply();

    expect(await pathsOf(ownerlessOrgId)).toEqual([]);
    expect(
      await prisma.driveFolder.count({
        where: { workspaceId: userWorkspaceId, ownerId: ownerlessOrgId },
      }),
    ).toBe(0);
    expect(result.ownerless.stores).toBeGreaterThanOrEqual(1);
    expect(result.ownerless.folders.ORGANIZATION).toBeGreaterThanOrEqual(2);
  });

  it("writes nothing in a dry run, and counts a folder catalog and Blob both show once", async () => {
    await seedFile(userPath("Media/cover.png"));
    blobHolds([
      userPath("Media/cover.png"),
      userPath("Media/__drive_folder__"),
      userPath("Blank/__drive_folder__"),
    ]);

    const dry = await runDriveFolderBackfill({
      dryRun: true,
      rowsPerBatch: 50,
      blobStores: PUBLIC,
    });
    const plan = await planDriveFolderBackfill({ blobStores: PUBLIC });

    expect(await pathsOf(userId)).toEqual([]);
    const ours = plan.missing.filter((folder) => folder.ownerId === userId);
    expect(ours.map((folder) => [folder.path, folder.evidence.kind])).toEqual([
      ["Blank", "blob"],
      ["Media", "file"],
    ]);
    expect(dry.blobOnly.USER).toBe(
      plan.missing.filter(
        (f) => f.evidence.kind === "blob" && f.sourceScope === "USER",
      ).length,
    );
    expect(dry.catalog.USER + dry.blobOnly.USER).toBe(
      plan.missing.filter((f) => f.sourceScope === "USER").length,
    );
  });

  it("inserts nothing again, and two runs at once insert each row once", async () => {
    await seedCatalog();
    await prisma.driveFolder.create({
      data: {
        workspaceId: userWorkspaceId,
        sourceScope: FileSourceScope.USER,
        ownerId: userId,
        path: "Media",
        createdByUserId: userId,
      },
    });

    await Promise.all([apply(1), apply(1)]);
    await apply();

    const userRows = await rowsOf(userId);
    expect(userRows.map((row) => row.path)).toEqual([
      "Media",
      "Media/Youtube",
      "a",
      "a/b",
    ]);
    // The row that was there keeps who made it.
    expect(userRows[0]?.createdByUserId).toBe(userId);
    expect(await pathsOf(organizationId)).toHaveLength(4);
    const plan = await planDriveFolderBackfill({ blobStores: PUBLIC });
    expect(plan.missing.filter((folder) => mine(folder.ownerId))).toEqual([]);
  });

  it("records folders only Blob shows: markers and blobs the catalog never adopted", async () => {
    await seedFile(userPath("Media/cover.png"));
    blobHolds([
      userPath("Media/cover.png"),
      userPath("Empty/Inner/__drive_folder__"),
      userPath("Lost/upload.bin"),
      userPath("loose.txt"),
      orgPath("Board/__drive_folder__"),
      "chat/attachments/not-drive.png",
    ]);

    await apply(2);

    const userRows = await rowsOf(userId);
    // A personal marker was made by its owner; its ancestor and a lost
    // upload's folder were not made with New folder.
    expect(
      Object.fromEntries(
        userRows.map((row) => [row.path, row.createdByUserId]),
      ),
    ).toEqual({
      Empty: null,
      "Empty/Inner": userId,
      Lost: null,
      Media: null,
    });
    expect(await rowsOf(organizationId)).toEqual([
      { path: "Board", workspaceId: orgWorkspaceId, createdByUserId: null },
    ]);
    expect(blob.head).toHaveBeenCalledWith(
      userPath("Empty/Inner/__drive_folder__"),
      { token: "t" },
    );
  });

  it("aborts before any write when a later Blob page fails or is cut short", async () => {
    await seedFile(userPath("Media/cover.png"));
    blob.list.mockImplementation(async ({ cursor }: { cursor?: string }) => {
      if (cursor) throw new Error(`list failed for ${userPath("Secret")}`);
      return {
        blobs: [{ pathname: userPath("A/x.bin"), uploadedAt: new Date() }],
        hasMore: true,
        cursor: "page-2",
      };
    });
    await expect(apply()).rejects.toThrow("list failed");

    blob.list.mockResolvedValue({
      blobs: [{ pathname: userPath("A/x.bin"), uploadedAt: new Date() }],
      hasMore: true,
    });
    await expect(apply()).rejects.toThrow("without a cursor");
    await expect(
      reportDriveFolderDrift({ blobStores: PUBLIC, sampleSize: 1 }),
    ).rejects.toThrow("without a cursor");

    expect(await pathsOf(userId)).toEqual([]);
  });

  it("does not recreate a folder deleted between the reads and the insert", async () => {
    const file = await seedFile(userPath("Moved/a.txt"));
    const room = await seedCatalog();
    blobHolds([userPath("Empty/__drive_folder__")]);
    const plan = await planDriveFolderBackfill({ blobStores: PUBLIC });

    // Deleted live: the file tombstoned, the room gone, the marker removed.
    await prisma.fileResource.update({
      where: { id: file.id },
      data: { lifecycle: "TOMBSTONED", tombstonedAt: new Date() },
    });
    await prisma.dataRoom.delete({ where: { id: room.id } });
    blob.head.mockRejectedValue(new blob.BlobNotFoundError("gone"));

    const result = await applyDriveFolderPlan(plan, {
      dryRun: false,
      rowsPerBatch: 50,
      blobStores: PUBLIC,
    });

    expect(await pathsOf(userId)).toEqual([
      "Media",
      "Media/Youtube",
      "a",
      "a/b",
    ]);
    expect(await pathsOf(organizationId)).toEqual(["Deals", "Deals/2026"]);
    expect(result.skipped).toBeGreaterThanOrEqual(4);
  });

  it("names a folder the same from the catalog and Blob, and inserts in the live writers' order", async () => {
    // U+3000 and U+00A0 around the name: JavaScript trims both, SQL btrim neither.
    await seedFile(userPath("　Docs /a.txt"));
    const names = ["ｚ", "😀", "z", "ä"];
    blobHolds([
      userPath("　Docs /__drive_folder__"),
      ...names.map((name) => userPath(`${name}/__drive_folder__`)),
    ]);

    const plan = await planDriveFolderBackfill({ blobStores: PUBLIC });
    const ours = plan.missing.filter((folder) => folder.ownerId === userId);
    // String order (UTF-16 units) as insertFolders sorts, where the "C"
    // collation puts 😀 (F0 in UTF-8) after ｚ (EF).
    expect(ours.map((folder) => folder.path)).toEqual(
      ["Docs", ...names].sort(),
    );
    expect(ours.map((folder) => folder.path)).toEqual([
      "Docs",
      "z",
      "ä",
      "😀",
      "ｚ",
    ]);
    expect(ours[0]?.evidence.kind).toBe("file");

    await applyDriveFolderPlan(plan, {
      dryRun: false,
      rowsPerBatch: 50,
      blobStores: PUBLIC,
    });
    const physical = await prisma.$queryRaw<{ path: string }[]>`
      SELECT "path" FROM ${sharedTable("drive_folder")}
      WHERE "ownerId" = ${userId} ORDER BY ctid`;
    expect(physical.map((row) => row.path)).toEqual([
      "Docs",
      "z",
      "ä",
      "😀",
      "ｚ",
    ]);
  });

  it("walks every page of every store", async () => {
    blob.list.mockImplementation(
      async ({ cursor, token }: { cursor?: string; token: string }) => ({
        blobs: [
          {
            pathname: userPath(`${token}/${cursor ?? "first"}/f.txt`),
            uploadedAt: new Date(),
          },
        ],
        hasMore: !cursor,
        cursor: cursor ? undefined : "second",
      }),
    );

    const plan = await planDriveFolderBackfill({
      blobStores: [
        { access: "public", token: "pub" },
        { access: "private", token: "priv" },
      ],
    });

    expect(plan.blobsListed).toBe(4);
    expect(
      plan.missing
        .filter((folder) => folder.ownerId === userId)
        .map((folder) => folder.path),
    ).toEqual([
      "priv",
      "priv/first",
      "priv/second",
      "pub",
      "pub/first",
      "pub/second",
    ]);
  });

  it("reports drift by ids and path hashes only, capped, without writing", async () => {
    await seedCatalog();
    await seedFile(`drive/organizations/${ownerlessOrgId}/X/y.pdf`);
    const stale = await prisma.driveFolder.create({
      data: {
        workspaceId: userWorkspaceId,
        sourceScope: FileSourceScope.USER,
        ownerId: userId,
        path: "Emptied",
      },
    });
    await prisma.driveFolder.create({
      data: {
        workspaceId: userWorkspaceId,
        sourceScope: FileSourceScope.USER,
        ownerId: userId,
        path: "Media",
      },
    });
    blobHolds([
      userPath("Media/cover.png"),
      userPath("Blank/__drive_folder__"),
      userPath("Stray/x.bin"),
    ]);

    const report = await reportDriveFolderDrift({
      blobStores: PUBLIC,
      sampleSize: 10_000,
    });

    const missing = report.catalogWithoutRow.sample.filter((s) =>
      mine(s.ownerId),
    );
    // Media/Youtube, a, a/b for the user; Deals, Deals/2026, Rooms, Rooms/Seed.
    expect(missing).toHaveLength(7);
    for (const sample of missing) {
      expect(sample.evidenceId).toMatch(/^[0-9a-f-]{36}$/);
      expect(sample.pathHash).toMatch(/^[0-9a-f]{12}$/);
    }
    const blobOnly = report.blobWithoutRow!.sample.filter((s) =>
      mine(s.ownerId),
    );
    expect(blobOnly.map((s) => s.marker).sort()).toEqual([false, true]);
    expect(report.ownerless.folders.ORGANIZATION).toBeGreaterThanOrEqual(1);
    expect(
      report.rowWithoutSource.sample.filter((s) => mine(s.ownerId)),
    ).toEqual([
      {
        sourceScope: FileSourceScope.USER,
        ownerId: userId,
        driveFolderId: stale.id,
      },
    ]);
    const text = JSON.stringify(report);
    for (const name of [
      "Media",
      "Youtube",
      "Deals",
      "Seed",
      "Blank",
      "Stray",
      "Emptied",
      "y.pdf",
    ]) {
      expect(text).not.toContain(name);
    }

    const capped = await reportDriveFolderDrift({
      blobStores: PUBLIC,
      sampleSize: 1,
    });
    expect(capped.catalogWithoutRow.sample).toHaveLength(1);
    const noBlob = await reportDriveFolderDrift({
      blobStores: null,
      sampleSize: 1,
    });
    expect(noBlob.blobWithoutRow).toBeNull();
    expect(await pathsOf(userId)).toEqual(["Emptied", "Media"]);
  });

  // Observe the actual lock queue before releasing the transaction at its head.
  async function waitForStoreWaiters(
    tx: Prisma.TransactionClient,
    count: number,
  ) {
    await vi.waitFor(
      async () => {
        const waiting = await tx.$queryRaw<{ pid: number }[]>`
        SELECT waiter.pid FROM pg_locks holder
        JOIN pg_locks waiter USING (locktype, database, classid, objid, objsubid)
        WHERE holder.pid = pg_backend_pid() AND holder.locktype = 'advisory'
          AND holder.granted AND NOT waiter.granted`;
        expect(waiting).toHaveLength(count);
      },
      { timeout: 3000 },
    );
  }

  it("locks the smaller hash first in the reserved two-int Drive namespace", async () => {
    const stores = ["1", "2"].map((ownerId) => ({
      sourceScope: FileSourceScope.USER,
      ownerId,
    }));
    const { locking } = await prisma.$transaction(async (tx) => {
      // USER:1 sorts first as text, but USER:2 has the smaller signed hash.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(1146246725, hashtext('USER:1'))`;
      const locking = prisma.$transaction((other) =>
        lockDriveFolderStores(other, stores),
      );
      await waitForStoreWaiters(tx, 1);
      const [row] = await tx.$queryRaw<{ available: boolean }[]>`
        SELECT pg_try_advisory_xact_lock(1146246725, hashtext('USER:2')) AS available`;
      expect(row?.available).toBe(false);
      return { locking };
    });
    await locking;
  });

  it("leaves the store unlocked during Blob I/O and checks each workspace independently", async () => {
    const workspace = await prisma.workspace.findUniqueOrThrow({
      where: { id: userWorkspaceId },
    });
    await seedFile(userPath("Live/file.pdf"));
    blobHolds([
      userPath("Old/__drive_folder__"),
      orgPath("Keep/__drive_folder__"),
    ]);
    const plan = await planDriveFolderBackfill({ blobStores: PUBLIC });
    blob.head.mockImplementation(async (pathname: string) => {
      if (pathname === userPath("Old/__drive_folder__")) {
        // A successful response already in flight can arrive after the delete.
        await deleteDriveFolder({
          workspaceId: userWorkspaceId,
          scope: "user",
          ownerId: userId,
          folderPath: "Old",
        });
      }
      return {};
    });

    const result = await applyDriveFolderPlan(plan, {
      dryRun: false,
      rowsPerBatch: 50,
      blobStores: PUBLIC,
    });
    expect(await pathsOf(userId)).toEqual(["Live"]);
    expect(await pathsOf(organizationId)).toEqual(["Keep"]);
    expect(
      await prisma.workspace.findUniqueOrThrow({
        where: { id: userWorkspaceId },
      }),
    ).toEqual(workspace);
    expect(result.skipped).toBeGreaterThanOrEqual(1);
  });

  it.each(["delete", "move"])(
    "discards a successful Blob lookup when a queued %s commits",
    async (operation) => {
      blobHolds([userPath("Source/Child/__drive_folder__")]);
      const plan = await planDriveFolderBackfill({ blobStores: PUBLIC });
      const store = {
        workspaceId: userWorkspaceId,
        ownerId: userId,
        scope: "user" as const,
      };
      const { writer, backfill } = await prisma.$transaction(async (tx) => {
        await lockDriveFolderStores(tx, [
          { ownerId: userId, sourceScope: FileSourceScope.USER },
        ]);
        const writer =
          operation === "delete"
            ? deleteDriveFolder({ ...store, folderPath: "Source" })
            : moveDriveFolder({
                ...store,
                fromFolderPath: "Source",
                toFolderPath: "Target",
              });
        await waitForStoreWaiters(tx, 1);
        const backfill = applyDriveFolderPlan(plan, {
          dryRun: false,
          rowsPerBatch: 50,
          blobStores: PUBLIC,
        });
        await waitForStoreWaiters(tx, 2);
        expect(blob.head).toHaveBeenCalledOnce();
        blobHolds([]);
        blob.head.mockRejectedValue(new blob.BlobNotFoundError());
        return { writer, backfill };
      });
      await Promise.all([writer, backfill]);
      expect(await pathsOf(userId)).toEqual(
        operation === "delete" ? [] : ["Target"],
      );
      expect(blob.head).toHaveBeenCalledOnce();
    },
  );

  describe("beside a live folder delete", () => {
    const orgStore = () => ({
      sourceScope: FileSourceScope.ORGANIZATION,
      ownerId: organizationId,
    });
    const deleteRoomFolder = async () => {
      // The route's order: the room first, the rows last.
      await deleteDataRoomsUnder({
        scope: "organization",
        ownerId: organizationId,
        folderPath: "Rooms",
      });
      await deleteDriveFolder({
        workspaceId: orgWorkspaceId,
        scope: "organization",
        ownerId: organizationId,
        folderPath: "Rooms",
      });
    };
    it("does not put back a folder whose room the delete removed before its rows", async () => {
      await seedCatalog();
      const plan = await planDriveFolderBackfill({ blobStores: null });
      expect(
        plan.missing
          .filter((f) => f.ownerId === organizationId)
          .map((f) => f.path),
      ).toEqual(["Deals", "Deals/2026", "Rooms", "Rooms/Seed"]);

      await deleteRoomFolder();
      await applyDriveFolderPlan(plan, {
        dryRun: false,
        rowsPerBatch: 50,
        blobStores: null,
      });

      expect(await pathsOf(organizationId)).toEqual(["Deals", "Deals/2026"]);
    });

    it("deletes the rows only after an insert already under way commits", async () => {
      await seedCatalog();
      // A backfill batch that checked the room before the delete started
      // and is still inserting.
      const { remover } = await prisma.$transaction(async (tx) => {
        await lockDriveFolderStores(tx, [orgStore()]);
        const remover = deleteRoomFolder();
        await waitForStoreWaiters(tx, 1);
        await tx.driveFolder.createMany({
          data: ["Rooms", "Rooms/Seed"].map((path) => ({
            ...orgStore(),
            workspaceId: orgWorkspaceId,
            path,
          })),
          skipDuplicates: true,
        });
        return { remover };
      });
      await remover;
      expect(await pathsOf(organizationId)).toEqual([]);
    });

    it("waits for a delete holding the store, then sees the room gone", async () => {
      await seedCatalog();
      const plan = await planDriveFolderBackfill({ blobStores: null });
      // A delete that holds the store while it removes the room and rows.
      const { backfill } = await prisma.$transaction(async (tx) => {
        await lockDriveFolderStores(tx, [orgStore()]);
        await tx.dataRoom.deleteMany({ where: { ownerId: organizationId } });
        const backfill = applyDriveFolderPlan(plan, {
          dryRun: false,
          rowsPerBatch: 50,
          blobStores: null,
        });
        await waitForStoreWaiters(tx, 1);
        return { backfill };
      });
      await backfill;
      expect(await pathsOf(organizationId)).toEqual(["Deals", "Deals/2026"]);
    });

    it("does not reuse a successful Blob lookup across batches", async () => {
      blobHolds([userPath("A/B/__drive_folder__")]);
      blob.head
        .mockResolvedValueOnce({})
        .mockRejectedValueOnce(new blob.BlobNotFoundError());

      await apply(1);

      expect(await pathsOf(userId)).toEqual(["A"]);
      expect(blob.head).toHaveBeenCalledTimes(2);
    });

    it("looks up a Blob object once for a folder and its ancestors", async () => {
      blobHolds([userPath("A/B/C/__drive_folder__")]);

      await apply();

      expect(await pathsOf(userId)).toEqual(["A", "A/B", "A/B/C"]);
      expect(blob.head).toHaveBeenCalledOnce();
    });
  });

  describe("command", () => {
    it("prints counts, dry runs and reports as JSON without folder names", async () => {
      await seedCatalog();
      blobHolds([userPath("Blank/__drive_folder__")]);
      const stores = () => PUBLIC;

      const count = await runDriveFoldersCommand(
        ["backfill", "--count"],
        stores,
      );
      expect(Object.keys(count).sort()).toEqual([
        "catalog",
        "mode",
        "ownerless",
      ]);
      expect(blob.list).not.toHaveBeenCalled();

      const dry = await runDriveFoldersCommand(["--", "backfill"], stores);
      expect(dry).toMatchObject({ mode: expect.stringContaining("dry-run") });
      expect(await pathsOf(userId)).toEqual([]);

      const applied = await runDriveFoldersCommand(
        ["backfill", "--apply", "--batch=2"],
        stores,
      );
      expect(applied).toMatchObject({ mode: "apply", blobsListed: 1 });
      expect(await pathsOf(userId)).toContain("Blank");

      const drift = await runDriveFoldersCommand(
        ["drift", "--no-blob", "--sample=1"],
        stores,
      );
      for (const output of [count, dry, applied, drift]) {
        expect(JSON.stringify(output)).not.toMatch(/Media|Blank|Deals|Seed/);
      }
    });

    it("rejects bad arguments and prints a failure's kind, never its message", async () => {
      for (const argv of [
        [],
        ["bogus"],
        ["drift", "--apply"],
        ["backfill", "--count", "--apply"],
        ["backfill", "--batch=0"],
        ["backfill", "--owner=x"],
      ]) {
        await expect(runDriveFoldersCommand(argv)).rejects.toThrow("Usage:");
      }
      const failure = Object.assign(
        new Error(`duplicate key ${userPath("Secret plans")}`),
        { code: "P2010" },
      );
      expect(describeDriveFoldersError(failure)).toBe(
        JSON.stringify({ error: "Error", code: "P2010" }),
      );
    });
  });
});
