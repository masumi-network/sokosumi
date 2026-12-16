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

const { listMock, resolveFileRequestContextMock } = vi.hoisted(() => ({
  listMock: vi.fn(),
  resolveFileRequestContextMock: vi.fn(),
}));
vi.mock("@vercel/blob", () => ({ list: listMock }));
vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});
vi.mock("@/helpers/file-workspace", () => ({
  resolveFileRequestContext: resolveFileRequestContextMock,
}));
vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({ ...actual.getEnv(), BLOB_READ_WRITE_TOKEN: "t" }),
  };
});

import prisma from "@/lib/db/prisma";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import mountGet from "./get.js";

/**
 * The folder facet reads the store's `drive_folder` rows, so it answers
 * without walking Blob and keeps a folder whose files were deleted.
 */

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const suffix = randomUUID().slice(0, 8);
const otherOwnerId = `org-${suffix}`;
let userId = "";
let workspaceId = "";

function app() {
  const instance = new OpenAPIHonoWithAuth();
  instance.use("*", async (c, next) => {
    c.set("authContext", {
      actor: "user",
      userId,
      role: "user",
      authenticationMethod: "session",
    } as never);
    await next();
  });
  mountGet(instance);
  return instance;
}

async function seed(paths: string[], ownerId = userId) {
  await prisma.driveFolder.createMany({
    data: paths.map((path) => ({
      workspaceId,
      sourceScope:
        ownerId === userId
          ? FileSourceScope.USER
          : FileSourceScope.ORGANIZATION,
      ownerId,
      path,
    })),
  });
}

async function listFolders(): Promise<string[]> {
  const response = await app().request("/?scope=me");
  expect(response.status).toBe(200);
  return ((await response.json()) as { data: string[] }).data;
}

describe.skipIf(!enabled)("GET /v1/drive/folders on PostgreSQL", () => {
  beforeAll(async () => {
    const user = await prisma.user.create({
      data: {
        name: "Folder reader",
        email: `drive-folders-get-${suffix}@example.test`,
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
    await prisma.driveFolder.deleteMany({ where: { workspaceId } });
    listMock.mockReset();
    listMock.mockResolvedValue({ blobs: [], hasMore: false });
    resolveFileRequestContextMock.mockResolvedValue({
      workspaceId,
      scope: "user",
      ownerId: userId,
      actor: { userId, organizationId: null, kind: "interactive" },
    });
  });

  afterAll(async () => {
    if (!enabled) return;
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  it("lists the store's rows, an emptied folder included, without Blob", async () => {
    // `Emptied` has no file and no marker left: only its row.
    await seed(["Media", "Media/Shorts", "Emptied"]);
    await seed(["Elsewhere"], otherOwnerId);

    expect(await listFolders()).toEqual(["Emptied", "Media", "Media/Shorts"]);
    expect(listMock).not.toHaveBeenCalled();
  });

  it("lists nothing for a store without rows, without Blob", async () => {
    await seed(["Elsewhere"], otherOwnerId);

    expect(await listFolders()).toEqual([]);
    expect(listMock).not.toHaveBeenCalled();
  });

  it("lists a store past the old 500 cap whole", async () => {
    // Rows count empty folders and ancestors, so 500 could drop a folder
    // that holds files and was listed before the switch.
    const paths = Array.from(
      { length: 600 },
      (_, i) => `F${String(i).padStart(3, "0")}`,
    );
    await seed(paths);

    expect(await listFolders()).toHaveLength(600);
  });

  it("leaves out a room the reader may not see, in the same statement", async () => {
    await seed(["Deals", "Deals/Acme", "Dealsheet"], otherOwnerId);
    await prisma.dataRoom.create({
      data: {
        workspaceId,
        sourceScope: FileSourceScope.ORGANIZATION,
        ownerId: otherOwnerId,
        folderPath: "Deals",
        createdByUserId: userId,
        token: `t-${suffix}`,
      },
    });
    const asViewer = async (viewerId: string, kind: string) => {
      resolveFileRequestContextMock.mockResolvedValueOnce({
        workspaceId,
        scope: "organization",
        ownerId: otherOwnerId,
        actor: { userId: viewerId, organizationId: otherOwnerId, kind },
      });
      const response = await app().request(
        `/?scope=org&organizationId=${otherOwnerId}`,
      );
      return ((await response.json()) as { data: string[] }).data;
    };

    try {
      expect(await asViewer(userId, "interactive")).toEqual([
        "Deals",
        "Deals/Acme",
        "Dealsheet",
      ]);
      expect(await asViewer("someone-else", "interactive")).toEqual([
        "Dealsheet",
      ]);
      expect(await asViewer(userId, "coworker")).toEqual(["Dealsheet"]);
    } finally {
      await prisma.dataRoom.deleteMany({ where: { workspaceId } });
    }
  });
});
