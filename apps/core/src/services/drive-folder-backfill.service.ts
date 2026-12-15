import { createHash } from "node:crypto";

import { FileSourceScope } from "@sokosumi/database";
import { PrismaRaw as Prisma } from "@sokosumi/database/client";
import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";
import {
  DRIVE_OWNER_PREFIX_PATTERN,
  driveFolderPathFromSourceId,
  isDriveFolderMarker,
  normalizeDriveFolderPath,
} from "@sokosumi/utils";
import { list } from "@vercel/blob";

import prisma from "@/lib/db/prisma";
import {
  type DriveBlobStore,
  driveOwnerOf,
  privateDriveStore,
  publicDriveStore,
} from "@/lib/drive-blob";
import { withAncestors } from "@/services/drive-folder.service";

/**
 * Slice 2 of Drive folder rows: fill `drive_folder` for folders that existed
 * before slice 1 started writing rows, and report where rows and Blob
 * disagree. Both only read Blob. The backfill only inserts, skipping a row
 * that is already there, so running it again (or beside live writes) is safe.
 *
 * A folder is expected when one of these shows it, its ancestors included:
 * - the path of a live Drive `file_resource` (SQL),
 * - a data room's folder (SQL),
 * - a Blob listing: a folder marker, or a blob the catalog never adopted.
 *
 * Output names folders by ids only: an owner id, a file or room id, a row id,
 * or a hash of the path. Folder names are user content.
 */

type Scope = FileSourceScope;

function storeKey(sourceScope: Scope, ownerId: string) {
  return `${sourceScope}:${ownerId}`;
}

function folderKey(sourceScope: Scope, ownerId: string, path: string) {
  return `${sourceScope}:${ownerId}:${path}`;
}

/** Stands in for a folder path in output; folder names are user content. */
export function hashFolderPath(path: string): string {
  return createHash("sha256").update(path).digest("hex").slice(0, 12);
}

/**
 * The folders the catalog shows, ancestors included, one row each. `evidence`
 * is the id of one file or room that shows the folder, for samples.
 * `page` takes the next `limit` stores (scope, owner) after `after`, in order.
 */
function catalogFoldersSql(page?: {
  after: { sourceScope: Scope; ownerId: string } | null;
  limit: number;
}) {
  const storeFilter = page?.after
    ? Prisma.sql`AND ("sourceScope"::text, "ownerId" COLLATE "C") > (${page.after.sourceScope}, ${page.after.ownerId})`
    : Prisma.empty;
  const storeLimit = page ? Prisma.sql`LIMIT ${page.limit}` : Prisma.empty;
  return Prisma.sql`
    WITH sources AS (
      -- A file's folder: the segments between drive/<kind>/<owner>/ and the name.
      SELECT
        (CASE split_part(fr."sourceId", '/', 2) WHEN 'users' THEN 'USER' ELSE 'ORGANIZATION' END)
          ::${sharedType("FileSourceScope")} AS "sourceScope",
        split_part(fr."sourceId", '/', 3) AS "ownerId",
        array_remove(
          (string_to_array(fr."sourceId", '/'))[4:cardinality(string_to_array(fr."sourceId", '/')) - 1],
          ''
        ) AS segments,
        fr."workspaceId",
        fr."createdAt",
        fr."id" AS evidence
      FROM ${sharedTable("file_resource")} fr
      WHERE fr."tombstonedAt" IS NULL
        AND fr."lifecycle" <> 'TOMBSTONED'
        AND fr."sourceId" ~ ${DRIVE_OWNER_PREFIX_PATTERN}
      UNION ALL
      SELECT dr."sourceScope", dr."ownerId",
        array_remove(string_to_array(dr."folderPath", '/'), ''),
        dr."workspaceId", dr."createdAt", dr."id"
      FROM ${sharedTable("data_room")} dr
    ),
    stores AS (
      SELECT "sourceScope", "ownerId" FROM sources
      WHERE cardinality(segments) > 0 ${storeFilter}
      GROUP BY "sourceScope", "ownerId"
      ORDER BY "sourceScope"::text, "ownerId" COLLATE "C"
      ${storeLimit}
    ),
    folders AS (
      SELECT s."sourceScope", s."ownerId",
        array_to_string(s.segments[1:depth], '/') AS "path",
        s."workspaceId", s."createdAt", s.evidence
      FROM sources s
      JOIN stores USING ("sourceScope", "ownerId")
      CROSS JOIN LATERAL generate_series(1, cardinality(s.segments)) AS depth
    )
    SELECT f."sourceScope", f."ownerId", f."path",
      -- The owner's own workspace, as New folder resolves it; else the file's.
      COALESCE(wu."id", wo."id", (array_agg(f."workspaceId" ORDER BY f."workspaceId"))[1]) AS "workspaceId",
      min(f."createdAt") AS "createdAt",
      (array_agg(f.evidence ORDER BY f.evidence))[1] AS evidence
    FROM folders f
    LEFT JOIN ${sharedTable("workspace")} wu
      ON f."sourceScope" = 'USER' AND wu."userId" = f."ownerId"
    LEFT JOIN ${sharedTable("workspace")} wo
      ON f."sourceScope" = 'ORGANIZATION' AND wo."organizationId" = f."ownerId"
    GROUP BY f."sourceScope", f."ownerId", f."path", wu."id", wo."id"`;
}

