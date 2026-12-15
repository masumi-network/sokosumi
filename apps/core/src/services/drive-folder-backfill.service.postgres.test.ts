import { randomUUID } from "node:crypto";

import { FileSourceKind, FileSourceScope } from "@sokosumi/database";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const { listMock } = vi.hoisted(() => ({ listMock: vi.fn() }));
vi.mock("@vercel/blob", () => ({ list: listMock }));

import prisma from "@/lib/db/prisma";
import {
  type BlobFolder,
  backfillBlobFolders,
  backfillCatalogFolders,
  countCatalogFolders,
  reportDriveFolderDrift,
  walkDriveBlobFolders,
} from "@/services/drive-folder-backfill.service";

/**
 * The slice 2 backfill and drift report against a real database: the folders
 * come out of `file_resource` paths in SQL, and the claims are about rows.
 * Other suites share the database, so assertions look at this suite's owners.
 */

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const suffix = randomUUID().slice(0, 8);
let userId = "";
let organizationId = "";
let userWorkspaceId = "";
let orgWorkspaceId = "";
/** An organization with Blob objects and no workspace. */
const ownerlessOrgId = `gone-${suffix}`;

const userPath = (path: string) => `drive/users/${userId}/${path}`;
const orgPath = (path: string) =>
  `drive/organizations/${organizationId}/${path}`;

