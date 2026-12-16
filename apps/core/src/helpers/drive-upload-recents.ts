import { FileSourceKind, FileSourceScope } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";

import { getEnv } from "@/config/env";
import { driveRecentsDriveFileNameMatchesSearch } from "@/helpers/drive-recents";
import prisma from "@/lib/db/prisma";
import { driveOwnerOf, driveRoomsOf, roomContaining } from "@/lib/drive-blob";
import type { DriveRecentsItem } from "@/schemas/drive-recents.schema";

/**
 * Drive files for Recents, newest first, from their catalog rows.
 *
 * Blob lists a store in pathname order, so Recents had to walk all of it on
 * every request (12 s at p95). Recents reads these rows only while
 * `isDriveStoreCatalogReadable` says they match Blob: verified by a check, no
 * reservation unsettled, no data room moving. So this reads live rows alone,
 * looks up no bytes, and every room's files are in the private store.
 */

/** Rows read per statement while a name search filters them. */
const SEARCH_SCAN_ROWS = 500;

export interface DriveUploadRecentsBatch {
  items: Extract<DriveRecentsItem, { kind: "drive-file" }>[];
  hasMore: boolean;
  nextCursor: string | null;
}

interface Row {
  id: string;
  sourceId: string;
  sizeBytes: number | null;
  activityAt: Date;
}

/** A read-write token is `vercel_blob_rw_{storeId}_{secret}`. */
function storeIdOf(token: string | undefined): string | null {
  return token?.split("_")[3]?.toLowerCase() || null;
}

/** The address `@vercel/blob` gives an object, built as the SDK builds it. */
function blobUrl(storeId: string, access: string, pathname: string): string {
  return `https://${storeId}.${access}.blob.vercel-storage.com/${pathname}`;
}

function decodeCursor(cursor: string): { at: Date; id: string } | null {
  const [at, id] = cursor.split("|");
  const date = at ? new Date(at) : null;
  return date && !Number.isNaN(date.getTime()) && id ? { at: date, id } : null;
}

