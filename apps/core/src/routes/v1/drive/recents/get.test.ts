import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";
import mountGet from "./get.js";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const {
  workspaceRepositoryMock,
  prismaTaskFileFindManyMock,
  prismaTaskFileFindFirstMock,
  prismaMemberFindUniqueMock,
  prismaFileResourceFindManyMock,
  listMock,
  listDataTablesMock,
} = vi.hoisted(() => ({
  workspaceRepositoryMock: {
    resolveWorkspaceForContext: vi.fn(),
  },
  prismaTaskFileFindManyMock: vi.fn(),
  prismaTaskFileFindFirstMock: vi.fn(),
  prismaMemberFindUniqueMock: vi.fn(),
  prismaFileResourceFindManyMock: vi.fn(),
  listMock: vi.fn(),
  listDataTablesMock: vi.fn(),
}));

vi.mock("@/helpers/data-table", () => ({
  listDataTables: listDataTablesMock,
}));

vi.mock("@sokosumi/database/repositories", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@sokosumi/database/repositories")>();
  return {
    ...actual,
    workspaceRepository: workspaceRepositoryMock,
  };
});

vi.mock("@/lib/db/prisma", () => ({
  default: {
    // No Task in scope holds the hidden `seo_audit` line.
    task: { findMany: () => Promise.resolve([]) },
    taskFile: {
      findMany: prismaTaskFileFindManyMock,
      findFirst: prismaTaskFileFindFirstMock,
    },
    member: {
      findUnique: prismaMemberFindUniqueMock,
    },
    fileResource: {
      findMany: prismaFileResourceFindManyMock,
    },
    // No data room hides a folder of the org Drive.
    dataRoom: { findMany: () => Promise.resolve([]) },
  },
}));

// The Coworker grant check reads the database; a bound context passes here.
vi.mock("@/helpers/coworker-user-context-binding", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/helpers/coworker-user-context-binding")
    >();
  const { requireUserContext } = await import("@/middleware/auth");
  return {
    ...actual,
    requireAuthorizedUserContext: async (authContext: AuthenticationContext) =>
      requireUserContext(authContext),
  };
});

vi.mock("@/helpers/access-control", () => ({
  requireCoworkerCapability: vi.fn(),
}));

vi.mock("@/helpers/vendor-grants", () => ({
  hasGrantedWorkspaceAccess: vi.fn().mockResolvedValue(false),
  buildCoworkerTaskListAccessFilter: vi.fn().mockReturnValue({}),
}));

// A store not yet verified: Recents walks Blob, which most cases cover.
// `drive-upload-recents.postgres.test.ts` covers the catalog rows.
const { catalogStatusMock, uploadRecentsMock, runCheckMock, waitUntilMock } =
  vi.hoisted(() => ({
    catalogStatusMock: vi.fn(),
    uploadRecentsMock: vi.fn(),
    runCheckMock: vi.fn(),
    waitUntilMock: vi.fn(),
  }));
vi.mock("@/services/drive-catalog-check.service", () => ({
  driveStoreCatalogStatus: catalogStatusMock,
  runDriveCatalogCheck: runCheckMock,
}));
vi.mock("@vercel/functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/functions")>()),
  waitUntil: waitUntilMock,
}));
vi.mock("@/helpers/drive-upload-recents", () => ({
  fetchDriveUploadRecentsBatch: uploadRecentsMock,
}));

vi.mock("@vercel/blob", () => ({
  list: listMock,
  head: vi.fn(async (pathname: string) => {
    const uploadedAtByPath: Record<string, string> = {
      "drive/users/user_123/file-0.pdf": "2026-08-20T12:00:00.000Z",
      "drive/users/user_123/file-1.pdf": "2026-08-19T12:00:00.000Z",
      "drive/users/user_123/file-2.pdf": "2026-08-18T12:00:00.000Z",
      "drive/users/user_123/report.pdf": "2026-08-21T12:00:00.000Z",
      "drive/users/user_123/report-copy.pdf": "2026-08-20T12:00:00.000Z",
      "drive/users/user_123/older-report.pdf": "2026-08-18T12:00:00.000Z",
      "drive/users/user_123/newer-report.pdf": "2026-08-21T12:00:00.000Z",
    };
    return {
      url: `https://blob.example/${pathname}`,
      pathname,
      size: 100,
      uploadedAt: new Date(
        uploadedAtByPath[pathname] ?? "2026-08-19T10:00:00.000Z",
      ),
    };
  }),
}));

vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      BLOB_READ_WRITE_TOKEN: "test-token",
      STRIPE_SECRET_KEY: "sk_test_123",
      BETTER_AUTH_SECRET: "test-better-auth-secret",
    }),
  };
});

const USER_AUTH_CONTEXT: AuthenticationContext = {
  actor: "user",
  userId: "user_123",
  organizationId: null,
  role: "user",
  authenticationMethod: "session",
};

function createRecentsApp(
  authContext: AuthenticationContext = USER_AUTH_CONTEXT,
) {
  const app = new OpenAPIHonoWithAuth();

  app.onError(errorHandler);

  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", authContext);
    c.set("requestId", "req_123");
    await next();
  });

  mountGet(app);
  return app;
}

describe("GET /v1/drive/recents", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    catalogStatusMock.mockResolvedValue({ readable: false, due: true });
    runCheckMock.mockResolvedValue(null);
    workspaceRepositoryMock.resolveWorkspaceForContext.mockResolvedValue({
      id: "ws_personal",
      userId: "user_123",
      organizationId: null,
    });
    prismaTaskFileFindFirstMock.mockResolvedValue(null);
    prismaTaskFileFindManyMock.mockResolvedValue([]);
    prismaFileResourceFindManyMock.mockResolvedValue([]);
    listDataTablesMock.mockResolvedValue({
      total: 0,
      items: [],
      nextCursor: null,
    });
    listMock.mockResolvedValue({
      blobs: [
        {
          url: "https://blob.example/report.pdf",
          pathname: "drive/users/user_123/report.pdf",
          size: 1000,
          uploadedAt: new Date("2026-08-20T12:00:00.000Z"),
        },
      ],
      hasMore: false,
      cursor: undefined,
    });
  });

  it("returns Blob results while the visited store's check is still pending", async () => {
    const { promise, resolve } = Promise.withResolvers();
    runCheckMock.mockReturnValueOnce(promise);
    try {
      const response = await createRecentsApp().request("/?scope=me");
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        data: [{ pathname: "drive/users/user_123/report.pdf" }],
      });
      expect(runCheckMock).toHaveBeenCalledExactlyOnceWith(
        { workspaceId: "ws_personal", scope: "user", ownerId: "user_123" },
        expect.any(Function),
        expect.any(AbortSignal),
      );
      expect(waitUntilMock).toHaveBeenCalledOnce();
    } finally {
      resolve(null);
    }
  });

  it("aborts the check's Blob calls with an AbortError 30 s before the deadline", async () => {
    // @vercel/blob stops retrying only on an AbortError, not a TimeoutError.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { promise, resolve } = Promise.withResolvers();
      runCheckMock.mockReturnValueOnce(promise);
      expect((await createRecentsApp().request("/?scope=me")).status).toBe(200);
      const signal = runCheckMock.mock.calls[0]![2] as AbortSignal;
      vi.advanceTimersByTime(269_000);
      expect(signal.aborted).toBe(false);
      vi.advanceTimersByTime(1_000);
      expect(signal.aborted).toBe(true);
      expect(signal.reason).toMatchObject({ name: "AbortError" });
      resolve(null);

      // A run that ended leaves no timer behind.
      runCheckMock.mockResolvedValueOnce(null);
      await createRecentsApp().request("/?scope=me");
      await vi.waitFor(() => expect(vi.getTimerCount()).toBe(0));
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([false, true])("reads catalog rows (due: %s)", async (due) => {
    catalogStatusMock.mockResolvedValue({ readable: true, due });
    uploadRecentsMock.mockResolvedValue({
      items: [
        {
          kind: "drive-file",
          name: "row.pdf",
          fileUrl: "https://blob.example/row.pdf",
          pathname: "drive/users/user_123/row.pdf",
          size: 1,
          activityAt: "2026-08-20T12:00:00.000Z",
          resourceId: "0199f1c2-7a3b-7c1d-9e2f-3a4b5c6d7e8f",
          category: null,
          tags: [],
          dataRoom: false,
        },
      ],
      hasMore: false,
      nextCursor: null,
    });

    const response = await createRecentsApp().request(
      "/?scope=me&limit=20&q=row",
    );
    expect(response.status).toBe(200);
    expect(
      (await response.json()).data.map((item: { name: string }) => item.name),
    ).toEqual(["row.pdf"]);
    expect(listMock).not.toHaveBeenCalled();
    expect(waitUntilMock).toHaveBeenCalledTimes(due ? 1 : 0);
    expect(uploadRecentsMock).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws_personal",
        scope: "user",
        prefix: "drive/users/user_123/",
        searchQuery: "row",
        hiddenRoomFolders: [],
      }),
    );
  });

  it("finishes a scroll on the source that started it", async () => {
    listMock.mockResolvedValue({
      blobs: [0, 1].map((index) => ({
        url: `https://blob.example/file-${index}.pdf`,
        pathname: `drive/users/user_123/file-${index}.pdf`,
        size: 100,
        uploadedAt: new Date(`2026-08-2${index}T12:00:00.000Z`),
      })),
      hasMore: false,
    });
    const app = createRecentsApp();
    const first = await (await app.request("/?scope=me&limit=1")).json();
    const blobCursor = first.meta.pagination.nextCursor;
    expect(blobCursor).toBeTruthy();

    // The store is verified between the two pages: the Blob scroll goes on.
    catalogStatusMock.mockResolvedValue({ readable: true, due: false });
    listMock.mockClear();
    const second = await app.request(
      `/?scope=me&limit=1&cursor=${encodeURIComponent(blobCursor)}`,
    );
    expect(second.status).toBe(200);
    expect(
      (await second.json()).data.map((item: { name: string }) => item.name),
    ).toEqual(["file-0.pdf"]);
    expect(listMock).toHaveBeenCalled();
    expect(uploadRecentsMock).not.toHaveBeenCalled();
    expect(catalogStatusMock).toHaveBeenCalledTimes(1);
  });

  it("ends a catalog scroll once the store is no longer readable", async () => {
    catalogStatusMock.mockResolvedValue({ readable: true, due: false });
    uploadRecentsMock.mockImplementation(async () => ({
      items: ["new.pdf", "old.pdf"].map((name, index) => ({
        kind: "drive-file",
        name,
        fileUrl: `https://blob.example/${name}`,
        pathname: `drive/users/user_123/${name}`,
        size: 1,
        activityAt: `2026-08-2${1 - index}T12:00:00.000Z`,
        resourceId: null,
        category: null,
        tags: [],
        dataRoom: false,
      })),
      hasMore: false,
      nextCursor: null,
    }));
    const app = createRecentsApp();
    const first = await (await app.request("/?scope=me&limit=1")).json();
    const catalogCursor = first.meta.pagination.nextCursor;
    expect(catalogCursor).toBeTruthy();

    // A check failed, a reservation is unsettled or a room started moving.
    catalogStatusMock.mockResolvedValue({ readable: false, due: true });
    uploadRecentsMock.mockClear();
    const second = await app.request(
      `/?scope=me&limit=1&cursor=${encodeURIComponent(catalogCursor)}`,
    );
    expect(second.status).toBe(400);
    expect(uploadRecentsMock).not.toHaveBeenCalled();
    expect(listMock).not.toHaveBeenCalled();
  });

  it("rejects a bad cursor before reading the store", async () => {
    const response = await createRecentsApp().request(
      "/?scope=me&limit=1&cursor=not-a-cursor",
    );
    expect(response.status).toBe(400);
    expect(catalogStatusMock).not.toHaveBeenCalled();
    expect(listMock).not.toHaveBeenCalled();
    expect(uploadRecentsMock).not.toHaveBeenCalled();
  });

  it("returns merged recents sorted by activityAt descending", async () => {
    prismaTaskFileFindManyMock.mockResolvedValue([
      {
        id: "tf_newer",
        name: "output.pdf",
        fileUrl: "https://blob.example/output.pdf",
        size: BigInt(500),
        updatedAt: new Date("2026-08-21T12:00:00.000Z"),
        task: {
          id: "task_1",
          name: "Design",
          projectId: null,
          project: null,
        },
      },
    ]);

    const app = createRecentsApp();
    const response = await app.request("/?scope=me&limit=20");
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(body.data).toHaveLength(2);
    expect(body.data[0].kind).toBe("task-output");
    expect(body.data[1].kind).toBe("drive-file");
    expect(body.meta.pagination.nextCursor).toBeNull();
  });

  it("includes recently changed tables, filtered by the search", async () => {
    listDataTablesMock.mockResolvedValue({
      total: 1,
      items: [
        {
          id: "0199f1c2-7a3b-7c1d-9e2f-3a4b5c6d7e8f",
          title: "Report leads",
          projectId: null,
          updatedAt: "2026-08-22T12:00:00.000Z",
        },
      ],
      nextCursor: null,
    });

    const app = createRecentsApp();
    const response = await app.request("/?scope=me&limit=20&q=report");
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(body.data[0]).toEqual({
      kind: "table",
      tableId: "0199f1c2-7a3b-7c1d-9e2f-3a4b5c6d7e8f",
      name: "Report leads",
      activityAt: "2026-08-22T12:00:00.000Z",
      projectId: null,
    });
    expect(body.data[1].kind).toBe("drive-file");
    expect(listDataTablesMock).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "ws_personal" }),
      expect.objectContaining({ search: "report" }),
    );
  });

  it("returns nextCursor when more items remain", async () => {
    listMock.mockImplementation(async (options?: { cursor?: string }) => {
      if (options?.cursor === "blob-page-2") {
        return {
          blobs: [],
          hasMore: false,
        };
      }

      return {
        blobs: Array.from({ length: 3 }, (_, index) => ({
          url: `https://blob.example/file-${index}.pdf`,
          pathname: `drive/users/user_123/file-${index}.pdf`,
          size: 100,
          uploadedAt: new Date(`2026-08-${20 - index}T12:00:00.000Z`),
        })),
        hasMore: true,
        cursor: "blob-page-2",
      };
    });

    const app = createRecentsApp();
    const response = await app.request("/?scope=me&limit=2");
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(body.data).toHaveLength(2);
    expect(body.meta.pagination.nextCursor).toBeTruthy();
  });

  it("paginates without search when more items remain", async () => {
    listMock.mockImplementation(async (options?: { cursor?: string }) => {
      if (options?.cursor === "blob-page-2") {
        return {
          blobs: [
            {
              url: "https://blob.example/file-2.pdf",
              pathname: "drive/users/user_123/file-2.pdf",
              size: 100,
              uploadedAt: new Date("2026-08-18T12:00:00.000Z"),
            },
          ],
          hasMore: false,
        };
      }

      return {
        blobs: [
          {
            url: "https://blob.example/file-0.pdf",
            pathname: "drive/users/user_123/file-0.pdf",
            size: 100,
            uploadedAt: new Date("2026-08-20T12:00:00.000Z"),
          },
          {
            url: "https://blob.example/file-1.pdf",
            pathname: "drive/users/user_123/file-1.pdf",
            size: 100,
            uploadedAt: new Date("2026-08-19T12:00:00.000Z"),
          },
        ],
        hasMore: true,
        cursor: "blob-page-2",
      };
    });

    const app = createRecentsApp();
    const firstResponse = await app.request("/?scope=me&limit=1");
    expect(firstResponse.status).toBe(200);

    const firstBody = await firstResponse.json();
    expect(firstBody.data).toHaveLength(1);
    expect(firstBody.data[0].name).toBe("file-0.pdf");
    expect(firstBody.meta.pagination.nextCursor).toBeTruthy();

    const secondResponse = await app.request(
      `/?scope=me&limit=1&cursor=${encodeURIComponent(firstBody.meta.pagination.nextCursor)}`,
    );
    expect(secondResponse.status).toBe(200);

    const secondBody = await secondResponse.json();
    expect(secondBody.data).toHaveLength(1);
    expect(secondBody.data[0].name).toBe("file-1.pdf");
  });

  it("requires organizationId for org scope", async () => {
    const app = createRecentsApp();
    const response = await app.request("/?scope=org&limit=20");
    expect(response.status).toBe(422);
  });

  it("lets the authenticated Coworker find its own Tasks by their raw description", async () => {
    const app = createRecentsApp({
      actor: "coworker",
      coworkerId: "cow_123",
      vendorId: "ven_123",
      context: { userId: "user_123", organizationId: null },
    });
    const response = await app.request("/?scope=me&limit=20&q=markup");
    expect(response.status).toBe(200);

    const [{ where }] = prismaTaskFileFindManyMock.mock.calls[0];
    expect(JSON.stringify(where)).toContain(
      '"assigneeId":{"equals":"cow_123","not":null}',
    );
  });

  it("filters drive files and task outputs when q is set", async () => {
    listMock.mockResolvedValue({
      blobs: [
        {
          url: "https://blob.example/report.pdf",
          pathname: "drive/users/user_123/report.pdf",
          size: 1000,
          uploadedAt: new Date("2026-08-21T12:00:00.000Z"),
        },
        {
          url: "https://blob.example/notes.pdf",
          pathname: "drive/users/user_123/notes.pdf",
          size: 500,
          uploadedAt: new Date("2026-08-20T12:00:00.000Z"),
        },
      ],
      hasMore: false,
      cursor: undefined,
    });
    prismaTaskFileFindManyMock.mockResolvedValue([
      {
        id: "tf_mockup",
        name: "output.pdf",
        fileUrl: "https://blob.example/output.pdf",
        size: BigInt(500),
        updatedAt: new Date("2026-08-22T12:00:00.000Z"),
        task: {
          id: "task_1",
          name: "Design mockup",
          projectId: null,
          project: null,
        },
      },
    ]);

    const app = createRecentsApp();
    const response = await app.request("/?scope=me&limit=20&q=mockup");
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].kind).toBe("task-output");
    expect(body.data[0].taskName).toBe("Design mockup");
    expect(prismaTaskFileFindManyMock).toHaveBeenCalled();
  });

  it("filters drive files by filename when q is set", async () => {
    listMock.mockResolvedValue({
      blobs: [
        {
          url: "https://blob.example/report.pdf",
          pathname: "drive/users/user_123/report.pdf",
          size: 1000,
          uploadedAt: new Date("2026-08-21T12:00:00.000Z"),
        },
        {
          url: "https://blob.example/notes.pdf",
          pathname: "drive/users/user_123/notes.pdf",
          size: 500,
          uploadedAt: new Date("2026-08-20T12:00:00.000Z"),
        },
      ],
      hasMore: false,
      cursor: undefined,
    });
    prismaTaskFileFindManyMock.mockResolvedValue([]);

    const app = createRecentsApp();
    const response = await app.request("/?scope=me&limit=20&q=report");
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].kind).toBe("drive-file");
    expect(body.data[0].name).toBe("report.pdf");
  });

  it("paginates search results with cursor while keeping q applied", async () => {
    listMock.mockResolvedValue({
      blobs: [
        {
          url: "https://blob.example/report.pdf",
          pathname: "drive/users/user_123/report.pdf",
          size: 1000,
          uploadedAt: new Date("2026-08-21T12:00:00.000Z"),
        },
        {
          url: "https://blob.example/report-copy.pdf",
          pathname: "drive/users/user_123/report-copy.pdf",
          size: 500,
          uploadedAt: new Date("2026-08-20T12:00:00.000Z"),
        },
      ],
      hasMore: false,
      cursor: undefined,
    });
    prismaTaskFileFindManyMock.mockResolvedValue([]);

    const app = createRecentsApp();
    const firstResponse = await app.request("/?scope=me&limit=1&q=report");
    expect(firstResponse.status).toBe(200);

    const firstBody = await firstResponse.json();
    expect(firstBody.data).toHaveLength(1);
    expect(firstBody.data[0].name).toBe("report.pdf");
    expect(firstBody.meta.pagination.nextCursor).toBeTruthy();

    const secondResponse = await app.request(
      `/?scope=me&limit=1&q=report&cursor=${encodeURIComponent(firstBody.meta.pagination.nextCursor)}`,
    );
    expect(secondResponse.status).toBe(200);

    const secondBody = await secondResponse.json();
    expect(secondBody.data).toHaveLength(1);
    expect(secondBody.data[0].name).toBe("report-copy.pdf");
    expect(secondBody.meta.pagination.nextCursor).toBeNull();
  });

  it("keeps global recency order when blob listing spans multiple pages", async () => {
    listMock.mockImplementation(async (options?: { cursor?: string }) => {
      if (options?.cursor === "blob-page-2") {
        return {
          blobs: [
            {
              url: "https://blob.example/newer-report.pdf",
              pathname: "drive/users/user_123/newer-report.pdf",
              size: 500,
              uploadedAt: new Date("2026-08-21T12:00:00.000Z"),
            },
          ],
          hasMore: false,
        };
      }

      return {
        blobs: [
          {
            url: "https://blob.example/older-report.pdf",
            pathname: "drive/users/user_123/older-report.pdf",
            size: 1000,
            uploadedAt: new Date("2026-08-18T12:00:00.000Z"),
          },
        ],
        hasMore: true,
        cursor: "blob-page-2",
      };
    });
    prismaTaskFileFindManyMock.mockResolvedValue([
      {
        id: "tf_mid",
        name: "mid-report.pdf",
        fileUrl: "https://blob.example/mid-report.pdf",
        size: BigInt(500),
        updatedAt: new Date("2026-08-20T12:00:00.000Z"),
        task: {
          id: "task_1",
          name: "Report task",
          projectId: null,
          project: null,
        },
      },
    ]);

    const app = createRecentsApp();
    const response = await app.request("/?scope=me&limit=3&q=report");
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(
      body.data.map((item: { kind: string; name: string }) => item.name),
    ).toEqual(["newer-report.pdf", "mid-report.pdf", "older-report.pdf"]);
  });

  it("attaches the catalog id, category and tags to drive files", async () => {
    prismaFileResourceFindManyMock.mockResolvedValue([
      {
        id: "res_1",
        sourceId: "drive/users/user_123/report.pdf",
        labels: [
          {
            state: "SUGGESTED",
            label: { id: "tag_b", kind: "TAG", displayName: "Marketing" },
          },
          {
            state: "CONFIRMED",
            label: { id: "cat_1", kind: "CATEGORY", displayName: "Report" },
          },
          {
            state: "CONFIRMED",
            label: { id: "tag_a", kind: "TAG", displayName: "Finance" },
          },
        ],
      },
    ]);

    const app = createRecentsApp();
    const response = await app.request("/?scope=me&limit=20");
    expect(response.status).toBe(200);

    const body = await response.json();
    const file = body.data.find(
      (item: { kind: string }) => item.kind === "drive-file",
    );
    expect(file).toMatchObject({
      resourceId: "res_1",
      category: { labelId: "cat_1", displayName: "Report" },
      tags: [
        { labelId: "tag_a", displayName: "Finance" },
        { labelId: "tag_b", displayName: "Marketing" },
      ],
    });
    expect(prismaFileResourceFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          workspaceId: "ws_personal",
          sourceId: { in: ["drive/users/user_123/report.pdf"] },
        }),
      }),
    );
  });

  it("lists a file the catalog has not adopted with no id and no labels", async () => {
    const app = createRecentsApp();
    const body = await (await app.request("/?scope=me&limit=20")).json();
    const file = body.data.find(
      (item: { kind: string }) => item.kind === "drive-file",
    );
    expect(file).toMatchObject({ resourceId: null, category: null, tags: [] });
  });

  it("narrows to tagged drive files and drops the other sources", async () => {
    const tagId = "0199f1c2-7a3b-7c1d-9e2f-3a4b5c6d7e8f";
    prismaFileResourceFindManyMock.mockImplementation(
      async (args: { where: { labels?: unknown } }) =>
        args.where.labels
          ? [{ sourceId: "drive/users/user_123/report.pdf" }]
          : [],
    );
    prismaTaskFileFindManyMock.mockResolvedValue([
      {
        id: "tf_1",
        name: "output.pdf",
        fileUrl: "https://blob.example/output.pdf",
        size: BigInt(500),
        updatedAt: new Date("2026-08-21T12:00:00.000Z"),
        task: { id: "task_1", name: "Design", projectId: null, project: null },
      },
    ]);

    const app = createRecentsApp();
    const response = await app.request(`/?scope=me&limit=20&tags=${tagId}`);
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(
      body.data.map((item: { kind: string; name: string }) => [
        item.kind,
        item.name,
      ]),
    ).toEqual([["drive-file", "report.pdf"]]);
    expect(prismaFileResourceFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          labels: {
            some: {
              labelId: { in: [tagId] },
              state: { in: ["CONFIRMED", "SUGGESTED"] },
            },
          },
        }),
      }),
    );
  });

  it("refuses a tag filter that is not label ids", async () => {
    const app = createRecentsApp();
    const response = await app.request("/?scope=me&tags=not-an-id");
    expect(response.status).toBe(422);
  });

  // SOKD-484: the table lookup asked for the X-Organization-Slug header too.
  it("lists an org's recents and tables for a member without the workspace header", async () => {
    workspaceRepositoryMock.resolveWorkspaceForContext.mockResolvedValue({
      id: "ws_org",
      userId: null,
      organizationId: "org_123",
    });
    prismaMemberFindUniqueMock.mockResolvedValue({ id: "member_1" });
    listMock.mockResolvedValue({ blobs: [], hasMore: false });

    const app = createRecentsApp({
      ...USER_AUTH_CONTEXT,
      authenticationMethod: "api_key",
    });
    const response = await app.request(
      "/?scope=org&organizationId=org_123&limit=20",
    );

    expect(response.status).toBe(200);
    expect(listDataTablesMock).toHaveBeenCalledWith(
      {
        workspaceId: "ws_org",
        userId: "user_123",
        actorId: "user_123",
        actorKind: "user",
      },
      expect.anything(),
    );
  });
});