async function seedFile(
  sourceId: string,
  options: {
    workspaceId?: string;
    scope?: FileSourceScope;
    tombstoned?: boolean;
  } = {},
) {
  return prisma.fileResource.create({
    data: {
      workspaceId: options.workspaceId ?? userWorkspaceId,
      sourceKind: FileSourceKind.DRIVE_UPLOAD,
      sourceScope: options.scope ?? FileSourceScope.USER,
      sourceId,
      displayName: "file",
      normalizedName: "file",
      ...(options.tombstoned
        ? { lifecycle: "TOMBSTONED", tombstonedAt: new Date() }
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

/** What Blob lists in one store, by full pathname. */
function blobHolds(pathnames: string[]) {
  listMock.mockImplementation(async () => ({
    blobs: pathnames.map((pathname, index) => ({
      pathname,
      uploadedAt: new Date(Date.UTC(2026, 0, 1 + index)),
    })),
    hasMore: false,
  }));
}

async function walk() {
  return (await walkDriveBlobFolders([{ access: "public", token: "t" }]))
    .folders;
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
      scope: FileSourceScope.ORGANIZATION,
    });
    await seedFile(orgPath("Deals/2026/q1.pdf"), {
      workspaceId: userWorkspaceId,
      scope: FileSourceScope.ORGANIZATION,
    });
    // An empty folder a data room is on.
    await prisma.dataRoom.create({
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

  it("records every catalog folder and its ancestors, in the owner's workspace", async () => {
    await seedCatalog();

    await backfillCatalogFolders({ dryRun: false, storesPerBatch: 1 });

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
    expect(new Set(orgRows.map((row) => row.workspaceId))).toEqual(
      new Set([orgWorkspaceId]),
    );
    expect(orgRows.every((row) => row.createdByUserId === null)).toBe(true);
  });

  it("writes nothing in a dry run or a count, and counts what it would insert", async () => {
    await seedCatalog();

    const before = await countCatalogFolders();
    const dry = await backfillCatalogFolders({
      dryRun: true,
      storesPerBatch: 2,
    });

    expect(await pathsOf(userId)).toEqual([]);
    expect(dry.rows.USER).toBeGreaterThanOrEqual(4);
    expect(dry.rows.ORGANIZATION).toBeGreaterThanOrEqual(4);
    expect(before.missing.USER).toBeGreaterThanOrEqual(4);

    await backfillCatalogFolders({ dryRun: false, storesPerBatch: 50 });
    const after = await countCatalogFolders();
    expect(after.missing.USER).toBeLessThanOrEqual(before.missing.USER - 4);
    expect(after.missing.ORGANIZATION).toBeLessThanOrEqual(
      before.missing.ORGANIZATION - 4,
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

    await Promise.all([
      backfillCatalogFolders({ dryRun: false, storesPerBatch: 1 }),
      backfillCatalogFolders({ dryRun: false, storesPerBatch: 1 }),
    ]);
    const again = await backfillCatalogFolders({
      dryRun: true,
      storesPerBatch: 50,
    });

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
    // Only other suites' stores may still be missing rows.
    const rerun = await backfillCatalogFolders({
      dryRun: false,
      storesPerBatch: 50,
    });
    expect(rerun.rows.USER).toBeLessThanOrEqual(again.rows.USER);
    expect(await pathsOf(userId)).toHaveLength(4);
  });

  it("records folders only Blob shows: markers and blobs the catalog never adopted", async () => {
    await seedFile(userPath("Media/cover.png"));
    blobHolds([
      userPath("Media/cover.png"),
      userPath("Empty/Inner/__drive_folder__"),
      userPath("Lost/upload.bin"),
      userPath("loose.txt"),
      orgPath("Board/__drive_folder__"),
      `drive/organizations/${ownerlessOrgId}/X/__drive_folder__`,
      "chat/attachments/not-drive.png",
    ]);

    await backfillCatalogFolders({ dryRun: false, storesPerBatch: 50 });
    const folders = await walk();
    expect(listMock).toHaveBeenCalledWith(
      expect.objectContaining({ prefix: "drive/", token: "t" }),
    );

    const dry = await backfillBlobFolders(folders, {
      dryRun: true,
      rowsPerBatch: 2,
    });
    expect(await pathsOf(userId)).toEqual(["Media"]);
    expect(dry.inserted).toBe(0);

    const result = await backfillBlobFolders(folders, {
      dryRun: false,
      rowsPerBatch: 2,
    });

    const userRows = await rowsOf(userId);
    expect(userRows.map((row) => row.path)).toEqual([
      "Empty",
      "Empty/Inner",
      "Lost",
      "Media",
    ]);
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
    const orgRows = await rowsOf(organizationId);
    expect(orgRows).toEqual([
      { path: "Board", workspaceId: orgWorkspaceId, createdByUserId: null },
    ]);
    expect(await pathsOf(ownerlessOrgId)).toEqual([]);
    expect(result).toMatchObject({
      rows: { USER: 3, ORGANIZATION: 1 },
      markers: { USER: 1, ORGANIZATION: 1 },
      inserted: 4,
      ownerless: 1,
    });

    const again = await backfillBlobFolders(await walk(), {
      dryRun: false,
      rowsPerBatch: 2,
    });
    expect(again).toMatchObject({ inserted: 0, ownerless: 1 });
  });

  it("walks every page of every store", async () => {
    listMock.mockImplementation(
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

    const result = await walkDriveBlobFolders([
      { access: "public", token: "pub" },
      { access: "private", token: "priv" },
    ]);

    expect(result.blobs).toBe(4);
    expect(
      [...result.folders.values()].map((folder) => folder.path).sort(),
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
    // A row nothing shows any more, and a row the catalog shows.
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
    const blob = await walk();

    const report = await reportDriveFolderDrift({
      blob,
      blobsListed: 3,
      sampleSize: 10_000,
    });

    const missing = report.catalogWithoutRow.sample.filter((s) =>
      mine(s.ownerId),
    );
    // Media/Youtube, a, a/b for the user; Deals, Deals/2026, Rooms, Rooms/Seed.
    expect(missing).toHaveLength(7);
    const fileIds = (
      await prisma.fileResource.findMany({
        where: { workspaceId: { in: [userWorkspaceId, orgWorkspaceId] } },
        select: { id: true },
      })
    ).map((file) => file.id);
    const roomIds = (
      await prisma.dataRoom.findMany({
        where: { ownerId: organizationId },
        select: { id: true },
      })
    ).map((room) => room.id);
    for (const sample of missing) {
      expect([...fileIds, ...roomIds]).toContain(sample.evidenceId);
      expect(sample.pathHash).toMatch(/^[0-9a-f]{12}$/);
    }

    const blobOnly = report.blobWithoutRow!.sample.filter((s) =>
      mine(s.ownerId),
    );
    expect(blobOnly.map((s) => s.marker).sort()).toEqual([false, true]);
    expect(report.markersWithoutRow!.USER).toBeGreaterThanOrEqual(1);

    expect(
      report.rowWithoutSource.sample.filter((s) => mine(s.ownerId)),
    ).toEqual([
      {
        sourceScope: FileSourceScope.USER,
        ownerId: userId,
        driveFolderId: stale.id,
      },
    ]);

    // No folder name anywhere in the output.
    const text = JSON.stringify(report);
    for (const name of [
      "Media",
      "Youtube",
      "Deals",
      "Seed",
      "Blank",
      "Stray",
      "Emptied",
    ]) {
      expect(text).not.toContain(name);
    }

    const capped = await reportDriveFolderDrift({ blob, sampleSize: 1 });
    expect(capped.catalogWithoutRow.sample).toHaveLength(1);
    expect(capped.catalogWithoutRow.counts.USER).toBeGreaterThanOrEqual(3);

    // Without a Blob walk, a marker's folder counts as a row nothing shows.
    const noBlob = await reportDriveFolderDrift({
      blob: null,
      sampleSize: 10_000,
    });
    expect(noBlob.blobWithoutRow).toBeNull();
    expect(await pathsOf(userId)).toEqual(["Emptied", "Media"]);
  });

  it("leaves the marker flag on the marker's own folder", async () => {
    blobHolds([userPath("A/B/__drive_folder__")]);
    const folders: BlobFolder[] = [...(await walk()).values()];
    expect(
      folders.map((folder) => [folder.path, folder.marker]).sort(),
    ).toEqual([
      ["A", false],
      ["A/B", true],
    ]);
  });
});
