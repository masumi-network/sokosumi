import { randomUUID } from "node:crypto";

import {
  DataRoomStorage,
  FileResourceLifecycle,
  FileSourceKind,
  FileSourceScope,
} from "@sokosumi/database";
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
vi.mock("@vercel/blob", () => ({
  BlobNotFoundError,
  list: vi.fn(async ({ prefix }: { prefix: string }) => ({
    blobs: [...blobs]
      .filter(([pathname]) => pathname.startsWith(prefix))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([pathname, size]) => ({
        pathname,
        size,
        url: `https://store.public.blob.vercel-storage.com/${pathname}`,
        uploadedAt: new Date("2026-01-01T00:00:00.000Z"),
      })),
    hasMore: false,
  })),
  head: vi.fn(async (pathname: string) => {
    const size = blobs.get(pathname);
    if (size === undefined) throw new BlobNotFoundError();
    return { pathname, size, url: `https://store/${pathname}` };
  }),
}));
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

import prisma from "@/lib/db/prisma";
import { forgetDriveRooms } from "@/lib/drive-blob";
import {
  claimDriveStoreLease,
  isDriveStoreCatalogVerified,
  runDriveCatalogChecks,
} from "@/services/drive-catalog-check.service";
import { backfillDriveStore } from "@/services/file-backfill.service";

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

async function row(path: string, lifecycle: FileResourceLifecycle) {
  const sourceId = `${prefix}${path}`;
  await prisma.fileResource.create({
    data: {
      workspaceId,
      sourceKind: FileSourceKind.DRIVE_UPLOAD,
      sourceScope: FileSourceScope.USER,
      sourceId,
      ownerUserId: userId,
      displayName: path,
      normalizedName: path.toLowerCase(),
      lifecycle,
      versions: { create: { revision: 1, objectKey: sourceId } },
    },
  });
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

const runAll = () =>
  runDriveCatalogChecks({ shouldContinue: () => true, workspaceId });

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
    await row("abandoned.pdf", FileResourceLifecycle.PENDING); // no bytes
    await scopeRow();
    expect(await isDriveStoreCatalogVerified(store())).toBe(false);

    expect(await runAll()).toEqual({ checked: 1, verified: 1, skipped: 0 });

    expect(await lifecycles()).toEqual({
      "old.pdf": FileResourceLifecycle.ACTIVE,
      "landed.pdf": FileResourceLifecycle.ACTIVE,
      "live.pdf": FileResourceLifecycle.ACTIVE,
      "abandoned.pdf": FileResourceLifecycle.PENDING,
    });
    expect(await isDriveStoreCatalogVerified(store())).toBe(true);
    expect(await extractions()).toBe(2);

    // Checked again a day later, and by a search: extraction is not queued
    // a second time.
    await prisma.fileEvidenceScope.updateMany({
      where: { workspaceId },
      data: { catalogCheckedAt: new Date(0), backfilledAt: null },
    });
    await runAll();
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
    expect(await runAll()).toEqual({ checked: 0, verified: 0, skipped: 1 });
    expect(await lifecycles()).toEqual({});
  });

  it("does not verify a store whose live row lost its bytes", async () => {
    blobs.set(`${prefix}live.pdf`, 7);
    await row("live.pdf", FileResourceLifecycle.ACTIVE);
    await row("gone.pdf", FileResourceLifecycle.ACTIVE);
    await prisma.fileEvidenceScope.update({
      where: { id: (await scopeRow()).id },
      data: { catalogVerifiedAt: new Date() },
    });

    expect(await runAll()).toEqual({ checked: 1, verified: 0, skipped: 0 });
    expect(await isDriveStoreCatalogVerified(store())).toBe(false);
  });

  it("waits while a data room moves", async () => {
    blobs.set(`${prefix}Deal/a.pdf`, 5);
    await scopeRow();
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

    expect(await runAll()).toEqual({ checked: 0, verified: 0, skipped: 1 });
    expect(await lifecycles()).toEqual({});
    const scope = await scopeRow();
    expect(scope.catalogCheckedAt).toBeNull();
    expect(scope.catalogLeaseId).toBeNull();
  });
});
