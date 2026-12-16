import { randomUUID } from "node:crypto";

import {
  DataRoomStorage,
  FileResourceLifecycle,
  FileSourceKind,
  FileSourceScope,
} from "@sokosumi/database";
import {
  buildOrganizationDriveFolderPrefix,
  buildUserDriveFolderPrefix,
  isDriveFolderMarker,
} from "@sokosumi/utils";

import prisma from "@/lib/db/prisma";
import { driveHead, driveList, driveRoomsOf } from "@/lib/drive-blob";
import { recordCoreWarning } from "@/lib/evlog";
import { ensureEvidenceScope } from "@/lib/files/evidence-scope";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { adoptDriveUploadResource } from "@/services/file-catalog.service";

/**
 * Proves a Drive store's catalog rows match Blob, so Drive Recents can read
 * the rows newest first instead of walking Blob in pathname order.
 *
 * A check holds the store's lease (`catalogLeaseId`), so it never overlaps
 * another check or a search's adoption: each file is adopted, and its paid
 * extraction queued, once. It lists the whole store, adopts objects without a
 * row, activates reservations whose bytes landed (a lost finalize), and then
 * sets `catalogVerifiedAt` only when every live row still has bytes.
 */

/** How long a lease lasts without renewal. Renewed on every page and write. */
export const DRIVE_CATALOG_LEASE_MS = 5 * 60 * 1000;
/** A checked store is checked again after this, to catch drift. */
export const DRIVE_CATALOG_RECHECK_MS = 24 * 60 * 60 * 1000;
/** A check that threw is tried again after this. */
const RETRY_AFTER_FAILURE_MS = 60 * 60 * 1000;
const LIST_PAGE_SIZE = 1_000;
/** A larger store stays on Blob: the check would not finish in one run. */
const MAX_LIST_PAGES = 100;
/** Live rows Blob did not list, looked up one by one before giving up. */
const MAX_MISSING_LOOKUPS = 50;

export interface DriveStoreKey {
  workspaceId: string;
  scope: "user" | "organization";
  ownerId: string;
}

interface StoreRow {
  id: string;
  workspaceId: string;
  sourceScope: FileSourceScope;
  sourceId: string;
}

export interface DriveStoreLease {
  scopeId: string;
  leaseId: string;
  /** False once another holder took the store over. */
  renew(): Promise<boolean>;
}

function scopeOf(sourceScope: FileSourceScope): "user" | "organization" {
  return sourceScope === FileSourceScope.USER ? "user" : "organization";
}

export function driveStorePrefix(
  scope: "user" | "organization",
  ownerId: string,
): string {
  return scope === "user"
    ? buildUserDriveFolderPrefix(ownerId, "")
    : buildOrganizationDriveFolderPrefix(ownerId, "");
}

/** Take the store's lease when nobody holds it, or theirs has run out. */
export async function claimDriveStoreLease(
  scopeId: string,
): Promise<DriveStoreLease | null> {
  const leaseId = randomUUID();
  const now = new Date();
  const { count } = await prisma.fileEvidenceScope.updateMany({
    where: {
      id: scopeId,
      OR: [{ catalogLeaseUntil: null }, { catalogLeaseUntil: { lt: now } }],
    },
    data: {
      catalogLeaseId: leaseId,
      catalogLeaseUntil: new Date(now.getTime() + DRIVE_CATALOG_LEASE_MS),
    },
  });
  if (count !== 1) return null;
  return {
    scopeId,
    leaseId,
    renew: async () =>
      (
        await prisma.fileEvidenceScope.updateMany({
          where: { id: scopeId, catalogLeaseId: leaseId },
          data: {
            catalogLeaseUntil: new Date(Date.now() + DRIVE_CATALOG_LEASE_MS),
          },
        })
      ).count === 1,
  };
}

/** Give the lease back, writing `data` only while it is still ours. */
export async function releaseDriveStoreLease(
  lease: DriveStoreLease,
  data: {
    catalogCheckedAt?: Date;
    catalogVerifiedAt?: Date | null;
    backfilledAt?: Date;
    backfillCursor?: null;
  } = {},
): Promise<void> {
  await prisma.fileEvidenceScope.updateMany({
    where: { id: lease.scopeId, catalogLeaseId: lease.leaseId },
    data: { ...data, catalogLeaseId: null, catalogLeaseUntil: null },
  });
}

