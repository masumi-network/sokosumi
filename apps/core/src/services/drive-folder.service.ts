import { FileSourceScope, type Prisma } from "@sokosumi/database";
import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";
import {
  buildOrganizationDriveFolderPrefix,
  buildUserDriveFolderPrefix,
  driveFolderPathFromSourceId,
  normalizeDriveFolderPath,
} from "@sokosumi/utils";

import { notFound } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { driveList, driveOwnerOf, forgetDriveRooms } from "@/lib/drive-blob";
import { recordCoreWarning } from "@/lib/evlog";

/**
 * The folder rows of a Drive store (`DriveFolder`).
 *
 * A folder used to exist only as a prefix of Blob pathnames, plus a marker
 * blob for an empty one. Every Drive write that puts a file or a folder at a
 * path now records the folder and its ancestors here too.
 *
 * The folder facet (`GET /v1/drive/folders`) lists these rows; the Drive
 * browser still lists Blob. A folder emptied by deleting or moving its files
 * keeps its row, so the facet keeps it while the browser no longer shows it
 * (the owner's choice). A row is never missing for a folder Blob shows:
 * a writer records its rows after its object is written (again, when it also
 * recorded them before), and a delete or move looks at Blob once more after
 * it removed rows.
 */

/** Blob has already changed. A row failure must not block shares or rooms. */
export function recordDriveFolderWriteFailure(
  workspaceId: string,
  cause: unknown,
) {
  recordCoreWarning(
    { operation: "drive_folder_write", workspaceId },
    {
      message: "Could not update Drive folder rows",
      why: "The folder write failed after the objects changed in Blob.",
      fix: "Check database availability and reconcile the folder rows against Blob.",
      cause,
    },
  );
}

/** A folder path and every ancestor of it, shallowest first. */
export function withAncestors(folderPath: string): string[] {
  const segments = folderPath.split("/");
  return segments.map((_, depth) => segments.slice(0, depth + 1).join("/"));
}

/**
 * The order every writer inserts a store's folder rows in: JavaScript string
 * order (UTF-16 code units), not the database collation. Two writers of
 * overlapping folders then take row locks in one order and cannot wait on
 * each other crosswise. The backfill sorts with this too.
 */
export function compareFolderPaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// Reserve the two-int advisory lock namespace "DRVE" for Drive folder stores.
const DRIVE_FOLDER_LOCK_NAMESPACE = 0x44525645;

/**
 * Serializes, per store, the writers that remove rows (folder delete, move)
 * with the backfill that inserts them (`drive-folder-backfill.service.ts`).
 * Held to the end of the caller's transaction. A remover deletes a folder's
 * sources (files, rooms) first and its rows last under this lock, and the
 * backfill checks the sources in a statement that starts after it took the
 * lock: so the backfill either inserts before the rows are deleted, or sees
 * the sources gone. Order by the actual signed lock keys so even
 * colliding store hashes cannot invert the order between transactions.
 */
export async function lockDriveFolderStores(
  tx: Prisma.TransactionClient,
  stores: Iterable<{ sourceScope: FileSourceScope; ownerId: string }>,
): Promise<void> {
  const storesToLock = [...stores].map(
    ({ sourceScope, ownerId }) => `${sourceScope}:${ownerId}`,
  );
  await tx.$queryRaw`
    SELECT pg_advisory_xact_lock(${DRIVE_FOLDER_LOCK_NAMESPACE}::int, key)::text
    FROM (
      SELECT DISTINCT hashtext(store) AS key
      FROM unnest(${storesToLock}::text[]) AS stores(store)
      ORDER BY key
    ) AS locks`;
}

export function withLockedDriveFolderStores<T>(
  stores: Iterable<Pick<DriveFolderStore, "sourceScope" | "ownerId">>,
  write: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await lockDriveFolderStores(tx, stores);
      return write(tx);
    },
    { maxWait: 5_000, timeout: 10_000 },
  );
}

function toSourceScope(scope: "user" | "organization"): FileSourceScope {
  return scope === "user" ? FileSourceScope.USER : FileSourceScope.ORGANIZATION;
}

