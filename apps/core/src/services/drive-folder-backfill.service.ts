import { createHash } from "node:crypto";

import { FileSourceScope } from "@sokosumi/database";
import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";
import {
  DRIVE_OWNER_PREFIX_PATTERN,
  driveFolderPathFromSourceId,
  isDriveFolderMarker,
  normalizeDriveFolderPath,
} from "@sokosumi/utils";
import { BlobNotFoundError, head, list } from "@vercel/blob";
import pLimit from "p-limit";

import prisma from "@/lib/db/prisma";
import {
  type DriveBlobStore,
  driveOwnerOf,
  privateDriveStore,
  publicDriveStore,
} from "@/lib/drive-blob";
import {
  compareFolderPaths,
  withAncestors,
  withLockedDriveFolderStores,
} from "@/services/drive-folder.service";

/**
 * Slice 2 of Drive folder rows: fill `drive_folder` for folders that existed
 * before slice 1 started writing rows, and report where rows and their
 * sources disagree.
 *
 * A folder is expected when one of these shows it, its ancestors included:
 * - the path of a live Drive `file_resource`,
 * - a data room's folder,
 * - a Blob listing: a folder marker, or a blob the catalog never adopted.
 *
 * Every source is read once into one candidate set, Blob first, and every
 * path goes through {@link folderPathOf}, so the catalog and Blob cannot
 * disagree on a name. The backfill only inserts, skipping rows already there,
 * and inserts a folder only while the source that showed it still exists.
 * Blob is only read: `list`, then `head` of a Blob-only folder's object right
 * before locking. The insert checks that no removal invalidated that lookup.
 *
 * Output names folders by ids only: an owner id, a file, room or row id, or a
 * hash of the path. Folder names are user content.
 */

type Scope = FileSourceScope;

interface ScopeCounts {
  USER: number;
  ORGANIZATION: number;
}

const zeroCounts = (): ScopeCounts => ({ USER: 0, ORGANIZATION: 0 });

const storeKey = (sourceScope: Scope, ownerId: string) =>
  `${sourceScope}:${ownerId}`;

const folderKey = (sourceScope: Scope, ownerId: string, path: string) =>
  `${sourceScope}:${ownerId}:${path}`;

/** Stands in for a folder path in output; folder names are user content. */
export function hashFolderPath(path: string): string {
  return createHash("sha256").update(path).digest("hex").slice(0, 12);
}

/**
 * The folder holding a Drive pathname, normalized as New folder normalizes
 * one (JavaScript `trim`, empty segments dropped), or null at the top level.
 * The one derivation for catalog and Blob paths alike.
 */
export function folderPathOf(pathname: string): string | null {
  const raw = driveFolderPathFromSourceId(pathname);
  return raw ? normalizeDriveFolderPath(raw) || null : null;
}

/** What still shows a folder, checked again right before its insert. */
type Evidence =
  | { kind: "file"; id: string; sourceId: string }
  | { kind: "room"; id: string; folderPath: string }
  | { kind: "blob"; pathname: string; access: DriveBlobStore["access"] };

export interface FolderCandidate {
  sourceScope: Scope;
  ownerId: string;
  path: string;
  /** A marker blob is its own folder's. */
  marker: boolean;
  /** The earliest file, room or blob under it. */
  createdAt: Date;
  /** A file or room when one shows the folder; otherwise a blob. */
  evidence: Evidence;
}

export type FolderCandidates = Map<string, FolderCandidate>;

/** Adds a folder and its ancestors; a file or room wins over a blob. */
function addFolder(
  candidates: FolderCandidates,
  input: Omit<FolderCandidate, "path"> & { folderPath: string },
) {
  for (const path of withAncestors(input.folderPath)) {
    const key = folderKey(input.sourceScope, input.ownerId, path);
    const marker = input.marker && path === input.folderPath;
    const seen = candidates.get(key);
    if (!seen) {
      candidates.set(key, {
        sourceScope: input.sourceScope,
        ownerId: input.ownerId,
        path,
        marker,
        createdAt: input.createdAt,
        evidence: input.evidence,
      });
      continue;
    }
    seen.marker ||= marker;
    if (input.createdAt < seen.createdAt) seen.createdAt = input.createdAt;
    if (seen.evidence.kind === "blob" && input.evidence.kind !== "blob")
      seen.evidence = input.evidence;
  }
}