const utc = (date: Date) =>
  PrismaRaw.sql`(${date.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;

async function readRows(input: {
  workspaceId: string;
  sourceScope: FileSourceScope;
  prefix: string;
  take: number;
  after: { at: Date; id: string } | null;
  notAfter?: Date;
  pathnames?: ReadonlySet<string>;
  hiddenPrefixes: string[];
}): Promise<Row[]> {
  // Blob's `uploadedAt` is when the bytes last landed: the first upload, or
  // the newest version after a replace or edit. An adopted file's resource
  // carries its Blob `uploadedAt` as `createdAt`; its version row does not.
  // Only exact string tests here (`starts_with`, `= ANY`): a name search is
  // JavaScript's, since PostgreSQL's `lower` folds other letters (`ς`).
  return prisma.$queryRaw<Row[]>`
    SELECT * FROM (
      SELECT
        fr.id::text AS id,
        fr."sourceId",
        fr."sizeBytes",
        CASE WHEN fr."contentRevision" > 1 AND fv."createdAt" IS NOT NULL
          THEN fv."createdAt" ELSE fr."createdAt" END AS "activityAt"
      FROM ${sharedTable("file_resource")} fr
      LEFT JOIN ${sharedTable("file_version")} fv
        ON fv."resourceId" = fr.id AND fv.revision = fr."contentRevision"
      WHERE fr."workspaceId" = ${input.workspaceId}::uuid
        AND fr."sourceKind" = ${FileSourceKind.DRIVE_UPLOAD}::${sharedType("FileSourceKind")}
        AND fr."sourceScope" = ${input.sourceScope}::${sharedType("FileSourceScope")}
        AND fr.lifecycle = 'ACTIVE'::${sharedType("FileResourceLifecycle")}
        AND fr."tombstonedAt" IS NULL
        AND starts_with(fr."sourceId", ${input.prefix})
        ${input.pathnames ? PrismaRaw.sql`AND fr."sourceId" = ANY(${[...input.pathnames]}::text[])` : PrismaRaw.empty}
        ${
          input.hiddenPrefixes.length
            ? PrismaRaw.sql`AND NOT EXISTS (
                SELECT 1 FROM unnest(${input.hiddenPrefixes}::text[]) AS hidden(prefix)
                WHERE starts_with(fr."sourceId", hidden.prefix)
              )`
            : PrismaRaw.empty
        }
    ) files
    WHERE TRUE
      ${input.notAfter ? PrismaRaw.sql`AND files."activityAt" <= ${utc(input.notAfter)}` : PrismaRaw.empty}
      ${input.after ? PrismaRaw.sql`AND (files."activityAt", files.id::uuid) < (${utc(input.after.at)}, ${input.after.id}::uuid)` : PrismaRaw.empty}
    ORDER BY files."activityAt" DESC, files.id::uuid DESC
    LIMIT ${input.take + 1}
  `;
}

export async function fetchDriveUploadRecentsBatch(input: {
  workspaceId: string;
  scope: "user" | "organization";
  /** The store's pathname prefix, `drive/<kind>/<ownerId>/`. */
  prefix: string;
  take: number;
  /** This source's own keyset, from the batch before. */
  cursor?: string;
  /** The page boundary: nothing newer than it belongs on this page. */
  notAfter?: Date;
  searchQuery?: string;
  /** Only these pathnames (the tag filter). */
  pathnames?: ReadonlySet<string>;
  /** Folder paths, within the store, the reader may not see. */
  hiddenRoomFolders?: readonly string[];
}): Promise<DriveUploadRecentsBatch> {
  const sourceScope =
    input.scope === "user"
      ? FileSourceScope.USER
      : FileSourceScope.ORGANIZATION;
  const search = input.searchQuery?.trim() ?? "";
  const hiddenPrefixes = (input.hiddenRoomFolders ?? []).map(
    (folder) => `${input.prefix}${folder}/`,
  );

  // A search reads wider statements and keeps the rows whose name matches,
  // until it has a batch or the store ends.
  const matched: (Row & { name: string })[] = [];
  let after = input.cursor ? decodeCursor(input.cursor) : null;
  let hasMore = true;
  while (hasMore && matched.length < input.take) {
    const take = search ? SEARCH_SCAN_ROWS : input.take - matched.length;
    const rows = await readRows({
      workspaceId: input.workspaceId,
      sourceScope,
      prefix: input.prefix,
      take,
      after,
      notAfter: input.notAfter,
      pathnames: input.pathnames,
      hiddenPrefixes,
    });
    hasMore = rows.length > take;
    let scanned = rows.slice(0, take);
    for (const [index, row] of scanned.entries()) {
      const name = row.sourceId.split("/").filter(Boolean).pop();
      if (name && driveRecentsDriveFileNameMatchesSearch(name, search)) {
        matched.push({ ...row, name });
        if (matched.length === input.take) {
          // The rest of this statement is read again by the next batch.
          hasMore = hasMore || index < scanned.length - 1;
          scanned = scanned.slice(0, index + 1);
          break;
        }
      }
    }
    const last = scanned[scanned.length - 1];
    if (last) after = { at: last.activityAt, id: last.id };
  }

  const env = getEnv();
  const publicStoreId = storeIdOf(env.BLOB_READ_WRITE_TOKEN) ?? "local";
  const privateStoreId = storeIdOf(env.DATA_ROOM_BLOB_READ_WRITE_TOKEN);
  const owner = driveOwnerOf(input.prefix);
  const rooms = owner
    ? await driveRoomsOf(owner.sourceScope, owner.ownerId)
    : [];

  const items = matched.map((row) => {
    const room = roomContaining(rooms, driveOwnerOf(row.sourceId)?.path ?? "");
    // No room is moving here, so a room's files are in the private store.
    const dataRoom = !!room && !!privateStoreId;
    return {
      kind: "drive-file" as const,
      name: row.name,
      fileUrl: dataRoom
        ? blobUrl(privateStoreId, "private", row.sourceId)
        : blobUrl(publicStoreId, "public", row.sourceId),
      pathname: row.sourceId,
      size: row.sizeBytes ?? 0,
      activityAt: row.activityAt.toISOString(),
      resourceId: row.id,
      category: null,
      tags: [],
      dataRoom,
    };
  });

  return {
    items,
    hasMore,
    nextCursor:
      hasMore && after ? `${after.at.toISOString()}|${after.id}` : null,
  };
}
