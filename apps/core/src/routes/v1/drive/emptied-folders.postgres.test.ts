import { randomUUID } from "node:crypto";

import { FileSourceScope } from "@sokosumi/database";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

/**
 * A folder emptied of its files keeps its `drive_folder` row and is listed,
 * so it can be deleted, renamed, moved and made a data room like one Blob
 * shows. Blob holds nothing here: only the rows say the folder exists.
 */

const { BlobNotFoundError } = vi.hoisted(() => ({
  BlobNotFoundError: class BlobNotFoundError extends Error {},
}));
vi.mock("@vercel/blob", () => ({
  list: vi.fn(async () => ({ blobs: [], hasMore: false })),
  head: vi.fn(async () => {
    throw new BlobNotFoundError("none");
  }),
  BlobNotFoundError,
}));
// Pass-through spies: a case below makes one Blob move or row write fail.
vi.mock("@/lib/drive-blob", { spy: true });
vi.mock("@/services/drive-folder.service", { spy: true });
vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});
vi.mock("@/helpers/drive-file-access", () => ({
  drivePathOf: (pathname: string) => pathname.split("/").slice(3).join("/"),
  requireDriveFileAccess: vi.fn(async () => ({ hiddenRoomFolders: [] })),
}));
vi.mock("@/helpers/drive-tasks-workspace", () => ({
  resolveDriveTasksWorkspace: vi.fn(async () => ({ workspaceId })),
}));
vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      BLOB_READ_WRITE_TOKEN: "t",
      DATA_ROOM_BLOB_READ_WRITE_TOKEN: "p",
    }),
  };
});

import { sharedTable } from "@sokosumi/database/sql-tables";
import { errorHandler } from "@/helpers/error-handler";
import prisma from "@/lib/db/prisma";
import * as driveBlob from "@/lib/drive-blob";
import { forgetDriveRooms } from "@/lib/drive-blob";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import { createDataRoom } from "@/services/data-room.service";
import { rebaseDataRooms } from "@/services/data-room-paths.service";
import {
  lockDriveFolderStores,
  moveDriveFolderRows,
} from "@/services/drive-folder.service";
import mountMove from "./files/move.js";
import mountFolderDelete from "./folders/delete.js";
import mountFolderRename from "./folders/rename.js";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const suffix = randomUUID().slice(0, 8);
let userId = "";
let workspaceId = "";

function app(mount: (app: OpenAPIHonoWithAuth) => void) {
  const instance = new OpenAPIHonoWithAuth();
  instance.onError(errorHandler);
  instance.use("*", async (c, next) => {
    c.set("authContext", {
      actor: "user",
      userId,
      organizationId: null,
      role: "user",
      authenticationMethod: "session",
    });
    await next();
  });
  mount(instance);
  return instance;
}