/**
 * The folders live files and data rooms show, from one pass over each table.
 * The database only groups files by their raw folder, one file each;
 * {@link folderPathOf} normalizes it, as it does for Blob.
 */
export async function collectCatalogFolders(
  candidates: FolderCandidates,
): Promise<void> {
  const files = await prisma.$queryRaw<
    { sourceId: string; id: string; createdAt: Date }[]
  >`
    SELECT DISTINCT ON (substring(fr."sourceId" FROM '^(.*)/[^/]*$'))
      fr."sourceId", fr."id", fr."createdAt"
    FROM ${sharedTable("file_resource")} fr
    WHERE fr."tombstonedAt" IS NULL
      AND fr."lifecycle" <> 'TOMBSTONED'
      AND fr."sourceId" ~ ${DRIVE_OWNER_PREFIX_PATTERN}
    ORDER BY substring(fr."sourceId" FROM '^(.*)/[^/]*$'), fr."createdAt", fr."id"`;
  for (const file of files) {
    const owner = driveOwnerOf(file.sourceId);
    const folderPath = folderPathOf(file.sourceId);
    if (!owner || !folderPath) continue;
    addFolder(candidates, {
      sourceScope: owner.sourceScope,
      ownerId: owner.ownerId,
      folderPath,
      marker: false,
      createdAt: file.createdAt,
      evidence: { kind: "file", id: file.id, sourceId: file.sourceId },
    });
  }
  const rooms = await prisma.dataRoom.findMany({
    select: {
      id: true,
      sourceScope: true,
      ownerId: true,
      folderPath: true,
      createdAt: true,
    },
  });
  for (const room of rooms) {
    const folderPath = normalizeDriveFolderPath(room.folderPath);
    if (!folderPath) continue;
    addFolder(candidates, {
      sourceScope: room.sourceScope,
      ownerId: room.ownerId,
      folderPath,
      marker: false,
      createdAt: room.createdAt,
      evidence: { kind: "room", id: room.id, folderPath: room.folderPath },
    });
  }
}

/** The Blob stores Drive keeps objects in: public, and private when set up. */
export function driveBlobStores(): DriveBlobStore[] {
  const privateStore = privateDriveStore();
  return privateStore
    ? [publicDriveStore(), privateStore]
    : [publicDriveStore()];
}

/**
 * Every folder Blob shows, from one listing of `drive/` per Blob store. A
 * failed page, or one that says there is more but gives no cursor, throws:
 * an incomplete walk must never pass for a complete one.
 */
export async function walkDriveBlobFolders(
  stores: readonly DriveBlobStore[],
  candidates: FolderCandidates,
): Promise<number> {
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
        const folderPath = folderPathOf(blob.pathname);
        if (!owner || !folderPath) continue;
        addFolder(candidates, {
          sourceScope: owner.sourceScope,
          ownerId: owner.ownerId,
          folderPath,
          marker: isDriveFolderMarker(blob.pathname),
          createdAt: blob.uploadedAt,
          evidence: {
            kind: "blob",
            pathname: blob.pathname,
            access: store.access,
          },
        });
      }
      if (page.hasMore && !page.cursor) {
        throw new Error("Blob listing reported more pages without a cursor");
      }
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
  }
  return blobs;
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

/** Store, then {@link compareFolderPaths}: the live writers' lock order. */
export function compareLockOrder(
  a: { sourceScope: Scope; ownerId: string; path: string },
  b: { sourceScope: Scope; ownerId: string; path: string },
): number {
  return (
    compareFolderPaths(a.sourceScope, b.sourceScope) ||
    compareFolderPaths(a.ownerId, b.ownerId) ||
    compareFolderPaths(a.path, b.path)
  );
}

