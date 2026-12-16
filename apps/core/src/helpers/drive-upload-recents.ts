import {
  DataRoomStorage,
  FileSourceKind,
  FileSourceScope,
} from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";

import { getEnv } from "@/config/env";
import prisma from "@/lib/db/prisma";
import { driveOwnerOf, driveRoomsOf, roomContaining } from "@/lib/drive-blob";
import type { DriveRecentsItem } from "@/schemas/drive-recents.schema";

/**
 * Drive files for Recents, newest first, from their catalog rows.
 *
 * Blob lists a store in pathname order, so Recents had to walk all of it on
 * every request (12 s at p95). A store whose adoption has finished
 * (`backfilledAt`) has a live `file_resource` row for every file, because every
 * writer goes through `file-catalog.service.ts`, so this reads those instead.
 */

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

function encodeCursor(row: Row): string {
  return `${row.activityAt.toISOString()}|${row.id}`;
}

function decodeCursor(cursor: string): { at: Date; id: string } | null {
  const [at, id] = cursor.split("|");
  const date = at ? new Date(at) : null;
  return date && !Number.isNaN(date.getTime()) && id ? { at: date, id } : null;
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
  const after = input.cursor ? decodeCursor(input.cursor) : null;
  const search = input.searchQuery?.trim() ?? "";
  const hiddenPrefixes = (input.hiddenRoomFolders ?? []).map(
    (folder) => `${input.prefix}${folder}/`,
  );
  const utc = (date: Date) =>
    PrismaRaw.sql`(${date.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;

  // Blob's `uploadedAt` is when the bytes last landed: the first upload, or
  // the newest version after a replace or edit. An adopted file's resource
  // carries its Blob `uploadedAt` as `createdAt`; its version row does not.
  const rows = await prisma.$queryRaw<Row[]>`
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
        AND fr."sourceScope" = ${sourceScope}::${sharedType("FileSourceScope")}
        AND fr.lifecycle = 'ACTIVE'::${sharedType("FileResourceLifecycle")}
        AND fr."tombstonedAt" IS NULL
        AND starts_with(fr."sourceId", ${input.prefix})
        ${input.pathnames ? PrismaRaw.sql`AND fr."sourceId" = ANY(${[...input.pathnames]}::text[])` : PrismaRaw.empty}
        ${search ? PrismaRaw.sql`AND strpos(lower(regexp_replace(fr."sourceId", '^.*/', '')), lower(${search})) > 0` : PrismaRaw.empty}
        ${
          hiddenPrefixes.length
            ? PrismaRaw.sql`AND NOT EXISTS (
                SELECT 1 FROM unnest(${hiddenPrefixes}::text[]) AS hidden(prefix)
                WHERE starts_with(fr."sourceId", hidden.prefix)
              )`
            : PrismaRaw.empty
        }
    ) files
    WHERE TRUE
      ${input.notAfter ? PrismaRaw.sql`AND files."activityAt" <= ${utc(input.notAfter)}` : PrismaRaw.empty}
      ${after ? PrismaRaw.sql`AND (files."activityAt", files.id::uuid) < (${utc(after.at)}, ${after.id}::uuid)` : PrismaRaw.empty}
    ORDER BY files."activityAt" DESC, files.id::uuid DESC
    LIMIT ${input.take + 1}
  `;

  const hasMore = rows.length > input.take;
  const page = rows.slice(0, input.take);

  const env = getEnv();
  const publicStoreId = storeIdOf(env.BLOB_READ_WRITE_TOKEN);
  const privateStoreId = storeIdOf(env.DATA_ROOM_BLOB_READ_WRITE_TOKEN);
  const owner = driveOwnerOf(input.prefix);
  const rooms = owner
    ? await driveRoomsOf(owner.sourceScope, owner.ownerId)
    : [];

  const items = page.flatMap((row) => {
    const name = row.sourceId.split("/").filter(Boolean).pop();
    if (!name) return [];
    const room = roomContaining(rooms, driveOwnerOf(row.sourceId)?.path ?? "");
    // Where `driveWriteStore` routes the bytes: a room's, unless it is moving out.
    const dataRoom =
      !!room && !!privateStoreId && room.storage !== DataRoomStorage.MOVING_OUT;
    const storeId = dataRoom ? privateStoreId : publicStoreId;
    return [
      {
        kind: "drive-file" as const,
        name,
        fileUrl: blobUrl(
          storeId ?? "local",
          dataRoom ? "private" : "public",
          row.sourceId,
        ),
        pathname: row.sourceId,
        size: row.sizeBytes ?? 0,
        activityAt: row.activityAt.toISOString(),
        resourceId: row.id,
        category: null,
        tags: [],
        dataRoom,
      },
    ];
  });

  const last = page[page.length - 1];
  return {
    items,
    hasMore,
    nextCursor: hasMore && last ? encodeCursor(last) : null,
  };
}