/**
 * Whether the store has a row for this folder. A folder emptied by deleting
 * or moving its files keeps its row and is still listed, so a delete,
 * rename, move or data room accepts it as well as one Blob shows.
 */
export async function hasDriveFolderRow(input: {
  scope: "user" | "organization";
  ownerId: string;
  folderPath: string;
}): Promise<boolean> {
  const path = normalizeDriveFolderPath(input.folderPath);
  if (!path) return false;
  const row = await prisma.driveFolder.findUnique({
    where: {
      sourceScope_ownerId_path: {
        sourceScope: toSourceScope(input.scope),
        ownerId: input.ownerId,
        path,
      },
    },
    select: { id: true },
  });
  return row !== null;
}

interface DriveFolderStore {
  workspaceId: string;
  sourceScope: FileSourceScope;
  ownerId: string;
}

async function insertFolders(
  store: DriveFolderStore,
  folderPaths: Iterable<string>,
  createdByUserId: string | null,
  client: Prisma.TransactionClient,
): Promise<void> {
  // Sorted, so two writers of overlapping folders insert in one order and
  // cannot wait on each other's rows crosswise.
  const paths = [
    ...new Set([...folderPaths].flatMap((path) => withAncestors(path))),
  ].sort(compareFolderPaths);
  if (paths.length === 0) return;
  await client.driveFolder.createMany({
    data: paths.map((path) => ({ ...store, path, createdByUserId })),
    skipDuplicates: true,
  });
}

/** Records a folder made on its own, and its ancestors. */
export async function ensureDriveFolder(
  input: {
    workspaceId: string;
    scope: "user" | "organization";
    ownerId: string;
    folderPath: string;
    createdByUserId?: string;
  },
  client: Prisma.TransactionClient = prisma,
): Promise<void> {
  const folderPath = normalizeDriveFolderPath(input.folderPath);
  if (!folderPath) return;
  const store = {
    workspaceId: input.workspaceId,
    sourceScope: toSourceScope(input.scope),
    ownerId: input.ownerId,
  };
  await insertFolders(
    store,
    [folderPath],
    input.createdByUserId ?? null,
    client,
  );
  if (!input.createdByUserId) return;
  // A row an emptied folder left behind: this user makes the folder again.
  // Its ancestors were there, so they keep who made them.
  await client.driveFolder.updateMany({
    where: {
      sourceScope: store.sourceScope,
      ownerId: store.ownerId,
      path: folderPath,
      createdByUserId: null,
    },
    data: { createdByUserId: input.createdByUserId },
  });
}

/**
 * Records the folders that hold these Drive pathnames. Called by every write
 * that puts an object at a pathname, in that write's transaction when it has
 * one. A pathname at the top level of its store, or outside Drive, has none.
 */
export async function ensureDriveFoldersHolding(
  workspaceId: string,
  pathnames: readonly string[],
  client: Prisma.TransactionClient = prisma,
): Promise<void> {
  const byStore = new Map<
    string,
    { store: DriveFolderStore; paths: string[] }
  >();
  for (const pathname of pathnames) {
    const owner = driveOwnerOf(pathname);
    const folderPath = normalizeDriveFolderPath(
      driveFolderPathFromSourceId(pathname) ?? "",
    );
    if (!owner || !folderPath) continue;
    const key = `${owner.sourceScope}:${owner.ownerId}`;
    const entry = byStore.get(key) ?? {
      store: {
        workspaceId,
        sourceScope: owner.sourceScope,
        ownerId: owner.ownerId,
      },
      paths: [],
    };
    entry.paths.push(folderPath);
    byStore.set(key, entry);
  }
  for (const { store, paths } of byStore.values()) {
    await insertFolders(store, paths, null, client);
  }
}

/**
 * Records the folders Blob still shows under a folder whose rows were just
 * removed. A delete or move decides from a listing made before it removed the
 * rows, so an upload or New folder that landed since would keep its object
 * and lose its rows. Every writer records its rows again after its object is
 * written, so one that lands after this listing has them too.
 */