export interface DriveFolderPlan {
  /** Folders without a row whose owner has a workspace, in lock order. */
  missing: (FolderCandidate & { workspaceId: string })[];
  /**
   * Folders without a row whose owner has no workspace. Never inserted: a
   * row belongs to its owner's workspace and no other.
   */
  ownerless: { stores: number; folders: ScopeCounts };
  /** Rows, by folder key, as read. */
  rows: Awaited<ReturnType<typeof folderRows>>;
  candidates: FolderCandidates;
  blobsListed: number | null;
}

/**
 * Reads every source once, Blob first when `blobStores` is given, and keeps
 * the folders that have no row. Writes nothing; a failed read throws.
 */
export async function planDriveFolderBackfill(options: {
  blobStores: readonly DriveBlobStore[] | null;
}): Promise<DriveFolderPlan> {
  const candidates: FolderCandidates = new Map();
  const blobsListed = options.blobStores
    ? await walkDriveBlobFolders(options.blobStores, candidates)
    : null;
  await collectCatalogFolders(candidates);
  const rows = await folderRows();
  const withoutRow = [...candidates]
    .filter(([key]) => !rows.has(key))
    .map(([, folder]) => folder);
  const workspaces = await ownerWorkspaces(withoutRow);
  const missing: DriveFolderPlan["missing"] = [];
  const ownerlessStores = new Set<string>();
  const ownerlessFolders = zeroCounts();
  for (const folder of withoutRow) {
    const store = storeKey(folder.sourceScope, folder.ownerId);
    const workspaceId = workspaces.get(store);
    if (workspaceId) {
      missing.push({ ...folder, workspaceId });
      continue;
    }
    ownerlessStores.add(store);
    ownerlessFolders[folder.sourceScope] += 1;
  }
  missing.sort(compareLockOrder);
  return {
    missing,
    ownerless: { stores: ownerlessStores.size, folders: ownerlessFolders },
    rows,
    candidates,
    blobsListed,
  };
}

/** Whether a Blob-only folder's object is still there; other errors throw. */
async function blobStillThere(
  evidence: Extract<Evidence, { kind: "blob" }>,
  stores: readonly DriveBlobStore[],
): Promise<boolean> {
  const store = stores.find((each) => each.access === evidence.access);
  if (!store) return false;
  try {
    await head(evidence.pathname, { token: store.token });
    return true;
  } catch (error) {
    if (error instanceof BlobNotFoundError) return false;
    throw error;
  }
}

export interface DriveFolderBackfillResult {
  /** Rows to insert (dry run) or inserted (apply), by what showed them. */
  catalog: ScopeCounts;
  blobOnly: ScopeCounts;
  /** Of the Blob-only folders, the markers. */
  markers: ScopeCounts;
  /**
   * Not inserted on apply: the file, room or blob that showed the folder
   * disappeared, its workspace changed during Blob I/O, or a live write won.
   */
  skipped: number;
  ownerless: DriveFolderPlan["ownerless"];
  batches: number;
  blobsListed: number | null;
}

/**
 * Inserts the plan's folders, `rowsPerBatch` per statement, in lock order.
 * Each statement inserts a folder only while the file or room that showed it
 * is still live at the same path, under the store locks a folder delete or
 * move takes. Check each Blob object once per batch before locking and
 * validate its workspace version inside the insert. A dry run counts instead.
 */
