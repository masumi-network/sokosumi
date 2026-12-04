import { beforeEach, describe, expect, it, vi } from "vitest";
import { LIMITS } from "@/config/constants";
import { encodeProjectActivityCursor } from "@/helpers/project-activity";
import { hasGrantedWorkspaceAccess } from "@/helpers/vendor-grants";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";
import type { WorkspaceVariables } from "@/middleware/workspace";
import { TEST_VENDOR_ID } from "@/test-fixtures/vendor.js";
import {
  createProjectListCountsInclude,
  humanProjectReaderVisibility,
} from "@/types/project";

import mountListProjects from "./get.js";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const { projectFindManyMock, projectStarFindManyMock, queryRawMock } =
  vi.hoisted(() => ({
    projectFindManyMock: vi.fn(),
    projectStarFindManyMock: vi.fn(),
    queryRawMock: vi.fn(),
  }));

// The binding and grant lookups have their own tests; stubbing them lets a
// bound coworker reach the handler, which is where the Pin gate lives.
vi.mock("@/helpers/coworker-user-context-binding", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/helpers/coworker-user-context-binding")
    >();
  return {
    ...actual,
    requireAuthorizedUserContext: vi.fn(
      async (authContext: AuthenticationContext) => ({
        userId:
          authContext.actor === "coworker"
            ? (authContext.context?.userId ?? "user_123")
            : "user_123",
        organizationId: null,
      }),
    ),
  };
});

vi.mock("@/helpers/vendor-grants", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/helpers/vendor-grants")>();
  return { ...actual, hasGrantedWorkspaceAccess: vi.fn(async () => false) };
});

vi.mock("@/lib/db/prisma", () => ({
  default: {
    $queryRaw: queryRawMock,
    sokoBot: { findFirst: async () => null, findMany: async () => [] },
    project: {
      findMany: projectFindManyMock,
    },
    projectStar: {
      findMany: projectStarFindManyMock,
    },
  },
}));

const USER_AUTH_CONTEXT: AuthenticationContext = {
  actor: "user",
  userId: "user_123",
  organizationId: null,
  role: "user",
};

const WORKSPACE_CONTEXT = {
  workspaceId: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
  userId: "user_123",
  organizationId: null,
} satisfies WorkspaceVariables["workspaceContext"];

function createApp(
  authContext: AuthenticationContext = USER_AUTH_CONTEXT,
  workspaceContext:
    | WorkspaceVariables["workspaceContext"]
    | null = WORKSPACE_CONTEXT,
) {
  const app = new OpenAPIHonoWithAuth();

  app.use("*", async (c, next) => {
    c.set("requestId", "req_123");
    c.set("isAuthenticated", true);
    c.set("authContext", authContext);
    c.set("workspaceContext", workspaceContext);

    return await next();
  });

  mountListProjects(app);
  return app;
}

const PROJECT_ROW = {
  id: "11111111-1111-4111-8111-111111111111",
  workspaceId: WORKSPACE_CONTEXT.workspaceId,
  name: "Research",
  websiteUrl: null,
  identifier: null,
  logo: null,
  designMdUrl: null,
  designMdExtractionId: null,
  briefing: null as string | null,
  briefingUrl: null as string | null,
  contextMd: null,
  contextMdUrl: null,
  contextMdUpdatedAt: null,
  contextMdModel: null,
  contextMdUpdatingSince: null,
  contextMdVersion: 0,
  latestUpdateMd: null,
  latestUpdateMdUpdatedAt: null,
  createdAt: new Date("2026-04-01T10:00:00.000Z"),
  updatedAt: new Date("2026-04-01T10:00:00.000Z"),
  _count: { tasks: 0, jobs: 0 },
};

function createProjectRow(overrides: Partial<typeof PROJECT_ROW> = {}) {
  return { ...PROJECT_ROW, ...overrides };
}

let rankedRows: unknown[] = [];
let total = 0;
function mockRanked(rows: unknown[]) {
  rankedRows = rows;
}

