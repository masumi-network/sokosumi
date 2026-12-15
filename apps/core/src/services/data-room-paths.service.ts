import { FileSourceScope } from "@sokosumi/database";
import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";
import { normalizeDriveFolderPath } from "@sokosumi/utils";

import { badRequest } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import {
  driveRoomsOf,
  forgetDriveRooms,
  roomContaining,
} from "@/lib/drive-blob";
import {
  lockFolderWorkspace,
  moveDriveFolderRows,
  withLockedDriveFolderStores,
} from "@/services/drive-folder.service";

function sourceScopeOf(scope: "user" | "organization"): FileSourceScope {
  return scope === "user" ? FileSourceScope.USER : FileSourceScope.ORGANIZATION;
}

/**
 * Refuses a folder move or rename that would put one data room inside
 * another: a room's people and log are its own, and nesting would make a
 * file belong to two.
 */
export async function assertDataRoomMoveAllowed(input: {
  scope: "user" | "organization";
  ownerId: string;
  fromFolderPath: string;
  toFolderPath: string;
}): Promise<void> {
  const from = normalizeDriveFolderPath(input.fromFolderPath);
  const to = normalizeDriveFolderPath(input.toFolderPath);
  const rooms = await driveRoomsOf(sourceScopeOf(input.scope), input.ownerId);
  const carried = (folderPath: string) =>
    folderPath === from || folderPath.startsWith(`${from}/`);
  const carriesRoom = rooms.some((room) => carried(room.folderPath));
  const landsInRoom = roomContaining(
    rooms.filter((room) => !carried(room.folderPath)),
    to,
  );
  if (carriesRoom && landsInRoom)
    throw badRequest("A data room cannot go inside another data room");
}

/**
 * Keeps data rooms on a folder that moved or was renamed, its subfolders
 * included. Runs **before** the objects move: once the room names the new
 * path, the moved objects are written to the private store, and the read
 * fallback still finds the ones not moved yet at the old path.
 */
export async function rebaseDataRooms(input: {
  workspaceId: string;
  scope: "user" | "organization";
  ownerId: string;
  fromFolderPath: string;
  toFolderPath: string;
  /** Only these rooms: undoing a rebase moves back exactly what it moved. */
  roomIds?: readonly string[];
}): Promise<string[]> {
  const from = normalizeDriveFolderPath(input.fromFolderPath);
  const to = normalizeDriveFolderPath(input.toFolderPath);
  if (!from || !to || from === to) return [];
  const store = {
    workspaceId: input.workspaceId,
    sourceScope: sourceScopeOf(input.scope),
    ownerId: input.ownerId,
  };
  // A room's rows move with it, in one transaction: rows left at the old
  // path would name a private room and its subfolders to everyone, since
  // the old path is no longer a room. Rooms are read under the same locks.
  const moved = await withLockedDriveFolderStores([store], async (tx) => {
    // The workspace before its rooms: workspace deletion locks it first.
    await lockFolderWorkspace(tx, store.workspaceId);
    const rooms = await tx.$queryRaw<{ id: string; folderPath: string }[]>`
      SELECT id, "folderPath" FROM ${sharedTable("data_room")}
      WHERE "sourceScope" = ${store.sourceScope}::${sharedType("FileSourceScope")}
        AND "ownerId" = ${store.ownerId}
        AND ("folderPath" = ${from} OR starts_with("folderPath", ${`${from}/`}))
      ORDER BY "folderPath"
      FOR UPDATE`;
    const selected = input.roomIds
      ? rooms.filter((room) => input.roomIds?.includes(room.id))
      : rooms;
    for (const room of selected) {
      const folderPath = `${to}${room.folderPath.slice(from.length)}`;
      await tx.dataRoom.update({
        where: { id: room.id },
        data: { folderPath },
      });
      await moveDriveFolderRows(tx, store, room.folderPath, folderPath);
    }
    return selected.map((room) => room.id);
  });
  if (moved.length > 0) forgetDriveRooms();
  return moved;
}

/** Forgets the data rooms on a deleted folder, its subfolders included. */
export async function deleteDataRoomsUnder(input: {
  scope: "user" | "organization";
  ownerId: string;
  folderPath: string;
}): Promise<void> {
  const folderPath = normalizeDriveFolderPath(input.folderPath);
  if (!folderPath) return;
  const { count } = await prisma.dataRoom.deleteMany({
    where: {
      sourceScope: sourceScopeOf(input.scope),
      ownerId: input.ownerId,
      OR: [{ folderPath }, { folderPath: { startsWith: `${folderPath}/` } }],
    },
  });
  if (count > 0) forgetDriveRooms();
}