export async function applyDriveFolderPlan(
  plan: DriveFolderPlan,
  options: {
    dryRun: boolean;
    rowsPerBatch: number;
    blobStores: readonly DriveBlobStore[] | null;
  },
): Promise<DriveFolderBackfillResult> {
  const result: DriveFolderBackfillResult = {
    catalog: zeroCounts(),
    blobOnly: zeroCounts(),
    markers: zeroCounts(),
    skipped: 0,
    ownerless: plan.ownerless,
    batches: 0,
    blobsListed: plan.blobsListed,
  };
  const count = (folder: FolderCandidate) => {
    const blobOnly = folder.evidence.kind === "blob";
    (blobOnly ? result.blobOnly : result.catalog)[folder.sourceScope] += 1;
    if (blobOnly && folder.marker) result.markers[folder.sourceScope] += 1;
  };
  if (options.dryRun) {
    for (const folder of plan.missing) count(folder);
    return result;
  }

  const limit = pLimit(8);
  for (
    let start = 0;
    start < plan.missing.length;
    start += options.rowsPerBatch
  ) {
    result.batches += 1;
    const slice = plan.missing.slice(start, start + options.rowsPerBatch);
    // One `head` per object: a folder and its ancestors often share one.
    const blobEvidence = new Map<string, Extract<Evidence, { kind: "blob" }>>();
    for (const folder of slice) {
      if (folder.evidence.kind === "blob")
        blobEvidence.set(
          `${folder.evidence.access}:${folder.evidence.pathname}`,
          folder.evidence,
        );
    }
    // A delete or move advances xmin even if it removes zero folder rows.
    // Other workspace updates conservatively skip Blob-only rows until a rerun.
    const versions = new Map<string, string>();
    if (blobEvidence.size) {
      const rows = await prisma.$queryRaw<{ id: string; version: string }[]>`
        SELECT id, xmin::text AS version FROM ${sharedTable("workspace")}
        WHERE id = ANY(${slice.map((f) => f.workspaceId)}::uuid[])`;
      for (const row of rows) versions.set(row.id, row.version);
    }
    const stillThere = new Map(
      await limit.map(
        blobEvidence,
        async ([key, evidence]) =>
          [
            key,
            await blobStillThere(evidence, options.blobStores ?? []),
          ] as const,
      ),
    );
    const batch = slice.filter(
      (folder) =>
        folder.evidence.kind !== "blob" ||
        stillThere.get(`${folder.evidence.access}:${folder.evidence.pathname}`),
    );
    if (!batch.length) {
      result.skipped += slice.length;
      continue;
    }
    const file = (f: FolderCandidate) =>
      f.evidence.kind === "file" ? f.evidence : null;
    const room = (f: FolderCandidate) =>
      f.evidence.kind === "room" ? f.evidence : null;
    // Under the store locks a folder delete or move takes to remove rows,
    // so the source check below runs on a snapshot taken after any such
    // removal committed (`lockDriveFolderStores`).
    const inserted = await withLockedDriveFolderStores(batch, async (tx) => {
      return tx.$queryRaw<
        { sourceScope: Scope; ownerId: string; path: string }[]
      >`
      INSERT INTO ${sharedTable("drive_folder")}
        ("id", "createdAt", "updatedAt", "workspaceId", "sourceScope", "ownerId", "path", "createdByUserId")
      SELECT gen_random_uuid(), c."createdAt"::timestamptz AT TIME ZONE 'UTC', NOW() AT TIME ZONE 'UTC',
        c."workspaceId"::uuid, c."sourceScope"::${sharedType("FileSourceScope")}, c."ownerId", c."path", c."createdByUserId"
      FROM unnest(
        ${batch.map((f) => f.workspaceId)}::text[],
        ${batch.map((f) => f.sourceScope)}::text[],
        ${batch.map((f) => f.ownerId)}::text[],
        ${batch.map((f) => f.path)}::text[],
        ${batch.map((f) => f.createdAt.toISOString())}::text[],
        ${batch.map((f) =>
          // In a personal Drive only its owner makes folders.
          f.evidence.kind === "blob" &&
          f.marker &&
          f.sourceScope === FileSourceScope.USER
            ? f.ownerId
            : null,
        )}::text[],
        ${batch.map((f) => file(f)?.id ?? null)}::uuid[],
        ${batch.map((f) => file(f)?.sourceId ?? null)}::text[],
        ${batch.map((f) => room(f)?.id ?? null)}::uuid[],
        ${batch.map((f) => room(f)?.folderPath ?? null)}::text[],
        ${batch.map((f) => versions.get(f.workspaceId) ?? null)}::text[]
      ) WITH ORDINALITY AS c("workspaceId", "sourceScope", "ownerId", "path", "createdAt",
        "createdByUserId", "fileId", "fileSourceId", "roomId", "roomFolderPath", "workspaceVersion", ord)
      WHERE (c."fileId" IS NULL OR EXISTS (
          SELECT 1 FROM ${sharedTable("file_resource")} fr
          WHERE fr."id" = c."fileId" AND fr."sourceId" = c."fileSourceId"
            AND fr."tombstonedAt" IS NULL AND fr."lifecycle" <> 'TOMBSTONED'))
        AND (c."roomId" IS NULL OR EXISTS (
          SELECT 1 FROM ${sharedTable("data_room")} dr
          WHERE dr."id" = c."roomId" AND dr."folderPath" = c."roomFolderPath"))
        AND (c."fileId" IS NOT NULL OR c."roomId" IS NOT NULL OR EXISTS (
          SELECT 1 FROM ${sharedTable("workspace")} w
          WHERE w.id = c."workspaceId"::uuid AND w.xmin::text = c."workspaceVersion"))
      -- The live writers' lock order (compareLockOrder), not the collation.
      ORDER BY c.ord
      ON CONFLICT ("sourceScope", "ownerId", "path") DO NOTHING
      RETURNING "sourceScope", "ownerId", "path"`;
    });
    const landed = new Set(
      inserted.map((row) => folderKey(row.sourceScope, row.ownerId, row.path)),
    );
    for (const folder of slice) {
      if (
        landed.has(folderKey(folder.sourceScope, folder.ownerId, folder.path))
      )
        count(folder);
      else result.skipped += 1;
    }
  }
  return result;
}