function send(
  mount: (app: OpenAPIHonoWithAuth) => void,
  path: string,
  method: string,
  body: unknown,
) {
  return app(mount).request(path, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function seed(paths: string[]) {
  await prisma.driveFolder.createMany({
    data: paths.map((path) => ({
      workspaceId,
      sourceScope: FileSourceScope.USER,
      ownerId: userId,
      path,
    })),
  });
}

async function room(folderPath: string) {
  await prisma.dataRoom.create({
    data: {
      workspaceId,
      sourceScope: FileSourceScope.USER,
      ownerId: userId,
      folderPath,
      createdByUserId: userId,
      token: `t-${randomUUID()}`,
    },
  });
}

async function roomPath(): Promise<string> {
  return (await prisma.dataRoom.findFirstOrThrow({ where: { workspaceId } }))
    .folderPath;
}

async function folders(): Promise<string[]> {
  const rows = await prisma.driveFolder.findMany({
    where: { ownerId: userId },
    select: { path: true },
  });
  return rows.map((row) => row.path).sort();
}

describe.skipIf(!enabled)("emptied Drive folders on PostgreSQL", () => {
  beforeAll(async () => {
    const user = await prisma.user.create({
      data: {
        name: "Emptied folder owner",
        email: `drive-emptied-${suffix}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    userId = user.id;
    workspaceId = (
      await prisma.workspace.create({
        data: { userId },
        select: { id: true },
      })
    ).id;
  });

  beforeEach(async () => {
    await prisma.dataRoom.deleteMany({ where: { workspaceId } });
    await prisma.driveFolder.deleteMany({ where: { workspaceId } });
    forgetDriveRooms();
    vi.mocked(driveBlob.driveHasAny).mockRestore();
    vi.mocked(driveBlob.driveList).mockRestore();
    vi.mocked(driveBlob.driveHead).mockRestore();
  });

  afterAll(async () => {
    if (!enabled) return;
    await prisma.dataRoom.deleteMany({ where: { workspaceId } });
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  it("deletes an emptied folder, and still 404s one with no row", async () => {
    await seed(["Reports", "Reports/Q4", "Keep"]);
    await room("Reports/Q4");
    await room("Keep");

    const deleted = await send(mountFolderDelete, "/delete", "DELETE", {
      scope: "me",
      folderPath: "Reports",
    });
    expect(deleted.status).toBe(204);
    expect(await folders()).toEqual(["Keep"]);
    expect(
      await prisma.dataRoom.findMany({
        where: { workspaceId },
        select: { folderPath: true },
      }),
    ).toEqual([{ folderPath: "Keep" }]);

    const missing = await send(mountFolderDelete, "/delete", "DELETE", {
      scope: "me",
      folderPath: "Nowhere",
    });
    expect(missing.status).toBe(404);
  });

  it("renames an emptied folder, into an emptied target too, and 404s a missing one", async () => {
    await seed(["Reports", "Reports/Q4", "Taken"]);

    const renamed = await send(mountFolderRename, "/rename", "PATCH", {
      scope: "me",
      oldFolderPath: "Reports",
      newFolderPath: "Archive",
    });
    expect(renamed.status).toBe(200);
    expect(await folders()).toEqual(["Archive", "Archive/Q4", "Taken"]);

    const onto = await send(mountFolderRename, "/rename", "PATCH", {
      scope: "me",
      oldFolderPath: "Archive",
      newFolderPath: "Taken",
    });
    // Blob decides a conflict, not rows: an empty target takes the folder in,
    // so a room rename whose rows already moved can be retried.
    expect(onto.status).toBe(200);
    expect(await folders()).toEqual(["Taken", "Taken/Q4"]);

    const missing = await send(mountFolderRename, "/rename", "PATCH", {
      scope: "me",
      oldFolderPath: "Nowhere",
      newFolderPath: "Elsewhere",
    });
    expect(missing.status).toBe(404);
    expect(await folders()).toEqual(["Taken", "Taken/Q4"]);
  });

  it("rejects an ancestor target without losing a child mapped onto the source", async () => {
    await seed(["A", "A/B", "A/B/B"]);
    const response = await send(mountFolderRename, "/rename", "PATCH", {
      scope: "me",
      oldFolderPath: "A/B",
      newFolderPath: "A",
    });
    expect(response.status).toBe(400);
    expect(await folders()).toEqual(["A", "A/B", "A/B/B"]);
  });

  it("rejects a stale source after waiting for the store lock", async () => {
    await seed(["Source"]);
    const { writer } = await prisma.$transaction(async (tx) => {
      await lockDriveFolderStores(tx, [
        { sourceScope: FileSourceScope.USER, ownerId: userId },
      ]);
      const writer = send(mountFolderRename, "/rename", "PATCH", {
        scope: "me",
        oldFolderPath: "Source",
        newFolderPath: "Second",
      });
      await vi.waitFor(
        async () => {
          const waiters = await tx.$queryRaw<{ pid: number }[]>`
          SELECT pid FROM pg_locks WHERE NOT granted
            AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`;
          expect(waiters).toHaveLength(1);
        },
        { timeout: 3000 },
      );
      await tx.driveFolder.updateMany({
        where: { workspaceId, path: "Source" },
        data: { path: "First" },
      });
      return { writer };
    });
    expect((await writer).status).toBe(404);
    expect(await folders()).toEqual(["First"]);
  });

  it("moves an emptied folder, and 404s a missing one", async () => {
    await seed(["Reports", "Reports/Q4", "Old"]);
    await room("Reports/Q4");

    const moved = await send(mountMove, "/move", "PATCH", {
      itemType: "folder",
      sourcePathname: "Reports",
      targetFolderPath: "Old",
      scope: "me",
    });
    expect(moved.status).toBe(200);
    expect(await roomPath()).toBe("Old/Reports/Q4");
    expect(await folders()).toEqual(["Old", "Old/Reports", "Old/Reports/Q4"]);

    const missing = await send(mountMove, "/move", "PATCH", {
      itemType: "folder",
      sourcePathname: "Nowhere",
      targetFolderPath: "Old",
      scope: "me",
    });
    expect(missing.status).toBe(404);
  });

  it("makes an emptied folder a data room", async () => {
    await seed(["Deals"]);

    const room = await createDataRoom({
      store: { workspaceId, scope: "user", ownerId: userId },
      folderPath: "Deals",
      userId,
    });
    expect(room.folderPath).toBe("Deals");
    await expect(
      createDataRoom({
        store: { workspaceId, scope: "user", ownerId: userId },
        folderPath: "Nowhere",
        userId,
      }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("moves a data room's rows with the room", async () => {
    // A later folder-row move can fail and is only logged; the room's own
    // rows must not stay at a path that is no longer a room.
    await seed(["Deals", "Deals/Acme"]);
    await prisma.dataRoom.create({
      data: {
        workspaceId,
        sourceScope: FileSourceScope.USER,
        ownerId: userId,
        folderPath: "Deals",
        createdByUserId: userId,
        token: `t-${suffix}`,
      },
    });

    await rebaseDataRooms({
      rowsOnly: false,
      workspaceId,
      scope: "user",
      ownerId: userId,
      fromFolderPath: "Deals",
      toFolderPath: "Closed",
    });

    expect(await folders()).toEqual(["Closed", "Closed/Acme"]);
    expect(await roomPath()).toBe("Closed");
  });

  it("locks the workspace before the room when it moves a room", async () => {
    // Workspace deletion locks the workspace, then cascades to its rooms.
    await seed(["Deals"]);
    await room("Deals");
    const { writer, available } = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM ${sharedTable("workspace")} WHERE id = ${workspaceId}::uuid FOR UPDATE`;
      const writer = rebaseDataRooms({
        rowsOnly: false,
        workspaceId,
        scope: "user",
        ownerId: userId,
        fromFolderPath: "Deals",
        toFolderPath: "Closed",
      });
      await vi.waitFor(
        async () => {
          const waiters = await tx.$queryRaw<{ pid: number }[]>`
            SELECT pid FROM pg_locks WHERE NOT granted
              AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`;
          expect(waiters).toHaveLength(1);
        },
        { timeout: 3000 },
      );
      // The cascade must still be able to lock the room.
      const available = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM ${sharedTable("data_room")}
        WHERE "workspaceId" = ${workspaceId}::uuid FOR UPDATE SKIP LOCKED`;
      return { writer, available };
    });
    await writer;
    expect(available).toHaveLength(1);
    expect(await roomPath()).toBe("Closed");
  });

  it.each([
    { destination: [] },
    { destination: ["Closed", "Closed/Acme", "Closed/Keep"] },
  ])(
    "puts a room back without taking existing rows $destination and allows retry",
    async ({ destination }) => {
      const original = [...destination, "Deals", "Deals/Acme", "Deals/Only"];
      await seed(original);
      const targetRows = () =>
        prisma.driveFolder.findMany({
          where: { workspaceId, path: { in: destination } },
          orderBy: { path: "asc" },
        });
      const before = await targetRows();
      await room("Deals");
      const file = `drive/users/${userId}/Deals/Acme/deck.pdf`;
      const blob = vi.mocked(driveBlob);
      blob.driveHasAny.mockImplementation(async (prefix) =>
        prefix.endsWith("/Deals/"),
      );
      // Blob holds the file at the old path until a rename succeeds.
      let renamed = false;
      blob.driveList.mockImplementation(
        async ({ prefix }) =>
          ({
            blobs:
              !renamed && file.startsWith(prefix) ? [{ pathname: file }] : [],
            folders: [],
            hasMore: false,
          }) as never,
      );
      blob.driveHead.mockImplementation(async (pathname) =>
        pathname === file
          ? ({ contentType: "application/pdf", cacheControl: "" } as never)
          : null,
      );
      blob.driveRename.mockRejectedValueOnce(new Error("Blob unavailable"));
      const rename = () =>
        send(mountFolderRename, "/rename", "PATCH", {
          scope: "me",
          oldFolderPath: "Deals",
          newFolderPath: "Closed",
        });

      expect((await rename()).status).toBe(500);
      expect(await roomPath()).toBe("Deals");
      expect(await folders()).toEqual(original);
      expect(await targetRows()).toEqual(before);

      blob.driveRename.mockImplementationOnce(async () => {
        renamed = true;
        return {} as never;
      });
      expect((await rename()).status).toBe(200);
      expect(await roomPath()).toBe("Closed");
      expect(await folders()).toEqual(
        [
          ...new Set([...destination, "Closed", "Closed/Acme", "Closed/Only"]),
        ].sort(),
      );
    },
  );

  it("keeps a room private when PostgreSQL rejects its folder deletion", async () => {
    await seed(["Reports", "Reports/Private"]);
    await room("Reports");
    await prisma.$executeRaw`
      CREATE FUNCTION public.test_refuse_drive_delete() RETURNS trigger
      LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture folder delete refused'; END $$`;
    try {
      await prisma.$executeRaw`
        CREATE TRIGGER test_refuse_drive_delete BEFORE DELETE ON ${sharedTable("drive_folder")}
        FOR EACH ROW WHEN (OLD.path = 'Reports/Private')
        EXECUTE FUNCTION public.test_refuse_drive_delete()`;
      const deleted = await send(mountFolderDelete, "/delete", "DELETE", {
        scope: "me",
        folderPath: "Reports",
      });
      expect(deleted.status).toBe(500);
      expect(await folders()).toEqual(["Reports", "Reports/Private"]);
      expect(await roomPath()).toBe("Reports");
    } finally {
      await prisma.$executeRaw`DROP TRIGGER IF EXISTS test_refuse_drive_delete ON ${sharedTable("drive_folder")}`;
      await prisma.$executeRaw`DROP FUNCTION public.test_refuse_drive_delete()`;
    }
  });

  it("reports a failed row write on a folder only its rows show", async () => {
    await seed(["Reports", "Other"]);

    vi.mocked(moveDriveFolderRows).mockRejectedValueOnce(new Error("db down"));
    const renamed = await send(mountFolderRename, "/rename", "PATCH", {
      scope: "me",
      oldFolderPath: "Other",
      newFolderPath: "Renamed",
    });
    expect(renamed.status).toBe(500);

    vi.mocked(moveDriveFolderRows).mockRejectedValueOnce(new Error("db down"));
    const moved = await send(mountMove, "/move", "PATCH", {
      itemType: "folder",
      sourcePathname: "Other",
      targetFolderPath: "Reports",
      scope: "me",
    });
    expect(moved.status).toBe(500);
    expect(await folders()).toEqual(["Other", "Reports"]);
  });
});
