import { FileSourceKind, FileSourceScope } from "@sokosumi/database";
import {
  buildOrganizationDriveFolderPrefix,
  buildUserDriveFolderPrefix,
  isDriveFolderMarker,
} from "@sokosumi/utils";

import { getEnv } from "@/config/env";
import prisma from "@/lib/db/prisma";
import { driveList } from "@/lib/drive-blob";
import { recordCoreWarning } from "@/lib/evlog";
import { ensureEvidenceScope } from "@/lib/files/evidence-scope";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import {
  adoptUnderDriveStoreLease,
  type DriveStoreLease,
  DriveStoreLeaseLostError,
  withDriveStoreLease,
} from "@/services/drive-catalog-check.service";

/**
 * Give existing Drive objects a catalog identity.
 *
 * Uploads made before this feature — and any whose finalize call was lost —
 * exist only as blob pathnames. Adoption is idempotent and bounded: it never
 * reinterprets a reserved path as a new document, and it grants nothing. The
 * caller has already passed the Drive gate for this store.
 */

/** One listing page. */
const BACKFILL_PAGE_SIZE = 200;

/**
 * Pages per visit. Adoption happens on a read path, so one visit must stay
 * bounded; the cursor carries the rest to the next one.
 */
const BACKFILL_PAGES_PER_VISIT = 5;

/**
 * Completed stores observed in this process.
 *
 * `backfilledAt` is monotonic — once set, a store never becomes pending again
 * — so keeping completed keys in memory avoids a DB round trip on every search.
 */
const backfilledStores = new Set<string>();

function backfillStoreKey(input: {
  workspaceId: string;
  scope: "user" | "organization";
  ownerId: string;
}): string {
  return `${input.workspaceId}:${input.scope}:${input.ownerId}`;
}

export function clearBackfilledDriveStoreCacheForTests(): void {
  backfilledStores.clear();
}

export interface BackfillResult {
  scanned: number;
  adopted: number;
  /** True once the listing reported no further pages. */
  complete: boolean;
}

export async function backfillDriveStore(input: {
  workspaceId: string;
  scope: "user" | "organization";
  ownerId: string;
}): Promise<BackfillResult> {
  const token = getEnv().BLOB_READ_WRITE_TOKEN;
  if (!token) return { scanned: 0, adopted: 0, complete: false };

  const sourceScope =
    input.scope === "user"
      ? FileSourceScope.USER
      : FileSourceScope.ORGANIZATION;

  const progress = await storeBackfillProgress({
    workspaceId: input.workspaceId,
    sourceScope,
    ownerId: input.ownerId,
  });
  if (progress.backfilledAt) {
    backfilledStores.add(backfillStoreKey(input));
    return { scanned: 0, adopted: 0, complete: true };
  }

  // Under the store's lease: a background check or another search adopting
  // the same objects would queue their extraction twice.
  const leased = await withDriveStoreLease(input, (lease) =>
    adoptUnderLease(input, sourceScope, progress.backfillCursor, lease),
  );
  return leased.held
    ? leased.result
    : { scanned: 0, adopted: 0, complete: false };
}