/**
 * Run `work` under the store's lease, or skip it when someone holds it. The
 * store's scope row is made here, which also queues it for its first check.
 */
export async function withDriveStoreLease<T>(
  key: DriveStoreKey,
  work: (lease: DriveStoreLease) => Promise<T>,
): Promise<{ held: false } | { held: true; result: T }> {
  const scope = await ensureEvidenceScope({
    workspaceId: key.workspaceId,
    sourceKind: FileSourceKind.DRIVE_UPLOAD,
    sourceScope:
      key.scope === "user"
        ? FileSourceScope.USER
        : FileSourceScope.ORGANIZATION,
    sourceId: key.ownerId,
  });
  const lease = await claimDriveStoreLease(scope.id);
  if (!lease) return { held: false };
  try {
    return { held: true, result: await work(lease) };
  } finally {
    await releaseDriveStoreLease(lease);
  }
}

/** Whether Recents may read this store's rows instead of Blob. */
export async function isDriveStoreCatalogVerified(
  key: DriveStoreKey,
): Promise<boolean> {
  const sourceScope =
    key.scope === "user" ? FileSourceScope.USER : FileSourceScope.ORGANIZATION;
  const scope = await prisma.fileEvidenceScope.findUnique({
    where: {
      workspaceId_sourceKind_sourceScope_sourceId: {
        workspaceId: key.workspaceId,
        sourceKind: FileSourceKind.DRIVE_UPLOAD,
        sourceScope,
        sourceId: key.ownerId,
      },
    },
    select: { catalogVerifiedAt: true },
  });
  if (scope) return scope.catalogVerifiedAt !== null;
  // Queue the store for its first check; a race with a writer is harmless.
  await ensureEvidenceScope({
    workspaceId: key.workspaceId,
    sourceKind: FileSourceKind.DRIVE_UPLOAD,
    sourceScope,
    sourceId: key.ownerId,
  }).catch(() => undefined);
  return false;
}

export interface DriveCatalogCheckResult {
  /** False when the run stopped before a verdict: nothing was recorded. */
  complete: boolean;
  objects: number;
  adopted: number;
  /** Live rows whose bytes Blob does not have. */
  missingBytes: number;
  verified: boolean;
}

/** Check one store under `lease`. Records the verdict and releases nothing. */
export async function checkDriveStoreCatalog(
  store: StoreRow,
  lease: DriveStoreLease,
  options: { shouldContinue?: () => boolean } = {},
): Promise<DriveCatalogCheckResult> {
  const shouldContinue = options.shouldContinue ?? (() => true);
  const scope = scopeOf(store.sourceScope);
  const prefix = driveStorePrefix(scope, store.sourceId);
  const incomplete = {
    complete: false,
    objects: 0,
    adopted: 0,
    missingBytes: 0,
    verified: false,
  };

  // A room that is moving has its bytes in both stores, listed merged and
  // capped: wait until it settles.
  const rooms = await driveRoomsOf(store.sourceScope, store.sourceId);
  if (rooms.some((room) => room.storage !== DataRoomStorage.PRIVATE))
    return incomplete;

  // Rows first: a file deleted while Blob is listed still has its live row
  // here, so it is not adopted again; one written meanwhile is found by
  // `adoptDriveUploadResource` itself.
  const liveRows = () =>
    prisma.fileResource
      .findMany({
        where: {
          workspaceId: store.workspaceId,
          sourceKind: FileSourceKind.DRIVE_UPLOAD,
          sourceScope: store.sourceScope,
          tombstonedAt: null,
        },
        select: { sourceId: true, lifecycle: true },
      })
      .then((found) => found.filter((row) => row.sourceId.startsWith(prefix)));
  const rows = await liveRows();
  const lifecycleOf = new Map(rows.map((row) => [row.sourceId, row.lifecycle]));

  const objects = new Map<string, { size: number; uploadedAt: Date }>();
  let cursor: string | undefined;
  for (let page = 0; ; page += 1) {
    if (page === MAX_LIST_PAGES || !shouldContinue()) return incomplete;
    if (!(await lease.renew())) return incomplete;
    const listed = await driveList({ prefix, cursor, limit: LIST_PAGE_SIZE });
    for (const blob of listed.blobs)
      if (!isDriveFolderMarker(blob.pathname))
        objects.set(blob.pathname, {
          size: blob.size,
          uploadedAt: blob.uploadedAt,
        });
    if (!listed.hasMore) break;
    cursor = listed.cursor;
  }

  // Adopt each object with no row, and activate a reservation whose bytes
  // landed. Both queue extraction, once: the lease keeps a second adoption
  // out, and a later check finds the row active.
  let adopted = 0;
  for (const [pathname, blob] of objects) {
    const lifecycle = lifecycleOf.get(pathname);
    if (lifecycle === FileResourceLifecycle.ACTIVE) continue;
    if (!shouldContinue() || !(await lease.renew())) return incomplete;
    await adoptDriveUploadResource({
      key: {
        workspaceId: store.workspaceId,
        scope,
        ownerId: store.sourceId,
        pathname,
      },
      displayName: pathname.split("/").pop() ?? pathname,
      mimeType: null,
      sizeBytes: blob.size,
      uploadedAt: blob.uploadedAt,
    });
    adopted += 1;
  }

  // A live row Blob did not list was written or moved during the listing, or
  // its bytes are gone. Look again before calling it missing.
  let missingBytes = 0;
  let lookups = 0;
  for (const row of await liveRows()) {
    if (row.lifecycle !== FileResourceLifecycle.ACTIVE) continue;
    if (objects.has(row.sourceId)) continue;
    if (lookups === MAX_MISSING_LOOKUPS) {
      missingBytes += 1;
      continue;
    }
    lookups += 1;
    if (!(await driveHead(row.sourceId))) missingBytes += 1;
  }

  const now = new Date();
  const verified = missingBytes === 0;
  await releaseDriveStoreLease(lease, {
    catalogCheckedAt: now,
    catalogVerifiedAt: verified ? now : null,
    // The listing ran to its end, so adoption is complete as well.
    backfilledAt: now,
    backfillCursor: null,
  });
  return {
    complete: true,
    objects: objects.size,
    adopted,
    missingBytes,
    verified,
  };
}