interface CatalogFolder {
  sourceScope: Scope;
  ownerId: string;
  path: string;
  workspaceId: string;
  createdAt: Date;
  evidence: string;
}

interface ScopeCounts {
  USER: number;
  ORGANIZATION: number;
}

function zeroCounts(): ScopeCounts {
  return { USER: 0, ORGANIZATION: 0 };
}

/** Counts the catalog's folders and those without a row. SQL only. */
export async function countCatalogFolders(): Promise<{
  folders: ScopeCounts;
  missing: ScopeCounts;
}> {
  const rows = await prisma.$queryRaw<
    { sourceScope: Scope; folders: bigint; missing: bigint }[]
  >`
    WITH expected AS (${catalogFoldersSql()})
    SELECT e."sourceScope", count(*) AS folders, count(*) FILTER (WHERE df."id" IS NULL) AS missing
    FROM expected e
    LEFT JOIN ${sharedTable("drive_folder")} df
      ON df."sourceScope" = e."sourceScope" AND df."ownerId" = e."ownerId" AND df."path" = e."path"
    GROUP BY e."sourceScope"`;
  const folders = zeroCounts();
  const missing = zeroCounts();
  for (const row of rows) {
    folders[row.sourceScope] = Number(row.folders);
    missing[row.sourceScope] = Number(row.missing);
  }
  return { folders, missing };
}

/**
 * Inserts a row for every folder the catalog shows, a batch of stores per
 * statement. In a dry run, counts the rows it would insert instead.
 */