async function adoptUnderLease(
  input: {
    workspaceId: string;
    scope: "user" | "organization";
    ownerId: string;
  },
  sourceScope: FileSourceScope,
  backfillCursor: string | null,
  lease: DriveStoreLease,
): Promise<BackfillResult> {
  const prefix =
    input.scope === "user"
      ? buildUserDriveFolderPrefix(input.ownerId, "")
      : buildOrganizationDriveFolderPrefix(input.ownerId, "");

  // Everything already catalogued for this store, so adoption never
  // reinterprets a reserved path as a new document.
  const known = new Set(
    (
      await prisma.fileResource.findMany({
        where: {
          workspaceId: input.workspaceId,
          sourceKind: FileSourceKind.DRIVE_UPLOAD,
          sourceScope,
        },
        select: { sourceId: true },
      })
    ).map((resource) => resource.sourceId),
  );

  let cursor = backfillCursor ?? undefined;
  let scanned = 0;
  let adopted = 0;
  let complete = false;

  for (let visit = 0; visit < BACKFILL_PAGES_PER_VISIT; visit += 1) {
    if (!(await lease.renew())) break;
    const page = await driveList({
      prefix,
      cursor,
      limit: BACKFILL_PAGE_SIZE,
    });
    scanned += page.blobs.length;

    for (const blob of page.blobs) {
      if (isDriveFolderMarker(blob.pathname)) continue;
      if (known.has(blob.pathname)) continue;

      const segments = blob.pathname.split("/");
      const displayName = segments[segments.length - 1] ?? blob.pathname;

      try {
        await adoptUnderDriveStoreLease(lease, {
          key: {
            workspaceId: input.workspaceId,
            scope: input.scope,
            ownerId: input.ownerId,
            pathname: blob.pathname,
          },
          displayName,
          mimeType: null,
          sizeBytes: blob.size,
          uploadedAt: blob.uploadedAt,
        });
      } catch (error) {
        // Whoever took the store over carries on; record nothing.
        if (error instanceof DriveStoreLeaseLostError)
          return { scanned, adopted, complete: false };
        throw error;
      }
      known.add(blob.pathname);
      adopted += 1;
    }

    cursor = page.hasMore ? page.cursor : undefined;
    if (!page.hasMore) {
      complete = true;
      break;
    }
  }

  // Record where this visit got to, so the next one resumes rather than
  // starting over — or stops, if the store is fully adopted.
  //
  // The row has to be ensured first. It is created by
  // `adoptDriveUploadResource`, which only runs when there is something to
  // adopt, so a store that adopted nothing had no row and the previous
  // `updateMany` matched zero of them: completion was discarded while this
  // function still returned `complete: true`. `isDriveStoreBackfillPending`
  // then answered "yes" forever, on a hot path — every Drive search — so an
  // empty Drive listed the blob store before every search for the life of
  // the account.
  const scope = await ensureEvidenceScope({
    workspaceId: input.workspaceId,
    sourceKind: FileSourceKind.DRIVE_UPLOAD,
    sourceScope,
    sourceId: input.ownerId,
  });
  if (complete) {
    await prisma.fileEvidenceScope.updateMany({
      where: { id: scope.id, backfilledAt: null },
      data: {
        backfillCursor: null,
        backfilledAt: new Date(),
      },
    });
    backfilledStores.add(backfillStoreKey(input));
  } else {
    await prisma.fileEvidenceScope.updateMany({
      where: { id: scope.id, backfilledAt: null },
      data: {
        backfillCursor: cursor ?? null,
      },
    });
  }

  return { scanned, adopted, complete };
}

async function storeBackfillProgress(input: {
  workspaceId: string;
  sourceScope: FileSourceScope;
  ownerId: string;
}): Promise<{ backfillCursor: string | null; backfilledAt: Date | null }> {
  const scope = await prisma.fileEvidenceScope.findUnique({
    where: {
      workspaceId_sourceKind_sourceScope_sourceId: {
        workspaceId: input.workspaceId,
        sourceKind: FileSourceKind.DRIVE_UPLOAD,
        sourceScope: input.sourceScope,
        sourceId: input.ownerId,
      },
    },
    select: { backfillCursor: true, backfilledAt: true },
  });
  return {
    backfillCursor: scope?.backfillCursor ?? null,
    backfilledAt: scope?.backfilledAt ?? null,
  };
}

/**
 * Whether this store still has objects to adopt.
 *
 * This used to ask whether the store had *zero* catalog rows, which was
 * wrong twice over: a store larger than one listing page stopped being
 * "uncatalogued" after its first 200 objects and never adopted the rest, and
 * a store that saw any upload after this deploy — `reserveDriveUploadResource`
 * writes a row at grant-mint time — was never backfilled at all, leaving
 * every pre-existing file invisible.
 *
 * Completion is now recorded per store, so the answer is "not finished yet"
 * rather than "never started".
 */