/** The cron: check due stores, least recently checked first. */
export async function runDriveCatalogChecks(options: {
  shouldContinue: () => boolean;
  limit?: number;
  /** One workspace's stores only, for a test sharing its database. */
  workspaceId?: string;
}): Promise<{ checked: number; verified: number; skipped: number }> {
  const due = await prisma.fileEvidenceScope.findMany({
    where: {
      sourceKind: FileSourceKind.DRIVE_UPLOAD,
      ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}),
      OR: [
        { catalogCheckedAt: null },
        {
          catalogCheckedAt: {
            lt: new Date(Date.now() - DRIVE_CATALOG_RECHECK_MS),
          },
        },
      ],
    },
    orderBy: { catalogCheckedAt: { sort: "asc", nulls: "first" } },
    take: options.limit ?? 20,
    select: { id: true, workspaceId: true, sourceScope: true, sourceId: true },
  });

  let checked = 0;
  let verified = 0;
  let skipped = 0;
  for (const store of due) {
    if (!options.shouldContinue()) break;
    const lease = await claimDriveStoreLease(store.id);
    if (!lease) {
      skipped += 1;
      continue;
    }
    try {
      const result = await checkDriveStoreCatalog(store, lease, options);
      if (result.complete) checked += 1;
      else skipped += 1;
      if (result.verified) verified += 1;
    } catch (error) {
      recordCoreWarning(
        {
          operation: "drive_catalog_check",
          workspace: { id: store.workspaceId },
        },
        {
          message: "Could not check a Drive store's catalog against Blob",
          why: "Listing Blob or recording the catalog failed",
          fix: "Recents keeps its last verdict for this store and the check runs again within the hour. If it keeps failing, look up the error name and code under failure.",
        },
        {
          driveStore: { scope: scopeOf(store.sourceScope) },
          failure: messageSafeErrorFields(error),
        },
      );
      // Again within the hour, not on every tick ahead of other stores.
      await releaseDriveStoreLease(lease, {
        catalogCheckedAt: new Date(
          Date.now() - DRIVE_CATALOG_RECHECK_MS + RETRY_AFTER_FAILURE_MS,
        ),
      });
      continue;
    } finally {
      // A check that stopped early gives the store back without a verdict.
      await releaseDriveStoreLease(lease);
    }
  }
  return { checked, verified, skipped };
}