export async function backfillCatalogFolders(options: {
  dryRun: boolean;
  storesPerBatch: number;
}): Promise<{ stores: number; batches: number; rows: ScopeCounts }> {
  const rows = zeroCounts();
  let after: { sourceScope: Scope; ownerId: string } | null = null;
  let stores = 0;
  let batches = 0;
  for (;;) {
    const page = catalogFoldersSql({ after, limit: options.storesPerBatch });
    const result: {
      sourceScope: Scope;
      ownerId: string;
      inserted: bigint;
    }[] = options.dryRun
      ? await prisma.$queryRaw`
          WITH expected AS (${page})
          SELECT e."sourceScope", e."ownerId",
            count(*) FILTER (WHERE df."id" IS NULL) AS inserted
          FROM expected e
          LEFT JOIN ${sharedTable("drive_folder")} df
            ON df."sourceScope" = e."sourceScope" AND df."ownerId" = e."ownerId" AND df."path" = e."path"
          GROUP BY e."sourceScope", e."ownerId"`
      : await prisma.$queryRaw`
          WITH expected AS (${page}),
          inserted AS (
            INSERT INTO ${sharedTable("drive_folder")}
              ("id", "createdAt", "updatedAt", "workspaceId", "sourceScope", "ownerId", "path")
            SELECT gen_random_uuid(), e."createdAt", NOW() AT TIME ZONE 'UTC',
              e."workspaceId", e."sourceScope", e."ownerId", e."path"
            FROM expected e
            -- Live writers insert in path order too, so neither waits on the
            -- other's rows crosswise.
            ORDER BY e."sourceScope", e."ownerId", e."path" COLLATE "C"
            ON CONFLICT ("sourceScope", "ownerId", "path") DO NOTHING
            RETURNING "sourceScope", "ownerId"
          ),
          batch AS (SELECT DISTINCT "sourceScope", "ownerId" FROM expected)
          SELECT b."sourceScope", b."ownerId", count(i."ownerId") AS inserted
          FROM batch b
          LEFT JOIN inserted i USING ("sourceScope", "ownerId")
          GROUP BY b."sourceScope", b."ownerId"`;
    if (result.length === 0) break;
    batches += 1;
    stores += result.length;
    for (const row of result) rows[row.sourceScope] += Number(row.inserted);
    const last = result.reduce((max, row) =>
      storeOrder(row, max) > 0 ? row : max,
    );
    after = { sourceScope: last.sourceScope, ownerId: last.ownerId };
  }
  return { stores, batches, rows };
}

/** Matches the SQL store order: scope text, then owner id in the "C" order. */
function storeOrder(
  a: { sourceScope: Scope; ownerId: string },
  b: { sourceScope: Scope; ownerId: string },
): number {
  if (a.sourceScope !== b.sourceScope)
    return a.sourceScope < b.sourceScope ? -1 : 1;
  return Buffer.compare(Buffer.from(a.ownerId), Buffer.from(b.ownerId));
}

/** A folder Blob shows. */
export interface BlobFolder {
  sourceScope: Scope;
  ownerId: string;
  path: string;
  /** A marker blob says so, not only a file under it. */
  marker: boolean;
  /** The earliest upload under it. */
  createdAt: Date;
}

/** The Blob stores Drive keeps objects in: public, and private when set up. */
export function driveBlobStores(): DriveBlobStore[] {
  const privateStore = privateDriveStore();
  return privateStore
    ? [publicDriveStore(), privateStore]
    : [publicDriveStore()];
}

/**
 * Every folder Blob shows, from one listing of `drive/` per Blob store.
 * Read-only: `list` is the only Blob call.
 */