describe("GET /projects", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    projectFindManyMock.mockResolvedValue([]);
    projectStarFindManyMock.mockResolvedValue([]);
    rankedRows = [];
    total = 0;
    // The ranked page and the total are both raw SQL; tell them apart by the
    // count's own select.
    queryRawMock.mockImplementation(async (sql: { sql: string }) =>
      sql.sql.includes("COUNT(*)") ? [{ count: BigInt(total) }] : rankedRows,
    );
  });

  it("never resolves a Pin for a coworker acting on a user's behalf", async () => {
    const sample = createProjectRow({ _count: { tasks: 0, jobs: 0 } });
    projectFindManyMock.mockResolvedValue([sample]);
    mockRanked([{ id: sample.id, lastActivityAt: sample.updatedAt }]);
    total = 1;
    // The row IS Pinned by the bound user. The gate, not an empty table, is
    // what has to keep it out of the response.
    projectStarFindManyMock.mockResolvedValue([
      { projectId: sample.id, starredAt: new Date() },
    ]);

    const res = await createApp({
      actor: "coworker",
      coworkerId: "coworker_123",
      vendorId: TEST_VENDOR_ID,
      context: { userId: "user_123", organizationId: null },
    } as AuthenticationContext).request("http://localhost/");

    expect(res.status).toBe(200);
    expect((await res.json()).data[0]?.starredAt).toBeNull();
    // A later cleanup that stars by requireAuthorizedUserContext().userId
    // would leak the bound user's Pins; this is what catches it.
    expect(projectStarFindManyMock).not.toHaveBeenCalled();
    expect(hasGrantedWorkspaceAccess).toHaveBeenCalledOnce();
    expect(hasGrantedWorkspaceAccess).toHaveBeenCalledWith({
      vendorId: TEST_VENDOR_ID,
      workspaceId: WORKSPACE_CONTEXT.workspaceId,
    });
  });

  it("reports the reader's own Pin on each row", async () => {
    const sample = createProjectRow({ _count: { tasks: 0, jobs: 0 } });
    const starredAt = new Date("2026-09-20T10:00:00.000Z");
    projectFindManyMock.mockResolvedValue([sample]);
    mockRanked([{ id: sample.id, lastActivityAt: sample.updatedAt }]);
    total = 1;
    projectStarFindManyMock.mockResolvedValue([
      { projectId: sample.id, starredAt },
    ]);

    const res = await createApp().request("http://localhost/");

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data[0]?.starredAt).toBe(starredAt.toISOString());
    expect(projectStarFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: USER_AUTH_CONTEXT.userId,
          projectId: { in: [sample.id] },
        },
      }),
    );
  });

  it("leaves starredAt null for a project this reader has not Pinned", async () => {
    const sample = createProjectRow({ _count: { tasks: 0, jobs: 0 } });
    projectFindManyMock.mockResolvedValue([sample]);
    mockRanked([{ id: sample.id, lastActivityAt: sample.updatedAt }]);
    total = 1;

    const res = await createApp().request("http://localhost/");

    expect(res.status).toBe(200);
    expect((await res.json()).data[0]?.starredAt).toBeNull();
  });

  it("returns projects for the active workspace with pagination metadata", async () => {
    const sample = createProjectRow({
      briefing: "Notes",
      briefingUrl: "https://blob.example/projects/project_1/BRIEFING.md",
      _count: { tasks: 2, jobs: 1 },
    });
    projectFindManyMock.mockResolvedValue([sample]);
    mockRanked([{ id: sample.id, lastActivityAt: sample.updatedAt }]);
    total = 1;

    const app = createApp();
    const res = await app.request("http://localhost/");

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: Array<{
        id: string;
        name: string;
        taskCount: number;
        jobCount: number;
      }>;
      meta: {
        pagination: {
          total: number;
          limit: number;
          nextCursor: string | null;
          cursor: string | null;
        };
      };
    };
    expect(body.data).toHaveLength(1);
    expect(body.data[0]?.id).toBe("11111111-1111-4111-8111-111111111111");
    expect(body.data[0]?.name).toBe("Research");
    expect(body.data[0]?.taskCount).toBe(2);
    expect(body.data[0]?.jobCount).toBe(1);
    expect(body.meta.pagination.total).toBe(1);
    expect(body.meta.pagination.limit).toBe(LIMITS.DEFAULT_PAGINATION_LIMIT);
    expect(body.meta.pagination.nextCursor).toBeNull();
    expect(body.meta.pagination.cursor).toBeNull();

    const visibility = humanProjectReaderVisibility(USER_AUTH_CONTEXT.userId);
    const projectId = { in: [sample.id] };
    expect(projectFindManyMock).toHaveBeenCalledWith({
      where: {
        workspaceId: WORKSPACE_CONTEXT.workspaceId,
        id: { in: [sample.id] },
      },
      include: createProjectListCountsInclude(
        WORKSPACE_CONTEXT.workspaceId,
        {
          taskWhere: { AND: [visibility.taskWhere, { projectId }] },
          jobWhere: { AND: [visibility.jobWhere, { projectId }] },
        },
        true,
      ),
    });
  });

  it("filters the ranked query and the total by the q parameter", async () => {
    const project = createProjectRow({ name: "Autumn Launch" });
    projectFindManyMock.mockResolvedValue([project]);
    mockRanked([{ id: project.id, lastActivityAt: project.updatedAt }]);
    total = 1;

    const res = await createApp().request("http://localhost/?q=autumn");

    expect(res.status).toBe(200);
    expect(queryRawMock.mock.calls[0][0].values).toEqual(
      expect.arrayContaining(["%autumn%"]),
    );
    expect(queryRawMock.mock.calls[1][0].values).toEqual(
      expect.arrayContaining(["%autumn%"]),
    );
  });

  it("escapes ILIKE wildcards so a search stays a literal substring", async () => {
    const res = await createApp().request("http://localhost/?q=50%25_off");

    expect(res.status).toBe(200);
    expect(queryRawMock.mock.calls).toHaveLength(2);
    for (const [sql] of queryRawMock.mock.calls) {
      expect(sql.values).toEqual(expect.arrayContaining(["%50\\%\\_off%"]));
    }
  });

  it("leaves the query unfiltered when q and state are absent", async () => {
    const res = await createApp().request("http://localhost/");

    expect(res.status).toBe(200);
    for (const [sql] of queryRawMock.mock.calls) {
      expect(sql.sql).not.toContain("ILIKE");
      expect(sql.sql).not.toContain('"closedAt"');
    }
  });

  // Tripwire on the one predicate the ranked page and the total share: a
  // closing or close-failed project has `closingAt` and no `closedAt`, so it
  // stays Open only while the split reads `closedAt` alone.
  it.each([
    ["open", 'p."closedAt" IS NULL'],
    ["closed", 'p."closedAt" IS NOT NULL'],
  ] as const)(
    "splits the page and the total to %s projects by closedAt alone",
    async (state, predicate) => {
      total = 3;
      const res = await createApp().request(`http://localhost/?state=${state}`);

      expect(res.status).toBe(200);
      expect((await res.json()).meta.pagination.total).toBe(3);
      expect(queryRawMock.mock.calls).toHaveLength(2);
      for (const [sql] of queryRawMock.mock.calls) {
        expect(sql.sql).toContain(predicate);
        expect(sql.sql).not.toContain("closingAt");
      }
    },
  );

  // ADR 0036: Open drops the reader's Hidden projects, Hidden lists only
  // those, and Closed ignores Hides so a Closed and Hidden project lists there.
  it.each([
    ["open", 'NOT EXISTS (SELECT 1 FROM "public"."project_hide" h'],
    [
      "hidden",
      'p."closedAt" IS NULL AND EXISTS (SELECT 1 FROM "public"."project_hide" h',
    ],
  ] as const)(
    "splits the page and the total to %s by the reader's own Hides",
    async (state, predicate) => {
      const res = await createApp().request(`http://localhost/?state=${state}`);

      expect(res.status).toBe(200);
      expect(queryRawMock.mock.calls).toHaveLength(2);
      for (const [sql] of queryRawMock.mock.calls) {
        expect(sql.sql).toContain(predicate);
        expect(sql.values).toContain("user_123");
      }
    },
  );

  it("lists a Closed project under Closed whether or not it is Hidden", async () => {
    await createApp().request("http://localhost/?state=closed");

    for (const [sql] of queryRawMock.mock.calls) {
      expect(sql.sql).not.toContain("project_hide");
    }
  });

  it("hides nothing from a coworker, whose context has no Hides", async () => {
    const coworker = {
      actor: "coworker",
      coworkerId: "coworker_123",
      vendorId: TEST_VENDOR_ID,
      context: { userId: "user_123", organizationId: null },
    } as AuthenticationContext;

    await createApp(coworker).request("http://localhost/?state=open");
    await createApp(coworker).request("http://localhost/?state=hidden");

    expect(queryRawMock.mock.calls[0][0].sql).not.toContain("project_hide");
    expect(queryRawMock.mock.calls[2][0].sql).toContain("AND FALSE");
  });

  it("rejects an unknown state", async () => {
    const res = await createApp().request("http://localhost/?state=archived");

    expect(res.status).toBe(422);
    expect(queryRawMock).not.toHaveBeenCalled();
  });

  it("leads with the reader's Pins only when asked", async () => {
    await createApp().request("http://localhost/?pinnedFirst=true");
    await createApp().request("http://localhost/");

    // Tripwire: the reader's userId is already bound for task visibility, so
    // the Pin join is what tells the two queries apart. Calls 0 and 2 are the
    // ranked pages; 1 and 3 are the totals.
    expect(queryRawMock.mock.calls[0][0].sql).toContain("project_star");
    expect(queryRawMock.mock.calls[0][0].sql).toContain(
      '"starredAt" ASC NULLS LAST',
    );
    expect(queryRawMock.mock.calls[2][0].sql).not.toContain("project_star");
  });

  it("never orders by a bound user's Pins for a coworker", async () => {
    const res = await createApp({
      actor: "coworker",
      coworkerId: "coworker_123",
      vendorId: TEST_VENDOR_ID,
      context: { userId: "user_123", organizationId: null },
    } as AuthenticationContext).request("http://localhost/?pinnedFirst=true");

    expect(res.status).toBe(200);
    expect(queryRawMock.mock.calls[0][0].sql).not.toContain("project_star");
  });

  it("carries the Pin in the cursor of a Pins-first page", async () => {
    const starredAt = new Date("2026-09-20T10:00:00.000Z");
    const ranked = [1, 2].map((n) => ({
      id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
      lastActivityAt: new Date("2026-04-01"),
      starredAt,
    }));
    mockRanked(ranked);

    const res = await createApp().request(
      "http://localhost/?pinnedFirst=true&limit=1",
    );

    expect(res.status).toBe(200);
    expect((await res.json()).meta.pagination.nextCursor).toBe(
      encodeProjectActivityCursor(WORKSPACE_CONTEXT.workspaceId, ranked[0]),
    );
  });

  it("keeps Core's Pins-first rank, not the hydration order", async () => {
    const [pinned, recent] = ["pinned", "recent"].map((name, n) =>
      createProjectRow({
        id: `00000000-0000-4000-8000-${String(n + 1).padStart(12, "0")}`,
        name,
      }),
    );
    const starredAt = new Date("2026-09-01T10:00:00.000Z");
    // findMany returns its own order; the page must follow the ranked rows.
    projectFindManyMock.mockResolvedValue([recent, pinned]);
    projectStarFindManyMock.mockResolvedValue([
      { projectId: pinned.id, starredAt },
    ]);
    mockRanked([
      { id: pinned.id, lastActivityAt: new Date("2026-01-01"), starredAt },
      {
        id: recent.id,
        lastActivityAt: new Date("2026-09-20"),
        starredAt: null,
      },
    ]);

    const res = await createApp().request(
      "http://localhost/?pinnedFirst=true&state=open",
    );

    const body = await res.json();
    expect(body.data.map((row: { name: string }) => row.name)).toEqual([
      "pinned",
      "recent",
    ]);
    expect(body.data[0].starredAt).toBe(starredAt.toISOString());
  });

  it("resumes a Pins-first page from the Pin its cursor carries", async () => {
    const starredAt = new Date("2026-09-01T10:00:00.000Z");
    const cursor = encodeProjectActivityCursor(WORKSPACE_CONTEXT.workspaceId, {
      id: "11111111-1111-4111-8111-111111111111",
      lastActivityAt: new Date("2026-04-01T10:00:00.000Z"),
      starredAt,
    });

    const res = await createApp().request(
      `http://localhost/?pinnedFirst=true&cursor=${encodeURIComponent(cursor)}`,
    );

    expect(res.status).toBe(200);
    expect(queryRawMock.mock.calls[0][0].values).toContain(
      starredAt.toISOString(),
    );
  });

  it("returns each project's lastActivityAt from its ranked row", async () => {
    const project = createProjectRow();
    const lastActivityAt = new Date("2026-04-09T08:30:00.000Z");
    projectFindManyMock.mockResolvedValue([project]);
    mockRanked([{ id: project.id, lastActivityAt }]);
    total = 1;

    const res = await createApp().request("http://localhost/");

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: Array<{ lastActivityAt: string }>;
    };
    expect(body.data[0]?.lastActivityAt).toBe(lastActivityAt.toISOString());
  });

  it("returns nextCursor when more than one page of results exists", async () => {
    const rows = Array.from(
      { length: LIMITS.DEFAULT_PAGINATION_LIMIT + 1 },
      (_, i) =>
        createProjectRow({
          id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
          name: `P${i}`,
        }),
    );
    projectFindManyMock.mockResolvedValue([...rows].reverse());
    mockRanked(
      rows.map(({ id, createdAt }) => ({ id, lastActivityAt: createdAt })),
    );
    total = 50;

    const app = createApp();
    const res = await app.request("http://localhost/");

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: Array<{ id: string }>;
      meta: { pagination: { nextCursor: string | null } };
    };
    expect(body.data).toHaveLength(LIMITS.DEFAULT_PAGINATION_LIMIT);
    expect(body.data.map(({ id }) => id)).toEqual(
      rows.slice(0, LIMITS.DEFAULT_PAGINATION_LIMIT).map(({ id }) => id),
    );
    expect(body.meta.pagination.nextCursor).toBe(
      encodeProjectActivityCursor(WORKSPACE_CONTEXT.workspaceId, {
        id: rows[LIMITS.DEFAULT_PAGINATION_LIMIT - 1].id,
        lastActivityAt: rows[0].createdAt,
      }),
    );
  });

  it("passes a bounded cursor query for the next globally ordered page", async () => {
    const cursorId = "11111111-1111-4111-8111-111111111111";
    const cursor = encodeProjectActivityCursor(WORKSPACE_CONTEXT.workspaceId, {
      id: cursorId,
      lastActivityAt: new Date("2026-04-01T10:00:00.000Z"),
    });
    projectFindManyMock.mockResolvedValue([]);
    total = 0;

    const app = createApp();
    const res = await app.request(
      `http://localhost/?cursor=${encodeURIComponent(cursor)}&limit=10`,
    );

    expect(res.status).toBe(200);
    expect(queryRawMock).toHaveBeenCalledTimes(2);
    expect(queryRawMock.mock.calls[0][0].values).toEqual(
      expect.arrayContaining([cursorId, 11, WORKSPACE_CONTEXT.workspaceId]),
    );
  });

  it.each([
    "not-a-cursor",
    Buffer.from(
      JSON.stringify({
        workspaceId: WORKSPACE_CONTEXT.workspaceId,
        id: "not-an-id",
        lastActivityAt: "not-a-date",
      }),
    ).toString("base64url"),
    encodeProjectActivityCursor("bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb", {
      id: "11111111-1111-4111-8111-111111111111",
      lastActivityAt: new Date("2026-04-01"),
    }),
  ])(
    "rejects invalid or foreign-workspace cursors before querying",
    async (cursor) => {
      const res = await createApp().request(
        `http://localhost/?cursor=${encodeURIComponent(cursor)}`,
      );
      expect(res.status).toBe(400);
      expect(queryRawMock).not.toHaveBeenCalled();
    },
  );

  it("keeps the ranked boundary when a project disappears before hydration", async () => {
    const ranked = [1, 2].map((n) => ({
      id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
      lastActivityAt: new Date("2026-04-01"),
    }));
    mockRanked(ranked);
    projectFindManyMock.mockResolvedValue([]);
    const res = await createApp().request("http://localhost/?limit=1");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toEqual([]);
    expect(body.meta.pagination.nextCursor).toBe(
      encodeProjectActivityCursor(WORKSPACE_CONTEXT.workspaceId, ranked[0]),
    );
  });

  it("returns 403 when workspace context is missing", async () => {
    const app = createApp(USER_AUTH_CONTEXT, null);
    const res = await app.request("http://localhost/");
    expect(res.status).toBe(403);
    expect(queryRawMock).not.toHaveBeenCalled();
  });

  it("returns 403 for coworker without delegation", async () => {
    const app = createApp(
      { actor: "coworker", coworkerId: "cow_1", vendorId: TEST_VENDOR_ID },
      null,
    );
    const res = await app.request("http://localhost/");
    expect(res.status).toBe(403);
    expect(queryRawMock).not.toHaveBeenCalled();
  });
});