export async function restoreFoldersBlobStillShows(input: {
  workspaceId: string;
  scope: "user" | "organization";
  ownerId: string;
  folderPath: string;
}): Promise<void> {
  const prefix =
    input.scope === "user"
      ? buildUserDriveFolderPrefix(input.ownerId, input.folderPath)
      : buildOrganizationDriveFolderPrefix(input.ownerId, input.folderPath);
  // The source is already gone. A retry cannot rebase shares or remove rooms.
  try {
    let cursor: string | undefined;
    do {
      const page = await driveList({ prefix, cursor, limit: 1_000 });
      await ensureDriveFoldersHolding(
        input.workspaceId,
        page.blobs.map((blob) => blob.pathname),
      );
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
  } catch (cause) {
    recordCoreWarning(
      { operation: "drive_folder_repair", workspaceId: input.workspaceId },
      {
        message: "Could not restore Drive folder rows",
        why: "Repair failed after the source folder rows were removed.",
        fix: "Check Blob and database availability and reconcile missing folder rows against Blob.",
        cause,
      },
    );
  }
}

// Match workspace deletion's parent-first lock order. Advance xmin even for
// a legacy folder with no rows, invalidating in-flight Blob lookups.
export function lockFolderWorkspace(
  tx: Prisma.TransactionClient,
  workspaceId: string,
) {
  return tx.$executeRaw`
    UPDATE ${sharedTable("workspace")} SET "updatedAt" = "updatedAt"
    WHERE id = ${workspaceId}::uuid`;
}

function removeFolderRows(
  tx: Prisma.TransactionClient,
  store: DriveFolderStore,
  path: string,
) {
  return tx.$executeRaw`
    DELETE FROM ${sharedTable("drive_folder")}
    WHERE "sourceScope" = ${store.sourceScope}::${sharedType("FileSourceScope")}
      AND "ownerId" = ${store.ownerId}
      AND ("path" = ${path} OR starts_with("path", ${`${path}/`}))`;
}

/**
 * Moves a folder's rows, its subfolders included, from one path to another,
 * after locking the store and workspace in the caller’s transaction. Used by
 * `rebaseDataRooms`, so a room and its rows change path together.
 */
export async function moveDriveFolderRows(
  tx: Prisma.TransactionClient,
  store: DriveFolderStore,
  from: string,
  to: string,
  phase: "beforeBlob" | "afterBlob" | "rowsOnly",
) {
  const { sourceScope } = store;
  const rows = await tx.$queryRaw<
    { path: string; createdAt: Date; createdByUserId: string | null }[]
  >`
    SELECT "path", "createdAt", "createdByUserId"
    FROM ${sharedTable("drive_folder")}
    WHERE "sourceScope" = ${sourceScope}::${sharedType("FileSourceScope")}
      AND "ownerId" = ${store.ownerId}
      AND ("path" = ${from} OR starts_with("path", ${`${from}/`}))`;
  if (phase === "rowsOnly" && !rows.some((row) => row.path === from)) {
    throw notFound("Source folder not found");
  }
  const moved = rows.map((row) => ({
    ...store,
    path: `${to}${row.path.slice(from.length)}`,
    createdAt: row.createdAt,
    createdByUserId: row.createdByUserId,
  }));
  const movedPaths = new Set(moved.map((row) => row.path));
  // The target and its ancestors too: a folder from before these rows has
  // none to follow it.
  const added = withAncestors(to)
    .filter((path) => !movedPaths.has(path))
    .map((path) => ({ ...store, path, createdByUserId: null }));
  // Inserted, not re-pathed: a row already at a target path is skipped,
  // where an UPDATE onto it fails the unique key. One sorted statement, as
  // `insertFolders`.
  const inserted = await tx.driveFolder.createManyAndReturn({
    select: { id: true },
    data: [...moved, ...added].sort((a, b) =>
      compareFolderPaths(a.path, b.path),
    ),
    skipDuplicates: true,
  });
  // Reconciliation already inserted the destinations of moved objects.
  // Fill those placeholders without replacing an explicit target creator.
  if (phase === "afterBlob" && rows.length) {
    await tx.$executeRaw`
      UPDATE ${sharedTable("drive_folder")} AS target
      SET "createdAt" = source."createdAt",
          "createdByUserId" = source."createdByUserId",
          "updatedAt" = NOW() AT TIME ZONE 'UTC'
      FROM ${sharedTable("drive_folder")} AS source
      WHERE source."sourceScope" = ${sourceScope}::${sharedType("FileSourceScope")}
        AND source."ownerId" = ${store.ownerId}
        AND (source."path" = ${from} OR starts_with(source."path", ${`${from}/`}))
        AND target."sourceScope" = source."sourceScope"
        AND target."ownerId" = source."ownerId"
        AND target."path" = ${to} || substr(source."path", length(${from}) + 1)
        AND target."createdByUserId" IS NULL
        AND (target."createdAt", target."createdByUserId")
            IS DISTINCT FROM (source."createdAt", source."createdByUserId")`;
  }
  await removeFolderRows(tx, store, from);
  // A destination can already have empty folders, even at matching paths.
  // Undo only our inserts and restore the original source metadata.
  return async (undo: Prisma.TransactionClient) => {
    await undo.driveFolder.createMany({
      data: rows
        .map((row) => ({ ...store, ...row }))
        .sort((a, b) => compareFolderPaths(a.path, b.path)),
      skipDuplicates: true,
    });
    await undo.driveFolder.deleteMany({
      where: { id: { in: inserted.map((row) => row.id) } },
    });
  };
}

/**
 * Follows a folder that was renamed or moved, its subfolders included, once
 * its objects are at the new path. Rows already at the target stay: the ones
 * `reconcileDriveUploadMoves` recorded for the moved objects, one a
 * concurrent write made, or one an emptied folder left.
 */
export async function moveDriveFolder(input: {
  workspaceId: string;
  scope: "user" | "organization";
  ownerId: string;
  fromFolderPath: string;
  toFolderPath: string;
}): Promise<void> {
  const from = normalizeDriveFolderPath(input.fromFolderPath);
  const to = normalizeDriveFolderPath(input.toFolderPath);
  if (!from || !to || from === to) return;
  const sourceScope = toSourceScope(input.scope);
  const store = {
    workspaceId: input.workspaceId,
    sourceScope,
    ownerId: input.ownerId,
  };

  await withLockedDriveFolderStores([store], async (tx) => {
    await lockFolderWorkspace(tx, store.workspaceId);
    await moveDriveFolderRows(tx, store, from, to, "afterBlob");
  });
  await restoreFoldersBlobStillShows({ ...input, folderPath: from });
}

/**
 * Forgets a deleted folder, its subfolders included, once its objects are
 * gone.
 */
export async function deleteDriveFolder(input: {
  workspaceId: string;
  scope: "user" | "organization";
  ownerId: string;
  folderPath: string;
}): Promise<void> {
  const folderPath = normalizeDriveFolderPath(input.folderPath);
  if (!folderPath) return;
  const store = {
    workspaceId: input.workspaceId,
    sourceScope: toSourceScope(input.scope),
    ownerId: input.ownerId,
  };
  const { rooms, removed } = await withLockedDriveFolderStores(
    [store],
    async (tx) => {
      await lockFolderWorkspace(tx, store.workspaceId);
      const rooms = await tx.$executeRaw`
        DELETE FROM ${sharedTable("data_room")}
        WHERE "sourceScope" = ${store.sourceScope}::${sharedType("FileSourceScope")}
          AND "ownerId" = ${store.ownerId}
          AND ("folderPath" = ${folderPath} OR starts_with("folderPath", ${`${folderPath}/`}))`;
      return { rooms, removed: await removeFolderRows(tx, store, folderPath) };
    },
  );
  if (rooms > 0) forgetDriveRooms();
  if (removed > 0) await restoreFoldersBlobStillShows({ ...input, folderPath });
}
