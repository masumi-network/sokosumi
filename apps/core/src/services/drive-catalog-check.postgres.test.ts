import { randomUUID } from "node:crypto";

import {
  DataRoomStorage,
  FileResourceLifecycle,
  FileSourceKind,
  FileSourceScope,
} from "@sokosumi/database";
import { BlobError, list } from "@vercel/blob";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

/** Blob, in memory: pathname to size. */
const { blobs, BlobNotFoundError } = vi.hoisted(() => ({
  blobs: new Map<string, number>(),
  BlobNotFoundError: class BlobNotFoundError extends Error {},
}));
vi.mock("@vercel/blob", async (importOriginal) => ({
  BlobError: (await importOriginal<typeof import("@vercel/blob")>()).BlobError,
  BlobNotFoundError,
  list: vi.fn(
    async ({
      prefix,
      cursor,
      limit = 1_000,
    }: {
      prefix: string;
      cursor?: string;
      limit?: number;
    }) => {
      const paths = [...blobs]
        .filter(
          ([pathname]) =>
            pathname.startsWith(prefix) && (!cursor || pathname > cursor),
        )
        .sort(([a], [b]) => a.localeCompare(b));
      const page = paths.slice(0, limit);
      return {
        blobs: page.map(([pathname, size]) => ({
          pathname,
          size,
          url: `https://store.public.blob.vercel-storage.com/${pathname}`,
          uploadedAt: new Date("2026-01-01T00:00:00.000Z"),
        })),
        hasMore: paths.length > limit,
        cursor: paths.length > limit ? page.at(-1)?.[0] : undefined,
      };
    },
  ),
  head: vi.fn(async (pathname: string) => {
    const size = blobs.get(pathname);
    if (size === undefined) throw new BlobNotFoundError();
    return { pathname, size, url: `https://store/${pathname}` };
  }),
}));
// Pass-through, so a case can make one enqueue fail.
vi.mock("@/lib/files/index-jobs", { spy: true });
vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_store_secret",
      DATA_ROOM_BLOB_READ_WRITE_TOKEN: undefined,
    }),
  };
});

import { sharedTable } from "@sokosumi/database/sql-tables";
import prisma from "@/lib/db/prisma";
import { forgetDriveRooms } from "@/lib/drive-blob";
import * as indexJobs from "@/lib/files/index-jobs";
import {
  adoptUnderDriveStoreLease,
  claimDriveStoreLease,
  DriveStoreLeaseLostError,
  driveStoreCatalogStatus,
  runDriveCatalogCheck,
} from "@/services/drive-catalog-check.service";
import { backfillDriveStore } from "@/services/file-backfill.service";
import {
  renameDriveUploadResource,
  tombstoneDriveUploadResource,
} from "@/services/file-catalog.service";
import { expectCoreLog } from "@/test/core-log";

/**
 * Recents reads a store's rows only after a leased check proved they match
 * Blob. The check adopts what Blob has and the catalog lacks, once.
 */

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const suffix = randomUUID().slice(0, 8);
let userId = "";
let workspaceId = "";
let prefix = "";
const store = () => ({ workspaceId, scope: "user" as const, ownerId: userId });
const isDriveStoreCatalogReadable = async (key: ReturnType<typeof store>) =>
  (await driveStoreCatalogStatus(key)).readable;

async function scopeRow() {
  return prisma.fileEvidenceScope.upsert({
    where: {
      workspaceId_sourceKind_sourceScope_sourceId: {
        workspaceId,
        sourceKind: FileSourceKind.DRIVE_UPLOAD,
        sourceScope: FileSourceScope.USER,
        sourceId: userId,
      },
    },
    create: {
      workspaceId,
      sourceKind: FileSourceKind.DRIVE_UPLOAD,
      sourceScope: FileSourceScope.USER,
      sourceId: userId,
      actorKinds: [],
    },
    update: {},
  });
}

