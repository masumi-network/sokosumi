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

import { errorHandler } from "@/helpers/error-handler";
import prisma from "@/lib/db/prisma";
import { forgetDriveRooms } from "@/lib/drive-blob";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import { createDataRoom } from "@/services/data-room.service";
import { rebaseDataRooms } from "@/services/data-room-paths.service";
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
  });

  afterAll(async () => {
    if (!enabled) return;
    await prisma.dataRoom.deleteMany({ where: { workspaceId } });
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  it("deletes an emptied folder, and still 404s one with no row", async () => {
    await seed(["Reports", "Reports/Q4", "Keep"]);

    const deleted = await send(mountFolderDelete, "/delete", "DELETE", {
      scope: "me",
      folderPath: "Reports",
    });
    expect(deleted.status).toBe(204);
    expect(await folders()).toEqual(["Keep"]);

    const missing = await send(mountFolderDelete, "/delete", "DELETE", {
      scope: "me",
      folderPath: "Nowhere",
    });
    expect(missing.status).toBe(404);
  });

  it("renames an emptied folder, refuses an emptied target, 404s a missing one", async () => {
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
    expect(onto.status).toBe(409);

    const missing = await send(mountFolderRename, "/rename", "PATCH", {
      scope: "me",
      oldFolderPath: "Nowhere",
      newFolderPath: "Elsewhere",
    });
    expect(missing.status).toBe(404);
    expect(await folders()).toEqual(["Archive", "Archive/Q4", "Taken"]);
  });

  it("moves an emptied folder, and 404s a missing one", async () => {
    await seed(["Reports", "Reports/Q4", "Old"]);

    const moved = await send(mountMove, "/move", "PATCH", {
      itemType: "folder",
      sourcePathname: "Reports",
      targetFolderPath: "Old",
      scope: "me",
    });
    expect(moved.status).toBe(200);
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
      scope: "user",
      ownerId: userId,
      fromFolderPath: "Deals",
      toFolderPath: "Closed",
    });

    expect(await folders()).toEqual(["Closed", "Closed/Acme"]);
    const room = await prisma.dataRoom.findFirstOrThrow({
      where: { workspaceId },
    });
    expect(room.folderPath).toBe("Closed");
  });
});
