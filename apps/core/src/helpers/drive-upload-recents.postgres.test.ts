import { randomUUID } from "node:crypto";

import {
  DataRoomStorage,
  FileResourceLifecycle,
  FileSourceKind,
  FileSourceScope,
} from "@sokosumi/database";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const { BlobNotFoundError, headMock } = vi.hoisted(() => ({
  BlobNotFoundError: class BlobNotFoundError extends Error {},
  headMock: vi.fn(),
}));
vi.mock("@vercel/blob", () => ({ head: headMock, BlobNotFoundError }));

vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_pubstore_secret",
      DATA_ROOM_BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_privstore_secret",
    }),
  };
});

import { fetchDriveRecentsPage } from "@/helpers/drive-recents";
import { fetchDriveUploadRecentsBatch } from "@/helpers/drive-upload-recents";
import prisma from "@/lib/db/prisma";
import { forgetDriveRooms } from "@/lib/drive-blob";

/**
 * Recents reads Drive files newest first from their catalog rows, so a page
 * no longer walks the whole Blob store.
 */

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const suffix = randomUUID().slice(0, 8);
let userId = "";
let workspaceId = "";
let prefix = "";

async function file(
  path: string,
  at: string,
  options: {
    lifecycle?: FileResourceLifecycle;
    tombstoned?: boolean;
    /** When the bytes were last replaced: a second version. */
    replacedAt?: string;
    ownerPrefix?: string;
  } = {},
) {
  const sourceId = `${options.ownerPrefix ?? prefix}${path}`;
  const resource = await prisma.fileResource.create({
    data: {
      workspaceId,
      sourceKind: FileSourceKind.DRIVE_UPLOAD,
      sourceScope: FileSourceScope.USER,
      sourceId,
      ownerUserId: userId,
      displayName: path,
      normalizedName: path.toLowerCase(),
      sizeBytes: 10,
      lifecycle: options.lifecycle ?? FileResourceLifecycle.ACTIVE,
      tombstonedAt: options.tombstoned ? new Date(at) : null,
      createdAt: new Date(at),
      contentRevision: options.replacedAt ? 2 : 1,
      versions: {
        create: [
          { revision: 1, objectKey: sourceId, createdAt: new Date() },
          ...(options.replacedAt
            ? [
                {
                  revision: 2,
                  objectKey: sourceId,
                  createdAt: new Date(options.replacedAt),
                },
              ]
            : []),
        ],
      },
    },
    select: { id: true },
  });
  return resource.id;
}

function batch(
  input: Partial<Parameters<typeof fetchDriveUploadRecentsBatch>[0]> = {},
) {
  return fetchDriveUploadRecentsBatch({
    workspaceId,
    scope: "user",
    prefix,
    take: 50,
    ...input,
  });
}