export async function walkDriveBlobFolders(
  stores: readonly DriveBlobStore[],
): Promise<{ folders: Map<string, BlobFolder>; blobs: number }> {
  const folders = new Map<string, BlobFolder>();
  let blobs = 0;
  for (const store of stores) {
    let cursor: string | undefined;
    do {
      const page = await list({
        prefix: "drive/",
        cursor,
        limit: 1_000,
        token: store.token,
      });
      for (const blob of page.blobs) {
        blobs += 1;
        const owner = driveOwnerOf(blob.pathname);
        const folderPath = normalizeDriveFolderPath(
          driveFolderPathFromSourceId(blob.pathname) ?? "",
        );
        if (!owner || !folderPath) continue;
        const marker = isDriveFolderMarker(blob.pathname);
        for (const path of withAncestors(folderPath)) {
          const key = folderKey(owner.sourceScope, owner.ownerId, path);
          const seen = folders.get(key);
          // Only the marker's own folder is marked, not its ancestors.
          const isMarker = marker && path === folderPath;
          if (!seen) {
            folders.set(key, {
              sourceScope: owner.sourceScope,
              ownerId: owner.ownerId,
              path,
              marker: isMarker,
              createdAt: blob.uploadedAt,
            });
            continue;
          }
          seen.marker ||= isMarker;
          if (blob.uploadedAt < seen.createdAt)
            seen.createdAt = blob.uploadedAt;
        }
      }
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
  }
  return { folders, blobs };
}

/** The workspace of each store's owner, as New folder resolves it. */
async function ownerWorkspaces(
  owners: Iterable<{ sourceScope: Scope; ownerId: string }>,
): Promise<Map<string, string>> {
  const userIds = new Set<string>();
  const organizationIds = new Set<string>();
  for (const owner of owners) {
    (owner.sourceScope === FileSourceScope.USER
      ? userIds
      : organizationIds
    ).add(owner.ownerId);
  }
  const workspaces = await prisma.workspace.findMany({
    where: {
      OR: [
        { userId: { in: [...userIds] } },
        { organizationId: { in: [...organizationIds] } },
      ],
    },
    select: { id: true, userId: true, organizationId: true },
  });
  const byStore = new Map<string, string>();
  for (const workspace of workspaces) {
    if (workspace.userId)
      byStore.set(
        storeKey(FileSourceScope.USER, workspace.userId),
        workspace.id,
      );
    if (workspace.organizationId)
      byStore.set(
        storeKey(FileSourceScope.ORGANIZATION, workspace.organizationId),
        workspace.id,
      );
  }
  return byStore;
}

/** Every row, by folder key. */
async function folderRows() {
  const rows = await prisma.driveFolder.findMany({
    select: { id: true, sourceScope: true, ownerId: true, path: true },
  });
  return new Map(
    rows.map((row) => [folderKey(row.sourceScope, row.ownerId, row.path), row]),
  );
}

/**
 * Inserts a row for every folder Blob shows that has none. Run after
 * {@link backfillCatalogFolders}, so these are the folders only Blob shows.
 * In a personal Drive only its owner makes folders, so a marker there names
 * who made it; an organization's marker does not.
 */
export async function backfillBlobFolders(
  blobFolders: ReadonlyMap<string, BlobFolder>,
  options: { dryRun: boolean; rowsPerBatch: number },
): Promise<{
  rows: ScopeCounts;
  markers: ScopeCounts;
  inserted: number;
  ownerless: number;
}> {
  const rows = zeroCounts();
  let inserted = 0;
  const markers = zeroCounts();
  const existing = await folderRows();
  const missing = [...blobFolders]
    .filter(([key]) => !existing.has(key))
    .map(([, folder]) => folder);
  const workspaces = await ownerWorkspaces(missing);
  const insertable: (BlobFolder & { workspaceId: string })[] = [];
  let ownerless = 0;
  for (const folder of missing) {
    const workspaceId = workspaces.get(
      storeKey(folder.sourceScope, folder.ownerId),
    );
    if (!workspaceId) {
      ownerless += 1;
      continue;
    }
    insertable.push({ ...folder, workspaceId });
  }
  // Path order within a store, as live writers insert.
  insertable.sort(
    (a, b) =>
      storeOrder(a, b) ||
      Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)),
  );
  for (
    let start = 0;
    start < insertable.length;
    start += options.rowsPerBatch
  ) {
    const batch = insertable.slice(start, start + options.rowsPerBatch);
    if (!options.dryRun) {
      // Skips a row a live write or a concurrent run made since the read above.
      const result = await prisma.driveFolder.createMany({
        data: batch.map((folder) => ({
          workspaceId: folder.workspaceId,
          sourceScope: folder.sourceScope,
          ownerId: folder.ownerId,
          path: folder.path,
          createdAt: folder.createdAt,
          createdByUserId:
            folder.marker && folder.sourceScope === FileSourceScope.USER
              ? folder.ownerId
              : null,
        })),
        skipDuplicates: true,
      });
      inserted += result.count;
    }
    for (const folder of batch) {
      rows[folder.sourceScope] += 1;
      if (folder.marker) markers[folder.sourceScope] += 1;
    }
  }
  return { rows, markers, inserted, ownerless };
}