export async function isDriveStoreBackfillPending(input: {
  workspaceId: string;
  scope: "user" | "organization";
  ownerId: string;
}): Promise<boolean> {
  /**
   * No blob store, nothing to adopt from, nothing pending.
   *
   * Without this the answer is "yes" forever. `backfillDriveStore` returns
   * at its first line when `BLOB_READ_WRITE_TOKEN` is unset, before it can
   * write `backfilledAt`, so the marker this function reads is never set
   * and every caller sees a store that is permanently mid-backfill.
   *
   * That was not merely a wasted query. The one caller —
   * `GET /v1/drive/search` — nudges the indexer inside this branch, and
   * the nudge drains label suggestion, which is a paid model call per
   * document. A missing environment variable therefore turned every
   * search into billable work with no completion condition: not a slow
   * path, an unbounded one. Found by review, not by a bill.
   *
   * Answering "not pending" is the honest answer rather than a
   * suppression. Nothing can be adopted without a token, and if one is
   * configured later this returns to "pending" on its own — which
   * recording a false `backfilledAt` would have prevented forever.
   */
  if (!getEnv().BLOB_READ_WRITE_TOKEN) return false;

  const key = backfillStoreKey(input);
  if (backfilledStores.has(key)) return false;

  const scope = await prisma.fileEvidenceScope.findUnique({
    where: {
      workspaceId_sourceKind_sourceScope_sourceId: {
        workspaceId: input.workspaceId,
        sourceKind: FileSourceKind.DRIVE_UPLOAD,
        sourceScope:
          input.scope === "user"
            ? FileSourceScope.USER
            : FileSourceScope.ORGANIZATION,
        sourceId: input.ownerId,
      },
    },
    select: { backfilledAt: true },
  });
  if (scope?.backfilledAt != null) {
    backfilledStores.add(key);
    return false;
  }
  return true;
}

/**
 * Adoption on a read path, which must never be the reason a read fails.
 *
 * `GET /v1/drive/search` calls this. Adoption is a convenience — it gives
 * pre-existing blobs a catalog identity so they are findable without a
 * migration run — and the search behind it works perfectly well from
 * Postgres without it.
 *
 * Unguarded it did not behave that way. `backfillDriveStore` writes its
 * completion marker only after the paging loop, so any throw from the
 * blob listing or from an adoption inside the loop skipped the write,
 * left `isDriveStoreBackfillPending` answering yes, and threw again on
 * the next search. The result was a 500 on every Drive search for as long
 * as the Blob API was unhappy, with no fallback to the catalog search
 * that would have worked throughout. Not paying too much — no search at
 * all, from a dependency the search does not need.
 *
 * That is the opposite of failing gracefully, which is the stated
 * requirement for this feature, so the failure is contained here and
 * reported rather than propagated.
 *
 * Moving adoption off the read path altogether is the better answer and
 * is filed separately. This is the part that turns a 500 into a working
 * search.
 */
export type DriveStoreAdoption =
  | { ran: false }
  | { ran: true; outcome: BackfillResult }
  | { ran: true; failed: true };

export async function adoptDriveStoreIfPending(input: {
  workspaceId: string;
  scope: "user" | "organization";
  ownerId: string;
}): Promise<DriveStoreAdoption> {
  try {
    if (!(await isDriveStoreBackfillPending(input))) return { ran: false };
    return { ran: true, outcome: await backfillDriveStore(input) };
  } catch (error) {
    // Including the pending check itself. It reads the same database the
    // search reads, so a failure there is unlikely to leave the search
    // working — but "unlikely" is not a reason to let it decide.
    // Blob and database errors here can quote the pathnames of the
    // person's files, so content-free metadata only.
    recordCoreWarning(
      {
        operation: "files_drive_store_adoption",
        workspace: { id: input.workspaceId },
      },
      {
        message: "Could not adopt the Drive store; the read served what it had",
        why: "Listing or recording the Drive store failed",
        fix: "Search keeps working from the catalog, and the next search or the /sync/drive-catalog check retries the adoption. If it keeps failing, look up the error name and code under failure.",
      },
      {
        driveStore: { scope: input.scope },
        failure: messageSafeErrorFields(error),
      },
    );
    return { ran: true, failed: true };
  }
}
