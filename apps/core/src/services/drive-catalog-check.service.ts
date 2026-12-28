import { randomUUID } from "node:crypto";

import {
  DataRoomStorage,
  FileResourceLifecycle,
  FileSourceKind,
  FileSourceScope,
  type Prisma,
} from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";
import {
  buildOrganizationDriveFolderPrefix,
  buildUserDriveFolderPrefix,
  isDriveFolderMarker,
} from "@sokosumi/utils";
import { BlobError } from "@vercel/blob";
import { z } from "zod";

import prisma from "@/lib/db/prisma";
import { driveHead, driveList, driveRoomsOf } from "@/lib/drive-blob";
import { recordCoreWarning } from "@/lib/evlog";
import { ensureEvidenceScope } from "@/lib/files/evidence-scope";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import {
  adoptDriveUploadResource,
  DRIVE_CATALOG_RESUME_MS,
} from "@/services/file-catalog.service";

/**
 * Proves a Drive store's catalog rows match Blob, so Drive Recents can read
 * the rows newest first instead of walking Blob in pathname order.
 *
 * Recents reads the rows only while the store is readable
 * (`driveStoreCatalogStatus`): the last check passed, no reservation is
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
const LIST_PAGE_SIZE = 25;
const EXTRACTION_SPACING_MS = 10_000;
/**
 * A visit lists until its time budget ends, but stops before adopting more:
 * its paid extractions, spaced 10 s apart, are all due before the 15-minute
 * resume lets the next visit queue more.
 */