interface DriftCategory<Sample> {
  counts: ScopeCounts;
  sample: Sample[];
}

export interface DriveFolderDriftReport {
  /** Folders the catalog shows without a row: they vanish at the read switch. */
  catalogWithoutRow: DriftCategory<{
    sourceScope: Scope;
    ownerId: string;
    /** A file or data room that shows the folder. */
    evidenceId: string;
    pathHash: string;
  }>;
  /** Folders only Blob shows, without a row. Null when Blob was not walked. */
  blobWithoutRow: DriftCategory<{
    sourceScope: Scope;
    ownerId: string;
    marker: boolean;
    pathHash: string;
  }> | null;
  /** Of those, folders a marker shows. */
  markersWithoutRow: ScopeCounts | null;
  /**
   * Rows no file, room or Blob object shows: folders emptied since. Expected
   * while Blob decides; without a Blob walk, markers count here too.
   */
  rowWithoutSource: DriftCategory<{
    sourceScope: Scope;
    ownerId: string;
    driveFolderId: string;
  }>;
  rows: ScopeCounts;
  blobsListed: number | null;
}

/** Compares rows with the catalog and, unless skipped, Blob. Read-only. */
export async function reportDriveFolderDrift(options: {
  blob: ReadonlyMap<string, BlobFolder> | null;
  blobsListed?: number;
  sampleSize: number;
}): Promise<DriveFolderDriftReport> {
  const catalog = await prisma.$queryRaw<CatalogFolder[]>(catalogFoldersSql());
  const existing = await folderRows();
  const catalogKeys = new Set(
    catalog.map((folder) =>
      folderKey(folder.sourceScope, folder.ownerId, folder.path),
    ),
  );

  const take = <T>(
    category: DriftCategory<T>,
    scope: Scope,
    sample: () => T,
  ) => {
    category.counts[scope] += 1;
    if (category.sample.length < options.sampleSize)
      category.sample.push(sample());
  };

  const catalogWithoutRow: DriveFolderDriftReport["catalogWithoutRow"] = {
    counts: zeroCounts(),
    sample: [],
  };
  for (const folder of catalog) {
    const key = folderKey(folder.sourceScope, folder.ownerId, folder.path);
    if (existing.has(key)) continue;
    take(catalogWithoutRow, folder.sourceScope, () => ({
      sourceScope: folder.sourceScope,
      ownerId: folder.ownerId,
      evidenceId: folder.evidence,
      pathHash: hashFolderPath(folder.path),
    }));
  }

  let blobWithoutRow: DriveFolderDriftReport["blobWithoutRow"] = null;
  let markersWithoutRow: ScopeCounts | null = null;
  if (options.blob) {
    blobWithoutRow = { counts: zeroCounts(), sample: [] };
    markersWithoutRow = zeroCounts();
    for (const [key, folder] of options.blob) {
      if (existing.has(key) || catalogKeys.has(key)) continue;
      if (folder.marker) markersWithoutRow[folder.sourceScope] += 1;
      take(blobWithoutRow, folder.sourceScope, () => ({
        sourceScope: folder.sourceScope,
        ownerId: folder.ownerId,
        marker: folder.marker,
        pathHash: hashFolderPath(folder.path),
      }));
    }
  }

  const rowWithoutSource: DriveFolderDriftReport["rowWithoutSource"] = {
    counts: zeroCounts(),
    sample: [],
  };
  const rows = zeroCounts();
  for (const [key, row] of existing) {
    rows[row.sourceScope] += 1;
    if (catalogKeys.has(key) || options.blob?.has(key)) continue;
    take(rowWithoutSource, row.sourceScope, () => ({
      sourceScope: row.sourceScope,
      ownerId: row.ownerId,
      driveFolderId: row.id,
    }));
  }

  return {
    catalogWithoutRow,
    blobWithoutRow,
    markersWithoutRow,
    rowWithoutSource,
    rows,
    blobsListed: options.blob ? (options.blobsListed ?? null) : null,
  };
}
