import {
  CalendarSourceType,
  TaskStatus,
  VendorGrantStatus,
} from "@sokosumi/database";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { EnvVariables } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";

const {
  coworkerFindFirstMock,
  memberFindFirstMock,
  projectFindFirstMock,
  queryRawMock,
  taskFindManyMock,
  taskFindFirstMock,
  taskScheduleOccurrenceCountMock,
  taskScheduleOccurrenceFindManyMock,
  vendorGrantFindUniqueMock,
  resolveWorkspaceForContextMock,
  searchOwnMeetingsMock,
} = vi.hoisted(() => ({
  searchOwnMeetingsMock: vi.fn(),
  coworkerFindFirstMock: vi.fn(),
  memberFindFirstMock: vi.fn(),
  projectFindFirstMock: vi.fn(),
  queryRawMock: vi.fn(),
  taskFindManyMock: vi.fn(),
  taskFindFirstMock: vi.fn(),
  taskScheduleOccurrenceCountMock: vi.fn(),
  taskScheduleOccurrenceFindManyMock: vi.fn(),
  vendorGrantFindUniqueMock: vi.fn(),
  resolveWorkspaceForContextMock: vi.fn(),
}));

vi.mock("@sokosumi/database/repositories", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sokosumi/database/repositories")>()),
  workspaceRepository: {
    resolveWorkspaceForContext: (...args: unknown[]) =>
      resolveWorkspaceForContextMock(...args),
  },
}));

// Calendar reads pass the organization Seat gate (ADR 0048); every caller
// here is seated.
vi.mock("@sokosumi/database/helpers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sokosumi/database/helpers")>()),
  hasAssignedOrganizationSeat: async () => true,
}));

vi.mock("@/middleware/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/middleware/auth")>()),
  authMiddleware: (await import("@/test-fixtures/auth-middleware"))
    .stubAuthMiddleware,
}));

vi.mock("@/middleware/coworker-context", () => ({
  coworkerContextMiddleware: async (
    _c: unknown,
    next: () => Promise<unknown>,
  ) => await next(),
}));

vi.mock(
  "@/helpers/coworker-user-context-binding",
  async () =>
    await vi.importActual<
      typeof import("@/helpers/coworker-user-context-binding")
    >("@/helpers/coworker-user-context-binding"),
);

vi.mock("@/middleware/organization", () => ({
  organizationContextMiddleware: async (
    _c: unknown,
    next: () => Promise<unknown>,
  ) => await next(),
}));

vi.mock("@/middleware/workspace", () => ({
  requireWorkspaceContext: (
    workspaceContext: EnvVariables["Variables"]["workspaceContext"],
  ) => {
    if (!workspaceContext) {
      throw new Error("Workspace is missing");
    }
    return workspaceContext;
  },
  workspaceMiddleware:
    (includeWorkspaceContext: boolean) =>
    async (
      c: {
        set: (key: string, value: unknown) => void;
        var: EnvVariables["Variables"];
      },
      next: () => Promise<unknown>,
    ) => {
      const { authContext } = c.var;
      if (!includeWorkspaceContext) {
        c.set("workspaceContext", null);
        return await next();
      }
      if (authContext.actor === "coworker") {
        c.set("workspaceContext", {
          workspaceId: "11111111-1111-7111-8111-111111111111",
          userId: "user_123",
          organizationId: null,
        });
        return await next();
      }
      if (authContext.actor === "user") {
        const workspaceContext = authContext.organizationId
          ? {
              workspaceId: "22222222-2222-7222-8222-222222222222",
              userId: null,
              organizationId: authContext.organizationId,
            }
          : {
              workspaceId: "11111111-1111-7111-8111-111111111111",
              userId: authContext.userId,
              organizationId: null,
            };
        c.set("workspaceContext", workspaceContext);
        return await next();
      }
      c.set("workspaceContext", null);
      return await next();
    },
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    $queryRaw: queryRawMock,
    coworker: { findFirst: coworkerFindFirstMock },
    member: { findFirst: memberFindFirstMock },
    project: { findFirst: projectFindFirstMock },
    task: {
      count: vi.fn().mockResolvedValue(0),
      findFirst: taskFindFirstMock,
      findMany: taskFindManyMock,
    },
    taskScheduleRun: {
      count: taskScheduleOccurrenceCountMock,
      findMany: taskScheduleOccurrenceFindManyMock,
    },
    vendorGrant: { findUnique: vendorGrantFindUniqueMock },
  },
}));

