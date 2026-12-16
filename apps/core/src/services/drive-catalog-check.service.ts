import { randomUUID } from "node:crypto";

import {
  DataRoomStorage,
  FileResourceLifecycle,
  FileSourceKind,
  FileSourceScope,
} from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";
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
 * Recents reads the rows only while the store is readable
 * (`isDriveStoreCatalogReadable`): the last check passed, no reservation is
 * unresolved since it listed, and no data room is moving. Anything else reads
 * Blob, so the read path never looks up bytes or guesses an address.
 *
 * A check holds the store's lease. Each adoption checks the lease in its own
 * transaction (a fence), so a holder that lost it writes nothing, and each
 * file's paid extraction is queued once, with its activation.
 */

/** How long a lease lasts without renewal. Renewed on every page and write. */
export const DRIVE_CATALOG_LEASE_MS = 5 * 60 * 1000;
/**
 * Far above an upload grant's 15 minutes: a reservation this old has its bytes
 * or never will, so a check that listed after it saw its final state.
 */
export const DRIVE_RESERVATION_SETTLE_MS = 60 * 60 * 1000;
/** A verified store is checked again after this, to catch drift. */
const RECHECK_MS = 24 * 60 * 60 * 1000;
/** A check that found rows without bytes, or threw, runs again after this. */
const RETRY_MS = 60 * 60 * 1000;
/** A check that stopped early (time, a moving room) resumes after this. */
const RESUME_MS = 15 * 60 * 1000;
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

/** A write found the lease gone: whoever holds it now owns the store. */
export class DriveStoreLeaseLostError extends Error {}

function sourceScopeOf(scope: "user" | "organization"): FileSourceScope {
  return scope === "user" ? FileSourceScope.USER : FileSourceScope.ORGANIZATION;
}

function scopeOf(sourceScope: FileSourceScope): "user" | "organization" {
  return sourceScope === FileSourceScope.USER ? "user" : "organization";
}

const utc = (date: Date) =>
  PrismaRaw.sql`(${date.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;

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
  data: { catalogDueAt?: Date; catalogVerifiedAt?: Date | null } = {},
): Promise<void> {
  await prisma.fileEvidenceScope.updateMany({
    where: { id: lease.scopeId, catalogLeaseId: lease.leaseId },
    data: { ...data, catalogLeaseId: null, catalogLeaseUntil: null },
  });
}

/**
 * Adopt one object only while `lease` is held. The lease check, the row and
 * its extraction job commit together; the check locks the scope row, so a
 * takeover waits for this write and this write fails after one.
 */
export async function adoptUnderDriveStoreLease(
  lease: DriveStoreLease,
  input: Omit<Parameters<typeof adoptDriveUploadResource>[0], "client">,
): Promise<string | null> {
  return prisma.$transaction(async (client) => {
    const fenced = await client.fileEvidenceScope.updateMany({
      where: { id: lease.scopeId, catalogLeaseId: lease.leaseId },
      data: {
        catalogLeaseUntil: new Date(Date.now() + DRIVE_CATALOG_LEASE_MS),
      },
    });
    if (fenced.count !== 1) throw new DriveStoreLeaseLostError();
    return adoptDriveUploadResource({ ...input, client });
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
    sourceScope: sourceScopeOf(key.scope),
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

/** A reservation made or reused since `fes`'s verified listing, less the settle window. */
const unsettledReservation = PrismaRaw.sql`
  SELECT 1 FROM ${sharedTable("file_resource")} fr
  WHERE fr."workspaceId" = fes."workspaceId"
    AND fr."sourceKind" = fes."sourceKind"
    AND fr."sourceScope" = fes."sourceScope"
    AND fr.lifecycle = 'PENDING'::${sharedType("FileResourceLifecycle")}
    AND fr."updatedAt" > fes."catalogVerifiedAt" - make_interval(secs => ${DRIVE_RESERVATION_SETTLE_MS / 1000})