const MAX_ADOPTIONS_PER_VISIT = 50;
const catalogScanSchema = z.object({
  id: z.uuid(),
  startedAt: z.iso.datetime(),
  cursor: z.string().nullable(),
  listed: z.boolean(),
});
type CatalogScan = z.infer<typeof catalogScanSchema>;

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
  catalogScan: Prisma.JsonValue;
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
  due?: { catalogDueAt: Date | null },
): Promise<DriveStoreLease | null> {
  const leaseId = randomUUID();
  const now = new Date();
  const { count } = await prisma.fileEvidenceScope.updateMany({
    where: {
      id: scopeId,
      ...due,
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
  data: Pick<
    Prisma.FileEvidenceScopeUpdateManyMutationInput,
    | "catalogDueAt"
    | "catalogScan"
    | "catalogVerifiedAt"
    | "backfilledAt"
    | "backfillCursor"
  > = {},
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
export async function driveStoreCatalogStatus(
  key: DriveStoreKey,
): Promise<{ readable: boolean; due: boolean }> {
  const sourceScope = sourceScopeOf(key.scope);
  const [found] = await prisma.$queryRaw<{ readable: boolean; due: boolean }[]>`
    SELECT fes."catalogVerifiedAt" IS NOT NULL
      AND NOT EXISTS (${unsettledReservation}) AS readable,
      COALESCE(fes."catalogDueAt" <= ${utc(new Date())}, true) AS due
    FROM ${sharedTable("file_evidence_scope")} fes
    WHERE fes."workspaceId" = ${key.workspaceId}::uuid
      AND fes."sourceKind" = ${FileSourceKind.DRIVE_UPLOAD}::${sharedType("FileSourceKind")}
      AND fes."sourceScope" = ${sourceScope}::${sharedType("FileSourceScope")}
      AND fes."sourceId" = ${key.ownerId}
  `;
  if (!found) return { readable: false, due: true };
  if (!found.readable) return found;
  const rooms = await driveRoomsOf(sourceScope, key.ownerId);
  return {
    ...found,
    readable: rooms.every((room) => room.storage === DataRoomStorage.PRIVATE),
  };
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

/** Mark only the observed identity and revision, without changing file activity. */
async function saveScanProgress(
  lease: DriveStoreLease,
  scan: CatalogScan,
  seen: { id: string; pathname: string; revision: number }[],
): Promise<void> {
  await prisma.$transaction(async (client) => {
    const { count } = await client.fileEvidenceScope.updateMany({
      where: { id: lease.scopeId, catalogLeaseId: lease.leaseId },
      data: { catalogScan: scan },
    });
    if (count !== 1) throw new DriveStoreLeaseLostError();
    if (seen.length === 0) return;
    await client.$executeRaw`
      UPDATE ${sharedTable("file_resource")} fr SET "catalogSeenScanId" = ${scan.id}::uuid
      FROM (VALUES ${PrismaRaw.join(
        seen.map(
          ({ id, pathname, revision }) =>
            PrismaRaw.sql`(${id}::uuid, ${pathname}::text, ${revision}::integer)`,
        ),
      )}) AS seen(id, pathname, revision)
      WHERE fr.id = seen.id AND fr."sourceId" = seen.pathname
        AND fr."contentRevision" = seen.revision AND fr."tombstonedAt" IS NULL
        AND fr.lifecycle = 'ACTIVE'::${sharedType("FileResourceLifecycle")}
    `;
  });
}

/**
 * Check under the store lease, page by page, until the store is done or
 * `shouldContinue` ends the visit. Size this against the largest real store:
 * a fixed page count per visit left a 5,000-file store unverified for a day.
 */
async function checkDriveStoreCatalog(
  store: StoreRow,
  lease: DriveStoreLease,
  shouldContinue: () => boolean,
  abortSignal?: AbortSignal,
): Promise<DriveCatalogCheckResult> {
  const scope = scopeOf(store.sourceScope);
  const prefix = driveStorePrefix(scope, store.sourceId);
  const result = {
    complete: false,
    objects: 0,
    adopted: 0,
    missingBytes: 0,
    verified: false,
  };
  const stop = async (
    data: Parameters<typeof releaseDriveStoreLease>[1] = {},
  ) => {
    await releaseDriveStoreLease(lease, {
      ...data,
      catalogDueAt: new Date(Date.now() + DRIVE_CATALOG_RESUME_MS),
    });
    return result;
  };

  const rooms = await prisma.dataRoom.findMany({
    where: { sourceScope: store.sourceScope, ownerId: store.sourceId },
    select: { folderPath: true, storage: true },
  });
  if (rooms.some((room) => room.storage !== DataRoomStorage.PRIVATE))
    return stop({ catalogScan: PrismaRaw.DbNull, catalogVerifiedAt: null });

  const scan = catalogScanSchema.safeParse(store.catalogScan).data ?? {
    id: randomUUID(),
    startedAt: new Date().toISOString(),
    cursor: null,
    listed: false,
  };
  const resourceWhere = {
    workspaceId: store.workspaceId,
    sourceKind: FileSourceKind.DRIVE_UPLOAD,
    sourceScope: store.sourceScope,
    tombstonedAt: null,
  };
  const seen: Parameters<typeof saveScanProgress>[2] = [];
  let lastExtractionAt = Number.NEGATIVE_INFINITY;
  while (!scan.listed) {
    if (!shouldContinue()) return stop();
    if (!(await lease.renew())) return result;
    const listedAt = new Date();
    const listed = await driveList({
      prefix,
      cursor: scan.cursor ?? undefined,
      limit: LIST_PAGE_SIZE,
      rooms,
      abortSignal,
    }).catch((error: unknown) => {
      // The SDK exposes cursor rejections as BlobError with the API's error text.
      if (scan.cursor && error instanceof BlobError) {
        const message = error.message;
        if (
          /^Vercel Blob: Bad request\.?$/i.test(message) ||
          (/\bcursor\b/i.test(message) &&
            /\b(?:invalid|expired|malformed|decode)\b/i.test(message))
        )
          return null;
      }
      throw error;
    });
    if (!listed) return stop({ catalogScan: PrismaRaw.DbNull });
    const files = listed.blobs.filter(
      ({ pathname }) => !isDriveFolderMarker(pathname),
    );
    const rows = await prisma.fileResource.findMany({
      where: {
        ...resourceWhere,
        sourceId: { in: files.map(({ pathname }) => pathname) },
      },
      select: {
        id: true,
        sourceId: true,
        lifecycle: true,
        contentRevision: true,
        updatedAt: true,
      },
    });
    const rowOf = new Map(rows.map((row) => [row.sourceId, row]));
    seen.length = 0;
    for (const blob of files) {
      if (!shouldContinue()) return stop();
      result.objects += 1;
      const { pathname } = blob;
      const observed = rowOf.get(pathname);
      let id = observed?.id;
      if (observed?.lifecycle !== FileResourceLifecycle.ACTIVE) {
        if (observed && observed.updatedAt > listedAt) continue;
        // A tombstone may have removed the pathname between LIST and the row lookup.
        if (!observed && !(await driveHead(pathname, { abortSignal })))
          continue;
        // Per adoption: a chained page can hold more than LIST_PAGE_SIZE.
        // The cursor stays before this file, so the next visit adopts it.
        if (result.adopted >= MAX_ADOPTIONS_PER_VISIT) return stop();
        // Never in the past, even late in a long walk, and 10 s apart.
        const extractionAt = Math.max(
          Date.now(),
          lastExtractionAt + EXTRACTION_SPACING_MS,
        );
        id =
          (await adoptUnderDriveStoreLease(lease, {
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
            extractionRunAfter: new Date(extractionAt),
            expectedReservation: observed,
          })) ?? undefined;
        if (!id) continue;
        result.adopted += 1;
        lastExtractionAt = extractionAt;
      }
      if (id)
        seen.push({ id, pathname, revision: observed?.contentRevision ?? 1 });
    }
    if (listed.hasMore && (!listed.cursor || listed.cursor === scan.cursor))
      return stop({ catalogScan: PrismaRaw.DbNull });
    scan.cursor = listed.cursor ?? null;
    scan.listed = !listed.hasMore;
    await saveScanProgress(lease, scan, seen);
  }
  // Rows written or moved behind the cursor need independent confirmation.
  while (result.missingBytes === 0) {
    if (!shouldContinue()) return stop();
    if (!(await lease.renew())) return result;
    const unconfirmed = await prisma.fileResource.findMany({
      where: {
        ...resourceWhere,
        sourceId: { startsWith: prefix },
        lifecycle: FileResourceLifecycle.ACTIVE,
        OR: [
          { catalogSeenScanId: null },
          { catalogSeenScanId: { not: scan.id } },
        ],
      },
      select: { id: true, sourceId: true, contentRevision: true },
      take: LIST_PAGE_SIZE,
    });
    if (unconfirmed.length === 0) break;
    seen.length = 0;
    for (const row of unconfirmed) {
      if (!shouldContinue()) break;
      if (await driveHead(row.sourceId, { abortSignal })) {
        seen.push({
          id: row.id,
          pathname: row.sourceId,
          revision: row.contentRevision,
        });
      } else {
        result.missingBytes += 1;
        break;
      }
    }
    if (seen.length > 0) await saveScanProgress(lease, scan, seen);
  }

  result.complete = true;
  result.verified = result.missingBytes === 0;
  await releaseDriveStoreLease(lease, {
    catalogScan: PrismaRaw.DbNull,
    ...(result.verified
      ? { backfilledAt: new Date(), backfillCursor: null }
      : {}),
    catalogVerifiedAt: result.verified ? new Date(scan.startedAt) : null,
    catalogDueAt: new Date(
      Date.now() + (result.verified ? RECHECK_MS : RETRY_MS),
    ),
  });
  return result;
}

/**
 * Stores due now: never checked, past their due time, or holding a
 * reservation that has settled since the last verified listing. A visit can
 * expedite that check while the daily recheck is still beyond the cooldown.
 */
function dueStore(scopeId: string) {
  const now = new Date();
  const settled = new Date(now.getTime() - DRIVE_RESERVATION_SETTLE_MS);
  // Only expedite the daily recheck. Stops and errors use shorter cooldowns.
  const cooldownEnd = new Date(
    now.getTime() + Math.max(RETRY_MS, DRIVE_CATALOG_RESUME_MS),
  );
  return prisma.$queryRaw<{ catalogDueAt: Date | null }[]>`
    SELECT fes."catalogDueAt"
    FROM ${sharedTable("file_evidence_scope")} fes
    WHERE fes.id = ${scopeId}::uuid
      AND (fes."catalogLeaseUntil" IS NULL OR fes."catalogLeaseUntil" < ${utc(now)})
      AND (
        fes."catalogDueAt" IS NULL
        OR fes."catalogDueAt" <= ${utc(now)}
        OR (fes."catalogDueAt" > ${utc(cooldownEnd)} AND fes."catalogVerifiedAt" IS NOT NULL AND EXISTS (
          ${unsettledReservation} AND fr."updatedAt" <= ${utc(settled)}
        ))
      )
  `;
}

/** Check only the store visited by Recents, without blocking its response. */
export async function runDriveCatalogCheck(
  key: DriveStoreKey,
  shouldContinue: () => boolean,
  /** Ends a Blob call still running at the deadline, leaving time to release. */
  abortSignal?: AbortSignal,
): Promise<DriveCatalogCheckResult | null> {
  if (!shouldContinue()) return null;

  let lease: DriveStoreLease | null = null;
  try {
    const { id } = await ensureEvidenceScope({
      workspaceId: key.workspaceId,
      sourceKind: FileSourceKind.DRIVE_UPLOAD,
      sourceScope: sourceScopeOf(key.scope),
      sourceId: key.ownerId,
    });
    const [due] = await dueStore(id);
    if (!due || !shouldContinue()) return null;
    lease = await claimDriveStoreLease(id, due);
    if (!lease) return null;
    const store = await prisma.fileEvidenceScope.findUnique({
      where: { id, catalogLeaseId: lease.leaseId },
      select: {
        id: true,
        workspaceId: true,
        sourceScope: true,
        sourceId: true,
        catalogScan: true,
      },
    });
    if (!store) return null;
    return await checkDriveStoreCatalog(
      store,
      lease,
      shouldContinue,
      abortSignal,
    );
  } catch (error) {
    if (error instanceof DriveStoreLeaseLostError) return null;
    if (abortSignal?.aborted && lease) {
      // Out of time, not failed: the saved checkpoint resumes on a later visit.
      await releaseDriveStoreLease(lease, {
        catalogDueAt: new Date(Date.now() + DRIVE_CATALOG_RESUME_MS),
      }).catch(() => undefined);
      return null;
    }
    recordCoreWarning(
      { operation: "drive_catalog_check", workspace: { id: key.workspaceId } },
      {
        message: "Could not check a Drive store's catalog against Blob",
        why: "Listing Blob or recording the catalog failed",
        fix: "Recents uses Blob until a later visit can retry the check. If it keeps failing, look up the error name and code under failure.",
      },
      {
        driveStore: { scope: key.scope },
        failure: messageSafeErrorFields(error),
      },
    );
    if (lease) {
      // If the database is unavailable, the lease expires on its own.
      await releaseDriveStoreLease(lease, {
        catalogDueAt: new Date(Date.now() + RETRY_MS),
      }).catch(() => undefined);
    }
    return null;
  }
}