async function row(
  path: string,
  lifecycle: FileResourceLifecycle,
  options: { revision?: number; updatedAt?: Date } = {},
) {
  const sourceId = `${prefix}${path}`;
  const revision = options.revision ?? 1;
  const created = await prisma.fileResource.create({
    data: {
      workspaceId,
      sourceKind: FileSourceKind.DRIVE_UPLOAD,
      sourceScope: FileSourceScope.USER,
      sourceId,
      ownerUserId: userId,
      displayName: path,
      normalizedName: path.toLowerCase(),
      lifecycle,
      contentRevision: revision,
      versions: {
        create: Array.from({ length: revision }, (_, index) => ({
          revision: index + 1,
          objectKey: sourceId,
        })),
      },
    },
    select: { id: true },
  });
  // `@updatedAt` cannot be set through Prisma.
  if (options.updatedAt)
    await prisma.$executeRaw`UPDATE ${sharedTable("file_resource")} SET "updatedAt" = ${options.updatedAt.toISOString()}::timestamptz AT TIME ZONE 'UTC' WHERE id = ${created.id}::uuid`;
  return created.id;
}

async function lifecycles() {
  const rows = await prisma.fileResource.findMany({
    where: { workspaceId, tombstonedAt: null },
    select: { sourceId: true, lifecycle: true },
  });
  return Object.fromEntries(
    rows.map((r) => [r.sourceId.slice(prefix.length), r.lifecycle]),
  );
}

const extractions = () =>
  prisma.fileIndexJob.count({
    where: { resource: { workspaceId }, pipeline: "EXTRACT" },
  });

const runCheck = () => runDriveCatalogCheck(store(), () => true);