/** Plans, then inserts or counts: every source scan, Blob included, precedes the first write. */
export async function runDriveFolderBackfill(options: {
  dryRun: boolean;
  rowsPerBatch: number;
  blobStores: readonly DriveBlobStore[] | null;
}): Promise<DriveFolderBackfillResult> {
  return applyDriveFolderPlan(await planDriveFolderBackfill(options), options);
}

interface DriftCategory<Sample> {
  counts: ScopeCounts;
  sample: Sample[];
}

export interface DriveFolderDriftReport {
  /** Folders a file or room shows without a row: they vanish at the read switch. */
  catalogWithoutRow: DriftCategory<{
    sourceScope: Scope;
    ownerId: string;
    /** The file or data room that shows the folder. */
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
  /** Folders without a row whose owner has no workspace; not in the above. */
  ownerless: DriveFolderPlan["ownerless"];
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
  blobStores: readonly DriveBlobStore[] | null;
  sampleSize: number;
}): Promise<DriveFolderDriftReport> {
  const plan = await planDriveFolderBackfill(options);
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
  const blobWithoutRow: DriveFolderDriftReport["blobWithoutRow"] =
    options.blobStores ? { counts: zeroCounts(), sample: [] } : null;
  const markersWithoutRow = options.blobStores ? zeroCounts() : null;
  for (const folder of plan.missing) {
    const { evidence } = folder;
    if (evidence.kind !== "blob") {
      take(catalogWithoutRow, folder.sourceScope, () => ({
        sourceScope: folder.sourceScope,
        ownerId: folder.ownerId,
        evidenceId: evidence.id,
        pathHash: hashFolderPath(folder.path),
      }));
      continue;
    }
    if (!blobWithoutRow || !markersWithoutRow) continue;
    if (folder.marker) markersWithoutRow[folder.sourceScope] += 1;
    take(blobWithoutRow, folder.sourceScope, () => ({
      sourceScope: folder.sourceScope,
      ownerId: folder.ownerId,
      marker: folder.marker,
      pathHash: hashFolderPath(folder.path),
    }));
  }

  const rowWithoutSource: DriveFolderDriftReport["rowWithoutSource"] = {
    counts: zeroCounts(),
    sample: [],
  };
  const rows = zeroCounts();
  for (const [key, row] of plan.rows) {
    rows[row.sourceScope] += 1;
    if (plan.candidates.has(key)) continue;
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
    ownerless: plan.ownerless,
    rowWithoutSource,
    rows,
    blobsListed: plan.blobsListed,
  };
}