`;

/**
 * Whether Recents may read this store's rows: verified by a check, with no
 * reservation made or reused within the settle window before that check
 * listed (its bytes may have landed after), and no data room moving (its
 * bytes sit in either store). One statement plus the cached room list.
 */
export async function isDriveStoreCatalogReadable(
  key: DriveStoreKey,
): Promise<boolean> {
  const sourceScope = sourceScopeOf(key.scope);
  const [found] = await prisma.$queryRaw<{ readable: boolean }[]>`
    SELECT fes."catalogVerifiedAt" IS NOT NULL
      AND NOT EXISTS (${unsettledReservation}) AS readable
    FROM ${sharedTable("file_evidence_scope")} fes
    WHERE fes."workspaceId" = ${key.workspaceId}::uuid
      AND fes."sourceKind" = ${FileSourceKind.DRIVE_UPLOAD}::${sharedType("FileSourceKind")}
      AND fes."sourceScope" = ${sourceScope}::${sharedType("FileSourceScope")}
      AND fes."sourceId" = ${key.ownerId}
  `;
  if (!found) {
    // Queue the store for its first check; a race with a writer is harmless.
    await ensureEvidenceScope({
      workspaceId: key.workspaceId,
      sourceKind: FileSourceKind.DRIVE_UPLOAD,
      sourceScope,
      sourceId: key.ownerId,
    }).catch(() => undefined);
    return false;
  }
  if (!found.readable) return false;
  const rooms = await driveRoomsOf(sourceScope, key.ownerId);
  return rooms.every((room) => room.storage === DataRoomStorage.PRIVATE);
}

export interface DriveCatalogCheckResult {
  /** False when the run stopped before a verdict. */
  complete: boolean;
  objects: number;
  adopted: number;
  /** Live rows whose bytes Blob does not have. */
  missingBytes: number;
  verified: boolean;
}

/**
 * Check one store under `lease` and release it with the verdict and when to
 * run next. A run that stops early keeps the last verdict (the next run lists
 * again; what it adopted stays adopted) and is due again in `RESUME_MS`.
 */
export async function checkDriveStoreCatalog(
  store: StoreRow,
  lease: DriveStoreLease,
  options: { shouldContinue?: () => boolean } = {},
): Promise<DriveCatalogCheckResult> {
  const shouldContinue = options.shouldContinue ?? (() => true);
  const scope = scopeOf(store.sourceScope);
  const prefix = driveStorePrefix(scope, store.sourceId);
  const result = {
    complete: false,
    objects: 0,
    adopted: 0,
    missingBytes: 0,
    verified: false,
  };
  const stop = async (dueInMs: number) => {
    await releaseDriveStoreLease(lease, {
      catalogDueAt: new Date(Date.now() + dueInMs),
    });
    return result;
  };

  // A room that is moving has its bytes in both stores, listed merged and
  // capped: wait until it settles.
  const rooms = await driveRoomsOf(store.sourceScope, store.sourceId);
  if (rooms.some((room) => room.storage !== DataRoomStorage.PRIVATE))
    return stop(RESUME_MS);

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
        select: {
          id: true,
          sourceId: true,
          lifecycle: true,
          contentRevision: true,
        },
      })
      .then((found) => found.filter((row) => row.sourceId.startsWith(prefix)));
  const listedFrom = new Date();
  const rows = await liveRows();
  const rowOf = new Map(rows.map((row) => [row.sourceId, row]));

  const objects = new Map<string, { size: number; uploadedAt: Date }>();
  let cursor: string | undefined;
  for (let page = 0; ; page += 1) {
    if (page === MAX_LIST_PAGES) return stop(RECHECK_MS);
    if (!shouldContinue()) return stop(RESUME_MS);
    if (!(await lease.renew())) return result;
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
  result.objects = objects.size;

  // Adopt each object with no row, and activate a reservation whose bytes
  // landed (a lost finalize, or a reused reservation).
  for (const [pathname, blob] of objects) {
    const observed = rowOf.get(pathname);
    if (observed?.lifecycle === FileResourceLifecycle.ACTIVE) continue;
    if (!shouldContinue()) return stop(RESUME_MS);
    try {
      const resourceId = await adoptUnderDriveStoreLease(lease, {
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
        expectedReservation: observed,
      });
      if (resourceId === null) objects.delete(pathname);
      else result.adopted += 1;
    } catch (error) {
      if (error instanceof DriveStoreLeaseLostError) return result;
      throw error;
    }
  }

  // A live row Blob did not list was written or moved during the listing, or
  // its bytes are gone. Look again before calling it missing.
  let lookups = 0;
  for (const row of await liveRows()) {
    if (row.lifecycle !== FileResourceLifecycle.ACTIVE) continue;
    if (objects.has(row.sourceId)) continue;
    if (lookups === MAX_MISSING_LOOKUPS) {
      result.missingBytes += 1;
      continue;
    }
    lookups += 1;
    if (!(await driveHead(row.sourceId))) result.missingBytes += 1;
  }

  result.complete = true;
  result.verified = result.missingBytes === 0;
  // The listing ran to its end, so a search's adoption has nothing left.
  await prisma.fileEvidenceScope.updateMany({
    where: { id: store.id, backfilledAt: null },
    data: { backfilledAt: new Date(), backfillCursor: null },
  });
  await releaseDriveStoreLease(lease, {
    // When the listing started: a reservation after it is not yet resolved.
    catalogVerifiedAt: result.verified ? listedFrom : null,
    catalogDueAt: new Date(
      Date.now() + (result.verified ? RECHECK_MS : RETRY_MS),
    ),
  });
  return result;
}

/**
 * Stores due now: never checked, past their due time, or holding a
 * reservation that has settled since the last verified listing, so a store
 * Recents left on Blob for it is checked within the hour, not the day.
 */
function dueStores(limit: number, workspaceId?: string) {
  const now = new Date();
  const settled = new Date(now.getTime() - DRIVE_RESERVATION_SETTLE_MS);
  // Only expedite the daily recheck. Stops and errors use shorter cooldowns.
  const cooldownEnd = new Date(now.getTime() + Math.max(RETRY_MS, RESUME_MS));
  return prisma.$queryRaw<StoreRow[]>`
    SELECT fes.id::text AS id, fes."workspaceId"::text AS "workspaceId",
      fes."sourceScope"::text AS "sourceScope", fes."sourceId"
    FROM ${sharedTable("file_evidence_scope")} fes
    WHERE fes."sourceKind" = ${FileSourceKind.DRIVE_UPLOAD}::${sharedType("FileSourceKind")}
      ${workspaceId ? PrismaRaw.sql`AND fes."workspaceId" = ${workspaceId}::uuid` : PrismaRaw.empty}
      AND (fes."catalogLeaseUntil" IS NULL OR fes."catalogLeaseUntil" < ${utc(now)})
      AND (
        fes."catalogDueAt" IS NULL
        OR fes."catalogDueAt" <= ${utc(now)}
        OR (fes."catalogDueAt" > ${utc(cooldownEnd)} AND fes."catalogVerifiedAt" IS NOT NULL AND EXISTS (
          ${unsettledReservation} AND fr."updatedAt" <= ${utc(settled)}
        ))
      )
    ORDER BY fes."catalogDueAt" ASC NULLS FIRST
    LIMIT ${limit}
  `;
}

/** The cron: check due stores, the longest due first. */
export async function runDriveCatalogChecks(options: {
  shouldContinue: () => boolean;
  limit?: number;
  /** One workspace's stores only, for a test sharing its database. */
  workspaceId?: string;
}): Promise<{ checked: number; verified: number; skipped: number }> {
  const due = await dueStores(options.limit ?? 20, options.workspaceId);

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
      await releaseDriveStoreLease(lease, {
        catalogDueAt: new Date(Date.now() + RETRY_MS),
      });
    } finally {
      // Whatever happened, the lease goes back.
      await releaseDriveStoreLease(lease);
    }
  }
  return { checked, verified, skipped };
}