describe.skipIf(!enabled)("Drive catalog check on PostgreSQL", () => {
  beforeAll(async () => {
    userId = (
      await prisma.user.create({
        data: {
          name: "Catalog owner",
          email: `drive-catalog-${suffix}@example.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      })
    ).id;
    prefix = `drive/users/${userId}/`;
    workspaceId = (
      await prisma.workspace.create({ data: { userId }, select: { id: true } })
    ).id;
  });

  beforeEach(async () => {
    blobs.clear();
    forgetDriveRooms();
    await prisma.dataRoom.deleteMany({ where: { workspaceId } });
    await prisma.fileResource.deleteMany({ where: { workspaceId } });
    await prisma.fileEvidenceScope.deleteMany({ where: { workspaceId } });
  });

  afterAll(async () => {
    if (!enabled) return;
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  it("lets one holder lease a store until the lease runs out", async () => {
    const { id } = await scopeRow();
    const first = await claimDriveStoreLease(id);
    expect(first).not.toBeNull();
    expect(await claimDriveStoreLease(id)).toBeNull();

    await prisma.fileEvidenceScope.update({
      where: { id },
      data: { catalogLeaseUntil: new Date(Date.now() - 1) },
    });
    const second = await claimDriveStoreLease(id);
    expect(second).not.toBeNull();
    // The first holder lost it: it can neither renew nor write.
    expect(await first?.renew()).toBe(false);
    expect(await second?.renew()).toBe(true);
  });

  it("adopts what Blob has, activates landed reservations, then verifies", async () => {
    blobs.set(`${prefix}old.pdf`, 5); // never catalogued
    blobs.set(`${prefix}landed.pdf`, 6); // finalize never arrived
    blobs.set(`${prefix}live.pdf`, 7);
    blobs.set(`${prefix}Folder/__drive_folder__`, 0); // a folder marker, not a file
    await row("landed.pdf", FileResourceLifecycle.PENDING);
    await row("live.pdf", FileResourceLifecycle.ACTIVE);
    // Reserved two hours ago, never uploaded: settled before the check lists.
    await row("abandoned.pdf", FileResourceLifecycle.PENDING, {
      updatedAt: new Date(Date.now() - 2 * 3_600_000),
    });
    await scopeRow();
    expect(await isDriveStoreCatalogReadable(store())).toBe(false);

    expect(await runCheck()).toMatchObject({ complete: true, verified: true });

    expect(await lifecycles()).toEqual({
      "old.pdf": FileResourceLifecycle.ACTIVE,
      "landed.pdf": FileResourceLifecycle.ACTIVE,
      "live.pdf": FileResourceLifecycle.ACTIVE,
      "abandoned.pdf": FileResourceLifecycle.PENDING,
    });
    expect(await isDriveStoreCatalogReadable(store())).toBe(true);
    expect(await extractions()).toBe(2);

    // Checked again a day later, and by a search: extraction is not queued
    // a second time.
    await prisma.fileEvidenceScope.updateMany({
      where: { workspaceId },
      data: { catalogDueAt: null, backfilledAt: null },
    });
    await runCheck();
    await backfillDriveStore(store());
    expect(await extractions()).toBe(2);
  });

  it("keeps a search's adoption out while the store is leased", async () => {
    blobs.set(`${prefix}old.pdf`, 5);
    const lease = await claimDriveStoreLease((await scopeRow()).id);
    expect(lease).not.toBeNull();

    expect(await backfillDriveStore(store())).toEqual({
      scanned: 0,
      adopted: 0,
      complete: false,
    });
    // A leased store is not due.
    expect(await runCheck()).toBeNull();
    expect(await lifecycles()).toEqual({});
  });

  it("keeps a reservation tombstoned when it is deleted during listing", async () => {
    const pathname = `${prefix}landed.pdf`;
    blobs.set(pathname, 6);
    const id = await row("landed.pdf", FileResourceLifecycle.PENDING);
    await scopeRow();

    const listBlobs = vi.mocked(list).getMockImplementation()!;
    vi.mocked(list).mockImplementationOnce(async (options) => {
      const page = await listBlobs(options);
      blobs.delete(pathname);
      await tombstoneDriveUploadResource({ ...store(), pathname });
      return page;
    });

    expect(await runCheck()).toMatchObject({ complete: true, verified: true });
    expect(await lifecycles()).toEqual({});
    expect(
      await prisma.fileResource.findUnique({ where: { id } }),
    ).toMatchObject({
      lifecycle: FileResourceLifecycle.TOMBSTONED,
    });
    expect(await extractions()).toBe(0);
    expect(await isDriveStoreCatalogReadable(store())).toBe(true);
  });

  it("does not verify a store whose live row lost its bytes", async () => {
    blobs.set(`${prefix}live.pdf`, 7);
    await row("live.pdf", FileResourceLifecycle.ACTIVE);
    await row("gone.pdf", FileResourceLifecycle.ACTIVE);
    await prisma.fileEvidenceScope.update({
      where: { id: (await scopeRow()).id },
      data: {
        catalogVerifiedAt: new Date(),
        catalogDueAt: new Date(Date.now() - 1),
      },
    });

    expect(await driveStoreCatalogStatus(store())).toEqual({
      readable: true,
      due: true,
    });
    expect(await runCheck()).toMatchObject({ complete: true, verified: false });
    expect(await isDriveStoreCatalogReadable(store())).toBe(false);
  });

  it.each([false, true])(
    "waits while a data room moves (settled reservation: %s)",
    async (settledReservation) => {
      blobs.set(`${prefix}Deal/a.pdf`, 5);
      const { id } = await scopeRow();
      if (settledReservation) {
        await prisma.fileEvidenceScope.update({
          where: { id },
          data: {
            catalogVerifiedAt: new Date(Date.now() - 3 * 3_600_000),
            catalogDueAt: new Date(Date.now() + 20 * 3_600_000),
          },
        });
        await row("Deal/a.pdf", FileResourceLifecycle.PENDING, {
          updatedAt: new Date(Date.now() - 2 * 3_600_000),
        });
      }
      await prisma.dataRoom.create({
        data: {
          workspaceId,
          sourceScope: FileSourceScope.USER,
          ownerId: userId,
          folderPath: "Deal",
          createdByUserId: userId,
          token: `t-${randomUUID()}`,
          storage: DataRoomStorage.MOVING_IN,
        },
      });

      expect(await runCheck()).toMatchObject({
        complete: false,
        verified: false,
      });
      expect(await lifecycles()).toEqual(
        settledReservation
          ? { "Deal/a.pdf": FileResourceLifecycle.PENDING }
          : {},
      );
      const scope = await scopeRow();
      expect(scope.catalogLeaseId).toBeNull();
      // Due again later, so it does not hold the head of the queue.
      expect(scope.catalogDueAt?.getTime()).toBeGreaterThan(Date.now());
      expect(await runCheck()).toBeNull();
    },
  );

  it("reads rows only while no reservation is unsettled and no room moves", async () => {
    const verifiedAt = new Date(Date.now() - 3 * 3_600_000);
    const { id } = await scopeRow();
    await prisma.fileEvidenceScope.update({
      where: { id },
      data: {
        catalogVerifiedAt: verifiedAt,
        catalogDueAt: new Date(Date.now() + 3_600_000),
      },
    });
    // Settled long before that check listed: its state was final.
    await row("old-abandoned.pdf", FileResourceLifecycle.PENDING, {
      updatedAt: new Date(verifiedAt.getTime() - 2 * 3_600_000),
    });
    expect(await isDriveStoreCatalogReadable(store())).toBe(true);

    // Reserved just before that check listed: its bytes may have landed after.
    const late = await row("late.pdf", FileResourceLifecycle.PENDING, {
      updatedAt: new Date(verifiedAt.getTime() - 60_000),
    });
    expect(await isDriveStoreCatalogReadable(store())).toBe(false);
    await prisma.fileResource.delete({ where: { id: late } });
    expect(await isDriveStoreCatalogReadable(store())).toBe(true);

    // Reusing an old reservation counts as a new one.
    await prisma.fileResource.updateMany({
      where: { workspaceId, sourceId: `${prefix}old-abandoned.pdf` },
      data: { displayName: "old-abandoned.pdf" },
    });
    expect(await isDriveStoreCatalogReadable(store())).toBe(false);
  });

  it("checks a store again once its reservation settles, and lists what landed", async () => {
    blobs.set(`${prefix}landed.pdf`, 6);
    const verifiedAt = new Date(Date.now() - 3 * 3_600_000);
    const { id } = await scopeRow();
    await prisma.fileEvidenceScope.update({
      where: { id },
      data: {
        catalogVerifiedAt: verifiedAt,
        catalogDueAt: new Date(Date.now() + 20 * 3_600_000),
      },
    });
    // Uploaded after that check, finalize lost, settled now.
    await row("landed.pdf", FileResourceLifecycle.PENDING, {
      updatedAt: new Date(Date.now() - 2 * 3_600_000),
    });
    expect(await isDriveStoreCatalogReadable(store())).toBe(false);

    expect(await runCheck()).toMatchObject({ complete: true, verified: true });
    expect(await lifecycles()).toEqual({
      "landed.pdf": FileResourceLifecycle.ACTIVE,
    });
    expect(await isDriveStoreCatalogReadable(store())).toBe(true);
  });

  it("reads Blob while a data room moves", async () => {
    const { id } = await scopeRow();
    await prisma.fileEvidenceScope.update({
      where: { id },
      data: {
        catalogVerifiedAt: new Date(),
        catalogDueAt: new Date(Date.now() + 3_600_000),
      },
    });
    const room = await prisma.dataRoom.create({
      data: {
        workspaceId,
        sourceScope: FileSourceScope.USER,
        ownerId: userId,
        folderPath: "Deal",
        createdByUserId: userId,
        token: `t-${randomUUID()}`,
        storage: DataRoomStorage.PRIVATE,
      },
    });
    expect(await isDriveStoreCatalogReadable(store())).toBe(true);
    for (const storage of [
      DataRoomStorage.MOVING_IN,
      DataRoomStorage.MOVING_OUT,
    ]) {
      await prisma.dataRoom.update({
        where: { id: room.id },
        data: { storage },
      });
      forgetDriveRooms();
      expect(await isDriveStoreCatalogReadable(store())).toBe(false);
    }
  });

  it("writes nothing for a holder that lost the lease", async () => {
    blobs.set(`${prefix}old.pdf`, 5);
    const { id } = await scopeRow();
    const lease = await claimDriveStoreLease(id);
    await prisma.fileEvidenceScope.update({
      where: { id },
      data: { catalogLeaseUntil: new Date(Date.now() - 1) },
    });
    expect(await claimDriveStoreLease(id)).not.toBeNull();

    await expect(
      adoptUnderDriveStoreLease(lease!, {
        key: { ...store(), pathname: `${prefix}old.pdf` },
        displayName: "old.pdf",
        mimeType: null,
        sizeBytes: 5,
        uploadedAt: new Date(),
      }),
    ).rejects.toBeInstanceOf(DriveStoreLeaseLostError);
    expect(await lifecycles()).toEqual({});
    expect(await extractions()).toBe(0);
  });

  it("activates a reservation and queues its current revision together", async () => {
    blobs.set(`${prefix}reused.pdf`, 6);
    // A reservation reused once: its bytes are revision 2.
    const resourceId = await row("reused.pdf", FileResourceLifecycle.PENDING, {
      revision: 2,
    });
    await scopeRow();

    // The enqueue fails once: the activation rolls back with it.
    vi.mocked(indexJobs.enqueueFileIndexJob).mockRejectedValueOnce(
      new Error("queue down"),
    );
    expectCoreLog(
      "warn",
      "Could not check a Drive store's catalog against Blob",
    );
    await runCheck();
    expect(await lifecycles()).toEqual({
      "reused.pdf": FileResourceLifecycle.PENDING,
    });
    expect(await extractions()).toBe(0);

    // The retry activates it and queues revision 2.
    await prisma.fileEvidenceScope.updateMany({
      where: { workspaceId },
      data: { catalogDueAt: null },
    });
    await runCheck();
    expect(await lifecycles()).toEqual({
      "reused.pdf": FileResourceLifecycle.ACTIVE,
    });
    expect(
      await prisma.fileIndexJob.findMany({
        where: { resourceId, pipeline: "EXTRACT" },
        select: { contentRevision: true },
      }),
    ).toEqual([{ contentRevision: 2 }]);
  });

  it("checks only the visited store and adopts each object once", async () => {
    blobs.set(`${prefix}old.pdf`, 5);
    await scopeRow();
    const orgId = `org-${suffix}`;
    const unvisited = await prisma.fileEvidenceScope.create({
      data: {
        workspaceId,
        sourceKind: FileSourceKind.DRIVE_UPLOAD,
        sourceScope: FileSourceScope.ORGANIZATION,
        sourceId: orgId,
        actorKinds: [],
      },
    });

    const results = await Promise.all([runCheck(), runCheck()]);
    expect(results.filter(Boolean)).toEqual([
      {
        complete: true,
        objects: 1,
        adopted: 1,
        missingBytes: 0,
        verified: true,
      },
    ]);
    expect(await extractions()).toBe(1);
    expect(
      await prisma.fileEvidenceScope.findUnique({
        where: { id: unvisited.id },
      }),
    ).toMatchObject({ catalogVerifiedAt: null, catalogDueAt: null });
  });

  it("finishes a catalog across visits and accounts for changes behind the cursor", async () => {
    const { id } = await scopeRow();
    for (let i = 0; i < 101; i += 1) {
      blobs.set(`${prefix}file-${String(i).padStart(3, "0")}.pdf`, 5);
    }
    const makeDue = () =>
      prisma.fileEvidenceScope.update({
        where: { id },
        data: { catalogDueAt: new Date(Date.now() - 1) },
      });

    expect(await runCheck()).toMatchObject({
      complete: false,
      adopted: 50,
      verified: false,
    });
    expect(await runCheck()).toBeNull();
    const jobs = await prisma.fileIndexJob.findMany({
      where: { resource: { workspaceId }, pipeline: "EXTRACT" },
      orderBy: { runAfter: "asc" },
      select: { runAfter: true },
    });
    expect(jobs).toHaveLength(50);
    expect(jobs.at(-1)!.runAfter.getTime() - jobs[0]!.runAfter.getTime()).toBe(
      490_000,
    );

    const deleted = `${prefix}file-000.pdf`;
    blobs.delete(deleted);
    await tombstoneDriveUploadResource({ ...store(), pathname: deleted });
    await row("a-new-upload.pdf", FileResourceLifecycle.PENDING);
    blobs.set(`${prefix}a-new-upload.pdf`, 6);

    const progress = (await scopeRow()).catalogScan;
    vi.mocked(list).mockRejectedValueOnce(new Error("Blob unavailable"));
    expectCoreLog(
      "warn",
      "Could not check a Drive store's catalog against Blob",
    );
    await makeDue();
    expect(await runCheck()).toBeNull();
    expect((await scopeRow()).catalogScan).toEqual(progress);
    expect(await runCheck()).toBeNull();

    await makeDue();
    expect(await runCheck()).toMatchObject({
      complete: false,
      adopted: 50,
      verified: false,
    });
    await makeDue();
    expect(await runCheck()).toMatchObject({
      complete: true,
      adopted: 1,
      verified: true,
    });
    expect(await isDriveStoreCatalogReadable(store())).toBe(false);
    expect(await extractions()).toBe(101);
    expect(await lifecycles()).not.toHaveProperty("file-000.pdf");

    await makeDue();
    expect(await runCheck()).toMatchObject({
      complete: true,
      adopted: 1,
      verified: true,
    });
    expect(await isDriveStoreCatalogReadable(store())).toBe(true);
    expect(await extractions()).toBe(102);
  });

  it("verifies a large cataloged store in one visit", async () => {
    // A visit runs page by page until its time budget ends, not a fixed slice.
    for (let i = 0; i < 160; i += 1) {
      const file = `file-${String(i).padStart(3, "0")}.pdf`;
      blobs.set(`${prefix}${file}`, 5);
      await row(file, FileResourceLifecycle.ACTIVE);
    }
    expect(await runCheck()).toMatchObject({
      complete: true,
      objects: 160,
      adopted: 0,
      verified: true,
    });
    expect(await isDriveStoreCatalogReadable(store())).toBe(true);
  });

  it("confirms every row written behind the cursor in one visit", async () => {
    const { id } = await scopeRow();
    for (let i = 0; i < 60; i += 1) {
      const file = `late-${String(i).padStart(3, "0")}.pdf`;
      blobs.set(`${prefix}${file}`, 5);
      await row(file, FileResourceLifecycle.ACTIVE);
    }
    // The listing already passed these pathnames; only HEAD can confirm them.
    await prisma.fileEvidenceScope.update({
      where: { id },
      data: {
        catalogScan: {
          id: randomUUID(),
          startedAt: new Date().toISOString(),
          cursor: null,
          listed: true,
        },
      },
    });
    expect(await runCheck()).toMatchObject({
      complete: true,
      verified: true,
    });
  });

  it("keeps a large verified store readable across daily refresh slices", async () => {
    const { id } = await scopeRow();
    const previous = new Date(Date.now() - 25 * 3_600_000);
    for (let i = 0; i < 51; i += 1) {
      const file = `file-${String(i).padStart(3, "0")}.pdf`;
      blobs.set(`${prefix}${file}`, 5);
      await row(file, FileResourceLifecycle.ACTIVE);
    }
    await prisma.fileEvidenceScope.update({
      where: { id },
      data: {
        catalogVerifiedAt: previous,
        catalogDueAt: new Date(Date.now() - 1),
      },
    });
    expect(await driveStoreCatalogStatus(store())).toEqual({
      readable: true,
      due: true,
    });
    // The visit's time budget ends on the second page.
    let steps = 30;
    expect(
      await runDriveCatalogCheck(store(), () => steps-- > 0),
    ).toMatchObject({ complete: false, adopted: 0 });
    expect(await driveStoreCatalogStatus(store())).toEqual({
      readable: true,
      due: false,
    });
    expect((await scopeRow()).catalogVerifiedAt).toEqual(previous);
    expect(await runCheck()).toBeNull();

    await prisma.fileEvidenceScope.update({
      where: { id },
      data: { catalogDueAt: new Date(Date.now() - 1) },
    });
    expect(await runCheck()).toMatchObject({
      complete: true,
      verified: true,
      adopted: 0,
    });
    expect((await scopeRow()).catalogVerifiedAt!.getTime()).toBeGreaterThan(
      previous.getTime(),
    );
    expect(await extractions()).toBe(0);
  });

  it("fences an uncataloged delete and drops a rejected cursor without clearing verification", async () => {
    const { id } = await scopeRow();
    for (let i = 0; i < 51; i += 1) {
      blobs.set(`${prefix}file-${String(i).padStart(3, "0")}.pdf`, 5);
    }
    expect(await runCheck()).toMatchObject({ complete: false, adopted: 50 });
    const checkpoint = (await scopeRow()).catalogScan;
    const verifiedAt = new Date();
    const { catalogDueAt } = await prisma.fileEvidenceScope.update({
      where: { id },
      data: {
        catalogVerifiedAt: verifiedAt,
        catalogDueAt: new Date(Date.now() - 1),
      },
    });
    const lease = await claimDriveStoreLease(id);
    const pathname = `${prefix}file-050.pdf`;
    blobs.delete(pathname);
    await tombstoneDriveUploadResource({ ...store(), pathname });
    expect(await lease?.renew()).toBe(false);
    expect(await scopeRow()).toMatchObject({
      catalogScan: checkpoint,
      catalogVerifiedAt: verifiedAt,
      catalogDueAt,
    });

    vi.mocked(list).mockRejectedValueOnce(
      new BlobError("Invalid pagination cursor"),
    );
    expect(await runCheck()).toMatchObject({ complete: false });
    expect(await scopeRow()).toMatchObject({
      catalogScan: null,
      catalogVerifiedAt: verifiedAt,
    });
    expect(await isDriveStoreCatalogReadable(store())).toBe(true);
    await prisma.fileEvidenceScope.update({
      where: { id },
      data: { catalogDueAt: new Date(Date.now() - 1) },
    });
    expect(await runCheck()).toMatchObject({
      complete: true,
      verified: true,
      adopted: 0,
    });
    expect(await extractions()).toBe(50);
  });

  it("restarts when an uncataloged file moves behind the saved cursor", async () => {
    const { id } = await scopeRow();
    for (let i = 0; i < 51; i += 1) {
      blobs.set(`${prefix}file-${String(i).padStart(3, "0")}.pdf`, 5);
    }
    expect(await runCheck()).toMatchObject({ complete: false, adopted: 50 });
    const fromPathname = `${prefix}file-050.pdf`;
    const toPathname = `${prefix}a-moved.pdf`;
    blobs.delete(fromPathname);
    blobs.set(toPathname, 5);
    await renameDriveUploadResource({
      ...store(),
      fromPathname,
      toPathname,
      displayName: "a-moved.pdf",
    });
    expect(await runCheck()).toBeNull();
    await prisma.fileEvidenceScope.update({
      where: { id },
      data: { catalogDueAt: new Date(Date.now() - 1) },
    });
    expect(await runCheck()).toMatchObject({ complete: true, adopted: 1 });
    expect((await lifecycles())["a-moved.pdf"]).toBe(
      FileResourceLifecycle.ACTIVE,
    );
  });

  it("aborts a stalled Blob call at the deadline and keeps the checkpoint", async () => {
    for (let i = 0; i < 30; i += 1) {
      const file = `file-${String(i).padStart(3, "0")}.pdf`;
      blobs.set(`${prefix}${file}`, 5);
      await row(file, FileResourceLifecycle.ACTIVE);
    }
    const deadline = new AbortController();
    const listBlobs = vi.mocked(list).getMockImplementation()!;
    vi.mocked(list)
      .mockImplementationOnce(listBlobs)
      .mockImplementationOnce(
        (options) =>
          new Promise((_, reject) => {
            // Blob stalls; only the deadline's signal ends the call.
            options?.abortSignal?.addEventListener("abort", () =>
              reject(options.abortSignal?.reason),
            );
            deadline.abort();
          }),
      );
    const check = runDriveCatalogCheck(store(), () => true, deadline.signal);
    const stalled = new Promise((resolve) =>
      setTimeout(() => resolve("stalled"), 2_000),
    );
    expect(await Promise.race([check, stalled])).toBeNull();
    const scope = await scopeRow();
    expect(scope).toMatchObject({ catalogLeaseId: null });
    expect(scope.catalogScan).toMatchObject({ listed: false });
    expect(scope.catalogDueAt!.getTime()).toBeLessThan(
      Date.now() + 16 * 60_000,
    );
  });

  it("schedules each extraction after its enqueue, 10 s apart", async () => {
    for (let i = 0; i < 50; i += 1) {
      blobs.set(`${prefix}file-${String(i).padStart(3, "0")}.pdf`, 5);
    }
    const listBlobs = vi.mocked(list).getMockImplementation()!;
    const realNow = Date.now;
    // The second page lists ten minutes into the walk.
    vi.mocked(list)
      .mockImplementationOnce(listBlobs)
      .mockImplementationOnce((options) => {
        const later = realNow() + 600_000;
        vi.spyOn(Date, "now").mockImplementation(() => later);
        return listBlobs(options);
      });
    const enqueued: { at: number; runAfter: number }[] = [];
    const actual = await vi.importActual<typeof indexJobs>(
      "@/lib/files/index-jobs",
    );
    vi.mocked(indexJobs.enqueueFileIndexJob).mockImplementation(
      async (input, client) => {
        enqueued.push({ at: Date.now(), runAfter: input.runAfter!.getTime() });
        return actual.enqueueFileIndexJob(input, client);
      },
    );
    try {
      expect(await runCheck()).toMatchObject({ adopted: 50 });
    } finally {
      vi.restoreAllMocks();
    }
    expect(enqueued).toHaveLength(50);
    for (const [index, job] of enqueued.entries()) {
      // Set just before the adoption's transaction enqueues it.
      expect(job.runAfter).toBeGreaterThanOrEqual(job.at - 1_000);
      if (index > 0)
        expect(
          job.runAfter - enqueued[index - 1]!.runAfter,
        ).toBeGreaterThanOrEqual(10_000);
    }
  });

  it("adopts at most 50 per visit when a page holds more than 25", async () => {
    const { id } = await scopeRow();
    for (let i = 0; i < 51; i += 1) {
      blobs.set(`${prefix}file-${String(i).padStart(3, "0")}.pdf`, 5);
    }
    const listBlobs = vi.mocked(list).getMockImplementation()!;
    // A chained listing fills a page from both stores: 25 public + 1 private.
    vi.mocked(list)
      .mockImplementationOnce(listBlobs)
      .mockImplementationOnce((options) =>
        listBlobs({ ...options!, limit: 26 }),
      );
    expect(await runCheck()).toMatchObject({ complete: false, adopted: 50 });
    expect(await extractions()).toBe(50);
    await prisma.fileEvidenceScope.update({
      where: { id },
      data: { catalogDueAt: new Date(Date.now() - 1) },
    });
    expect(await runCheck()).toMatchObject({
      complete: true,
      adopted: 1,
      verified: true,
    });
  });

  it("keeps prior adoptions when a check runs out of time", async () => {
    blobs.set(`${prefix}a.pdf`, 5);
    blobs.set(`${prefix}b.pdf`, 5);
    const { id } = await scopeRow();
    let remainingSteps = 4;
    expect(
      await runDriveCatalogCheck(store(), () => remainingSteps-- > 0),
    ).toMatchObject({ complete: false, adopted: 1, verified: false });
    expect(await isDriveStoreCatalogReadable(store())).toBe(false);
    expect(await runCheck()).toBeNull();

    await prisma.fileEvidenceScope.update({
      where: { id },
      data: { catalogDueAt: new Date(Date.now() - 1) },
    });
    expect(await runCheck()).toMatchObject({
      complete: true,
      adopted: 1,
      verified: true,
    });
    expect(await extractions()).toBe(2);
  });
});
