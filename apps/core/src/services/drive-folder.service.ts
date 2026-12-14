import { FileSourceScope, type Prisma } from "@sokosumi/database";
import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";
import {
  driveFolderPathFromSourceId,
  normalizeDriveFolderPath,
} from "@sokosumi/utils";

import prisma from "@/lib/db/prisma";
import { driveOwnerOf } from "@/lib/drive-blob";

/**
 * The folder rows of a Drive store (`DriveFolder`).
 *
 * A folder used to exist only as a prefix of Blob pathnames, plus a marker
 * blob for an empty one. Every Drive write that puts a file or a folder at a
 * path now records the folder and its ancestors here too.
 *
 * Nothing reads these rows yet: Blob still answers whether a folder exists.
 * So a folder emptied by deleting or moving its files keeps its row while
 * Blob no longer shows it, and a rename or move first drops such rows from
 * where it lands.
 */

/** A folder path and every ancestor of it, shallowest first. */
function withAncestors(folderPath: string): string[] {
  const segments = folderPath.split("/");
  return segments.map((_, depth) => segments.slice(0, depth + 1).join("/"));
}

function toSourceScope(scope: "user" | "organization"): FileSourceScope {
  return scope === "user" ? FileSourceScope.USER : FileSourceScope.ORGANIZATION;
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
  ].sort();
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
    const folderPath = driveFolderPathFromSourceId(pathname);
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
 * Follows a folder that was renamed or moved, its subfolders included, once
 * its objects are at the new path.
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

  await prisma.$transaction(async (tx) => {
    // Blob had nothing at the target, so a row there is a folder that was
    // emptied earlier. Never the moved folder's own rows.
    await tx.$executeRaw`
      DELETE FROM ${sharedTable("drive_folder")}
      WHERE "sourceScope" = ${sourceScope}::${sharedType("FileSourceScope")}
        AND "ownerId" = ${input.ownerId}
        AND ("path" = ${to} OR starts_with("path", ${`${to}/`}))
        AND NOT ("path" = ${from} OR starts_with("path", ${`${from}/`}))`;
    // `length` in SQL: PostgreSQL counts characters, JavaScript UTF-16 units.
    await tx.$executeRaw`
      UPDATE ${sharedTable("drive_folder")}
      SET "path" = ${to}::text || substr("path", length(${from}::text) + 1),
          "updatedAt" = ${new Date()}
      WHERE "sourceScope" = ${sourceScope}::${sharedType("FileSourceScope")}
        AND "ownerId" = ${input.ownerId}
        AND ("path" = ${from} OR starts_with("path", ${`${from}/`}))`;
    // A folder from before these rows has none to follow it.
    await insertFolders(
      { workspaceId: input.workspaceId, sourceScope, ownerId: input.ownerId },
      [to],
      null,
      tx,
    );
  });
}

/** Forgets a deleted folder, its subfolders included. */
export async function deleteDriveFolder(input: {
  scope: "user" | "organization";
  ownerId: string;
  folderPath: string;
}): Promise<void> {
  const folderPath = normalizeDriveFolderPath(input.folderPath);
  if (!folderPath) return;
  await prisma.$executeRaw`
    DELETE FROM ${sharedTable("drive_folder")}
    WHERE "sourceScope" = ${toSourceScope(input.scope)}::${sharedType("FileSourceScope")}
      AND "ownerId" = ${input.ownerId}
      AND ("path" = ${folderPath} OR starts_with("path", ${`${folderPath}/`}))`;
}