describe.skipIf(!enabled)("Drive Recents from catalog rows", () => {
  beforeAll(async () => {
    const user = await prisma.user.create({
      data: {
        name: "Recents owner",
        email: `drive-recents-${suffix}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    userId = user.id;
    prefix = `drive/users/${userId}/`;
    workspaceId = (
      await prisma.workspace.create({ data: { userId }, select: { id: true } })
    ).id;
  });

  beforeEach(async () => {
    await prisma.dataRoom.deleteMany({ where: { workspaceId } });
    await prisma.fileResource.deleteMany({ where: { workspaceId } });
    forgetDriveRooms();
    // Blob holds the bytes of a pathname with "landed" in it.
    headMock.mockReset().mockImplementation(async (pathname: string) => {
      if (!pathname.includes("landed")) throw new BlobNotFoundError();
      return {
        url: `https://pubstore.public.blob.vercel-storage.com/${pathname}`,
        pathname,
        size: 77,
      };
    });
  });

  afterAll(async () => {
    if (!enabled) return;
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  it("lists live files newest first, by when their bytes last landed", async () => {
    await file("old.pdf", "2026-01-01T00:00:00.000Z");
    await file("Docs/new.pdf", "2026-03-01T00:00:00.000Z");
    // Uploaded first, replaced last: the replace is its activity.
    await file("edited.md", "2025-12-01T00:00:00.000Z", {
      replacedAt: "2026-04-01T00:00:00.000Z",
    });
    await file("pending.pdf", "2026-05-01T00:00:00.000Z", {
      lifecycle: FileResourceLifecycle.PENDING,
    });
    await file("deleted.pdf", "2026-05-01T00:00:00.000Z", {
      lifecycle: FileResourceLifecycle.TOMBSTONED,
      tombstoned: true,
    });
    await file("theirs.pdf", "2026-05-01T00:00:00.000Z", {
      ownerPrefix: "drive/users/someone-else/",
    });

    const { items, hasMore } = await batch();

    expect(hasMore).toBe(false);
    expect(items.map((item) => [item.name, item.activityAt])).toEqual([
      ["edited.md", "2026-04-01T00:00:00.000Z"],
      ["new.pdf", "2026-03-01T00:00:00.000Z"],
      ["old.pdf", "2026-01-01T00:00:00.000Z"],
    ]);
    expect(items[1]).toMatchObject({
      pathname: `${prefix}Docs/new.pdf`,
      fileUrl: `https://pubstore.public.blob.vercel-storage.com/${prefix}Docs/new.pdf`,
      size: 10,
      dataRoom: false,
    });
    expect(items[1]?.resourceId).toEqual(expect.any(String));
  });

  it("filters by name, pathnames and hidden rooms, and marks room files", async () => {
    await file("Board/minutes.pdf", "2026-01-03T00:00:00.000Z");
    await file("Secret/Minutes-2.pdf", "2026-01-02T00:00:00.000Z");
    await file("Secretary/minutes.txt", "2026-01-01T00:00:00.000Z");
    await file("Board/agenda.pdf", "2026-01-04T00:00:00.000Z");
    await prisma.dataRoom.create({
      data: {
        workspaceId,
        sourceScope: FileSourceScope.USER,
        ownerId: userId,
        folderPath: "Board",
        createdByUserId: userId,
        token: `t-${randomUUID()}`,
        storage: DataRoomStorage.PRIVATE,
      },
    });

    const names = async (input: Parameters<typeof batch>[0]) =>
      (await batch(input)).items.map((item) =>
        item.pathname.slice(prefix.length),
      );

    expect(await names({ searchQuery: "MINUTES" })).toEqual([
      "Board/minutes.pdf",
      "Secret/Minutes-2.pdf",
      "Secretary/minutes.txt",
    ]);
    // A folder name is not the file name.
    expect(await names({ searchQuery: "board" })).toEqual([]);
    // `Secret` hides its own files, not `Secretary`'s.
    expect(await names({ hiddenRoomFolders: ["Secret"] })).toEqual([
      "Board/agenda.pdf",
      "Board/minutes.pdf",
      "Secretary/minutes.txt",
    ]);
    expect(
      await names({ pathnames: new Set([`${prefix}Board/agenda.pdf`]) }),
    ).toEqual(["Board/agenda.pdf"]);

    const [agenda] = (await batch()).items;
    expect(agenda).toMatchObject({
      dataRoom: true,
      fileUrl: `https://privstore.private.blob.vercel-storage.com/${prefix}Board/agenda.pdf`,
    });
  });

  it("lists a young reservation once Blob has its bytes", async () => {
    const hoursAgo = (hours: number) =>
      new Date(Date.now() - hours * 3_600_000).toISOString();
    // Uploaded, finalize not arrived yet (or lost).
    await file("landed.pdf", hoursAgo(1), {
      lifecycle: FileResourceLifecycle.PENDING,
    });
    // Reserved, the upload never came.
    await file("abandoned.pdf", hoursAgo(2), {
      lifecycle: FileResourceLifecycle.PENDING,
    });
    // Older than the window: the background check activates it if it landed.
    await file("old-landed.pdf", hoursAgo(72), {
      lifecycle: FileResourceLifecycle.PENDING,
    });
    await file("live.pdf", hoursAgo(3));

    const { items } = await batch();

    expect(items.map((item) => [item.name, item.size])).toEqual([
      ["landed.pdf", 77],
      ["live.pdf", 10],
    ]);
    expect(items[0]?.fileUrl).toBe(
      `https://pubstore.public.blob.vercel-storage.com/${prefix}landed.pdf`,
    );
    expect(headMock).toHaveBeenCalledTimes(2);
  });

  it("finds a name as JavaScript folds it, final sigma included", async () => {
    // JavaScript lowercases the last Σ of a word to ς, PostgreSQL to σ.
    await file("ΟΔΟΣ 1.pdf", "2026-01-02T00:00:00.000Z");
    await file("Other.pdf", "2026-01-01T00:00:00.000Z");

    const names = async (searchQuery: string) =>
      (await batch({ searchQuery })).items.map((item) => item.name);

    expect(await names("οδος")).toEqual(["ΟΔΟΣ 1.pdf"]);
    expect(await names("ΟΔΟΣ")).toEqual(["ΟΔΟΣ 1.pdf"]);
  });

  it("reads a room's files through Core while they move in or out", async () => {
    for (const [folder, storage] of [
      ["In", DataRoomStorage.MOVING_IN],
      ["Private", DataRoomStorage.PRIVATE],
      ["Out", DataRoomStorage.MOVING_OUT],
    ] as const) {
      await file(`${folder}/doc.pdf`, "2026-01-01T00:00:00.000Z");
      await prisma.dataRoom.create({
        data: {
          workspaceId,
          sourceScope: FileSourceScope.USER,
          ownerId: userId,
          folderPath: folder,
          createdByUserId: userId,
          token: `t-${randomUUID()}`,
          storage,
        },
      });
    }
    await file("Public/doc.pdf", "2026-01-01T00:00:00.000Z");

    const byFolder = Object.fromEntries(
      (await batch()).items.map((item) => [
        item.pathname.slice(prefix.length).split("/")[0],
        [item.dataRoom, new URL(item.fileUrl).hostname],
      ]),
    );
    expect(byFolder).toEqual({
      In: [true, "privstore.private.blob.vercel-storage.com"],
      Private: [true, "privstore.private.blob.vercel-storage.com"],
      Out: [true, "pubstore.public.blob.vercel-storage.com"],
      Public: [false, "pubstore.public.blob.vercel-storage.com"],
    });
  });

  it("pages every file exactly once, ties included", async () => {
    const expected: string[] = [];
    for (let index = 0; index < 23; index += 1) {
      // Three files share each millisecond.
      const at = new Date(
        Date.UTC(2026, 0, 1) + Math.floor(index / 3) * 1000,
      ).toISOString();
      const name = `file-${String(index).padStart(2, "0")}.txt`;
      await file(name, at);
      expected.push(`${prefix}${name}`);
    }

    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await fetchDriveRecentsPage({
        prefix,
        limit: 5,
        cursor,
        cursorSecret: "secret",
        cursorBinding: { prefix, searchQuery: "" },
        fetchTaskOutputs: async () => ({
          rows: [],
          hasMore: false,
          nextCursor: null,
        }),
        fetchDriveFiles: (options) =>
          fetchDriveUploadRecentsBatch({
            workspaceId,
            scope: "user",
            prefix,
            ...options,
          }),
      });
      for (const item of page.items)
        if (item.kind === "drive-file") seen.push(item.pathname);
      cursor = page.nextCursor ?? undefined;
      pages += 1;
    } while (cursor && pages < 20);

    expect(pages).toBe(5);
    expect(new Set(seen).size).toBe(seen.length);
    expect([...seen].sort()).toEqual([...expected].sort());
  });
});