vi.mock("./calendar/read-meetings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./calendar/read-meetings")>()),
  searchOwnMeetings: searchOwnMeetingsMock,
}));

const { default: workspacesRouter } = await import("./index");

function createApp(authContext: AuthenticationContext) {
  const app = new Hono<EnvVariables>();
  app.use("*", async (c, next) => {
    c.set("requestId", "req_active_calendar");
    c.set("isAuthenticated", true);
    c.set("authContext", authContext);
    return await next();
  });
  app.route("/", workspacesRouter);
  return app;
}

describe("GET /workspaces/calendar", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    coworkerFindFirstMock.mockResolvedValue({ id: "coworker_123" });
    projectFindFirstMock.mockResolvedValue({
      id: "22222222-2222-7222-8222-222222222222",
    });
    queryRawMock.mockResolvedValue([]);
    taskFindManyMock.mockResolvedValue([]);
    taskScheduleOccurrenceCountMock.mockResolvedValue(0);
    taskScheduleOccurrenceFindManyMock.mockResolvedValue([]);
    memberFindFirstMock.mockResolvedValue({ id: "member_123" });
    vendorGrantFindUniqueMock.mockResolvedValue(null);
    resolveWorkspaceForContextMock.mockResolvedValue({
      id: "11111111-1111-7111-8111-111111111111",
    });
    taskFindFirstMock.mockResolvedValue(null);
  });

  it("reads the calendar for the active organization workspace", async () => {
    const response = await createApp({
      actor: "user",
      userId: "user_123",
      organizationId: "org_123",
      role: "user",
    }).request(
      "http://localhost/calendar?from=2026-06-01T00:00:00.000Z&to=2026-06-08T00:00:00.000Z",
    );

    expect(response.status).toBe(200);
    expect(taskScheduleOccurrenceFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          sourceWorkspaceId: "22222222-2222-7222-8222-222222222222",
        }),
      }),
    );
  });

  it("serves any authorized user without a membership lookup", async () => {
    const response = await createApp({
      actor: "user",
      userId: "user_123",
      organizationId: "org_123",
      role: "user",
    }).request(
      "http://localhost/calendar?from=2026-06-01T00:00:00.000Z&to=2026-06-08T00:00:00.000Z",
    );

    expect(response.status).toBe(200);
    expect(taskScheduleOccurrenceFindManyMock).toHaveBeenCalled();
    expect(memberFindFirstMock).not.toHaveBeenCalled();
  });

  it("reads the calendar for the personal workspace without an active organization", async () => {
    const response = await createApp({
      actor: "user",
      userId: "user_123",
      organizationId: null,
      role: "user",
    }).request(
      "http://localhost/calendar?from=2026-06-01T00:00:00.000Z&to=2026-06-08T00:00:00.000Z",
    );

    expect(response.status).toBe(200);
    expect(taskScheduleOccurrenceFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          sourceWorkspaceId: "11111111-1111-7111-8111-111111111111",
        }),
      }),
    );
  });

  it("validates and filters the active workspace Calendar Project", async () => {
    const projectId = "22222222-2222-7222-8222-222222222222";
    const app = createApp({
      actor: "user",
      userId: "user_123",
      organizationId: null,
      role: "user",
    });
    projectFindFirstMock.mockResolvedValueOnce(null);

    const outsideWorkspaceResponse = await app.request(
      `http://localhost/calendar?from=2026-06-01T00:00:00.000Z&to=2026-06-08T00:00:00.000Z&projectId=${projectId}`,
    );

    expect(outsideWorkspaceResponse.status).toBe(404);
    expect(taskScheduleOccurrenceFindManyMock).not.toHaveBeenCalled();

    const response = await app.request(
      `http://localhost/calendar?from=2026-06-01T00:00:00.000Z&to=2026-06-08T00:00:00.000Z&projectId=${projectId}`,
    );

    expect(response.status).toBe(200);
    expect(projectFindFirstMock).toHaveBeenLastCalledWith({
      where: {
        id: projectId,
        workspaceId: "11111111-1111-7111-8111-111111111111",
      },
      select: { id: true },
    });
    expect(taskScheduleOccurrenceFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          sourceProjectId: projectId,
          sourceType: CalendarSourceType.PROJECT,
        }),
      }),
    );
  });

  it("filters the active workspace Calendar by its Workspace source", async () => {
    const response = await createApp({
      actor: "user",
      userId: "user_123",
      organizationId: null,
      role: "user",
    }).request(
      "http://localhost/calendar?from=2026-06-01T00:00:00.000Z&to=2026-06-08T00:00:00.000Z&sourceId=workspace:11111111-1111-7111-8111-111111111111",
    );

    expect(response.status).toBe(200);
    expect(taskScheduleOccurrenceFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          sourceType: CalendarSourceType.WORKSPACE,
        }),
      }),
    );
  });

  it("allows a delegated coworker with a GRANTED workspace grant", async () => {
    vendorGrantFindUniqueMock.mockResolvedValue({
      id: "grant_123",
      status: VendorGrantStatus.GRANTED,
      permission: "workspace",
    });

    const response = await createApp({
      actor: "coworker",
      coworkerId: "coworker_123",
      vendorId: "vendor_123",
      trustTier: "FIRST_PARTY",
      context: {
        userId: "user_123",
        organizationId: null,
      },
    }).request(
      "http://localhost/calendar?from=2026-06-01T00:00:00.000Z&to=2026-06-08T00:00:00.000Z",
    );

    expect(response.status).toBe(200);
    expect(coworkerFindFirstMock).toHaveBeenCalledWith({
      where: {
        id: "coworker_123",
        archivedAt: null,
        capabilities: { has: "tasks" },
      },
      select: {
        id: true,
        slug: true,
        baseURL: true,
      },
    });
    expect(taskScheduleOccurrenceFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: expect.any(Array),
        }),
      }),
    );
    expect(taskFindFirstMock).not.toHaveBeenCalled();
  });

  it("allows a delegated coworker with a non-DRAFT baseline task", async () => {
    taskFindFirstMock.mockResolvedValue({ id: "task_123" });

    const response = await createApp({
      actor: "coworker",
      coworkerId: "coworker_123",
      vendorId: "vendor_123",
      trustTier: "FIRST_PARTY",
      context: { userId: "user_123", organizationId: null },
    }).request(
      "http://localhost/calendar?from=2026-06-01T00:00:00.000Z&to=2026-06-08T00:00:00.000Z",
    );

    expect(response.status).toBe(200);
    expect(taskFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: expect.arrayContaining([TaskStatus.READY]) },
        }),
      }),
    );
  });

  it("rejects a delegated coworker without a grant or baseline task", async () => {
    const response = await createApp({
      actor: "coworker",
      coworkerId: "coworker_123",
      vendorId: "vendor_123",
      context: { userId: "user_123", organizationId: null },
    }).request(
      "http://localhost/calendar?from=2026-06-01T00:00:00.000Z&to=2026-06-08T00:00:00.000Z",
    );

    expect(response.status).toBe(403);
    expect(taskScheduleOccurrenceFindManyMock).not.toHaveBeenCalled();
  });

  it("rejects a delegated coworker with a PENDING grant and no baseline task", async () => {
    vendorGrantFindUniqueMock.mockResolvedValue({
      id: "grant_123",
      status: VendorGrantStatus.PENDING,
      permission: "workspace",
    });

    const response = await createApp({
      actor: "coworker",
      coworkerId: "coworker_123",
      vendorId: "vendor_123",
      context: { userId: "user_123", organizationId: null },
    }).request(
      "http://localhost/calendar?from=2026-06-01T00:00:00.000Z&to=2026-06-08T00:00:00.000Z",
    );

    expect(response.status).toBe(403);
    expect(taskScheduleOccurrenceFindManyMock).not.toHaveBeenCalled();
  });
});

describe("GET /workspaces/calendar/events", () => {
  const user: AuthenticationContext = {
    actor: "user",
    userId: "user_123",
    organizationId: "org_123",
    role: "user",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    searchOwnMeetingsMock.mockResolvedValue([]);
  });

  it("searches the caller's own events in the active workspace", async () => {
    const response = await createApp(user).request(
      "http://localhost/calendar/events?q=%20board%20",
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: [] });
    expect(searchOwnMeetingsMock).toHaveBeenCalledWith(
      "22222222-2222-7222-8222-222222222222",
      "user_123",
      "board",
      5,
    );
  });

  it("refuses an empty search", async () => {
    const response = await createApp(user).request(
      "http://localhost/calendar/events?q=%20",
    );

    expect(response.status).toBe(422);
    expect(searchOwnMeetingsMock).not.toHaveBeenCalled();
  });
});
