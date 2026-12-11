import { TaskPriority, TaskStatus, TaskVisibility } from "@sokosumi/database";
import { CURATED_FILE_VOCABULARY } from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";
import type { WorkspaceVariables } from "@/middleware/workspace";

import mountGetTasks from "./get";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const {
  requireCoworkerCapabilityMock,
  taskCountMock,
  taskEventGroupByMock,
  taskFindManyMock,
  vendorGrantFindUniqueMock,
} = vi.hoisted(() => ({
  requireCoworkerCapabilityMock: vi.fn(),
  taskCountMock: vi.fn(),
  taskEventGroupByMock: vi.fn(),
  taskFindManyMock: vi.fn(),
  vendorGrantFindUniqueMock: vi.fn(),
}));

vi.mock("@/helpers/access-control", () => ({
  requireCoworkerCapability: requireCoworkerCapabilityMock,
}));

vi.mock("@/helpers/task-job-projection", async (load) => ({
  ...(await load<typeof import("@/helpers/task-job-projection")>()),
  countTaskJobs: vi.fn().mockResolvedValue(new Map()),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    task: {
      count: taskCountMock,
      findMany: taskFindManyMock,
    },
    taskEvent: { groupBy: taskEventGroupByMock },
    vendorGrant: {
      findUnique: vendorGrantFindUniqueMock,
    },
    // No unanswered mentions: these tests are about the Task rows.
    taskEventMention: {
      findMany: vi.fn().mockResolvedValue([]),
    },
  },
}));

const USER_AUTH_CONTEXT: AuthenticationContext = {
  actor: "user",
  userId: "user_123",
  organizationId: "org_123",
  role: "user",
};

const COWORKER_AUTH_CONTEXT: AuthenticationContext = {
  actor: "coworker",
  coworkerId: "cow_123",
  vendorId: "01960001-0001-7001-8001-000000000001",
};

const DELEGATED_COWORKER_AUTH_CONTEXT: AuthenticationContext = {
  actor: "coworker",
  coworkerId: "cow_123",
  vendorId: "01960001-0001-7001-8001-000000000001",
  context: {
    userId: "user_delegate",
    organizationId: "org_delegate",
  },
};

const ORCHESTRATOR_AUTH_CONTEXT: AuthenticationContext = {
  actor: "sokoBot",
  scope: "personal",
  sokoBotId: "33333333-3333-7333-8333-333333333333",
  userId: "user_123",
  workspaceId: "11111111-1111-7111-8111-111111111111",
  organizationId: "org_123",
};

const USER_WORKSPACE_CONTEXT = {
  workspaceId: "11111111-1111-7111-8111-111111111111",
  userId: null,
  organizationId: "org_123",
} satisfies WorkspaceVariables["workspaceContext"];

const DELEGATED_WORKSPACE_CONTEXT = {
  workspaceId: "22222222-2222-7222-8222-222222222222",
  userId: "user_delegate",
  organizationId: "org_delegate",
} satisfies WorkspaceVariables["workspaceContext"];

const DELEGATED_VENDOR_ID = "01960001-0001-7001-8001-000000000001";

const HUMAN_TASK_VISIBILITY_AND = [
  {
    OR: [
      { visibility: TaskVisibility.PUBLIC },
      { visibility: TaskVisibility.PRIVATE, ownerId: "user_123" },
    ],
  },
] as const;

const COWORKER_SIBLING_LIST_FILTER = {
  status: { not: TaskStatus.DRAFT },
  OR: [
    { assigneeId: "cow_123" },
    {
      assigneeId: { not: "cow_123" },
      assignee: {
        vendorId: DELEGATED_VENDOR_ID,
      },
    },
  ],
} as const;

function delegatedCoworkerListWhere(
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    archivedAt: null,
    workspaceId: "22222222-2222-7222-8222-222222222222",
    AND: [COWORKER_SIBLING_LIST_FILTER],
    ...extra,
  };
}

function createApp(
  authContext: AuthenticationContext = USER_AUTH_CONTEXT,
  workspaceContext: WorkspaceVariables["workspaceContext"] = USER_WORKSPACE_CONTEXT,
) {
  const app = new OpenAPIHonoWithAuth();

  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", authContext);
    c.set("workspaceContext", workspaceContext);

    return await next();
  });

  mountGetTasks(app);
  return app;
}

function createTask() {
  return {
    id: "tsk_a",
    createdAt: new Date("2026-03-25T10:00:00.000Z"),
    updatedAt: new Date("2026-03-25T10:00:00.000Z"),
    ownerId: "user_123",
    owner: { id: "user_123", name: "Task Owner", image: null },
    organizationId: "org_123",
    projectId: null,
    organization: {
      id: "org_123",
      name: "Workspace Org",
      slug: "workspace-org",
    },
    assigneeId: "cow_123",
    assignee: {
      id: "cow_123",
      name: "Coworker",
      image: null,
      slug: "cow-worker",
    },
    creatorUserId: "user_123",
    creatorUser: { id: "user_123", name: "Task Owner", image: null },
    creatorCoworkerId: null,
    creatorCoworker: null,
    creatorSokoBotId: null,
    creatorSokoBot: null,
    name: "Task A",
    description: null,
    status: TaskStatus.READY,
    priority: TaskPriority.NONE,
    archivedAt: null,
    number: null,
    events: [] as Array<{ createdAt: Date }>,
    workspace: {
      id: "11111111-1111-7111-8111-111111111111",
      organizationId: "org_123",
      organization: {
        id: "org_123",
        name: "Workspace Org",
        slug: "workspace-org",
      },
    },
  };
}

describe("GET /tasks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireCoworkerCapabilityMock.mockResolvedValue(undefined);
    taskFindManyMock.mockResolvedValue([]);
    taskCountMock.mockResolvedValue(0);
    taskEventGroupByMock.mockResolvedValue([]);
    vendorGrantFindUniqueMock.mockResolvedValue(null);
  });

  describe("ordering", () => {
    // The task board renders each card's createdAt, so the list must order by
    // the field it displays. Ordering by the @updatedAt row-touch column let a
    // backfill float every old task to the top, and made cursor pagination
    // unstable because a row updated mid-paging moves between pages.
    it("orders by createdAt descending by default", async () => {
      const response = await createApp().request("http://localhost/");

      expect(response.status).toBe(200);
      expect(taskFindManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        }),
      );
    });

    it("orders by createdAt descending with sort=createdAt", async () => {
      const response = await createApp().request(
        "http://localhost/?sort=createdAt",
      );

      expect(response.status).toBe(200);
      expect(taskFindManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        }),
      );
    });

    it("still orders by updatedAt descending when asked for it", async () => {
      const response = await createApp().request(
        "http://localhost/?sort=updatedAt",
      );

      expect(response.status).toBe(200);
      expect(taskFindManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        }),
      );
    });

    it("rejects an unknown sort value", async () => {
      const response = await createApp().request("http://localhost/?sort=name");

      expect(response.status).toBe(422);
      expect(taskFindManyMock).not.toHaveBeenCalled();
    });
  });

  it("parses multiple statuses into an IN filter", async () => {
    const app = createApp();
    const response = await app.request(
      "http://localhost/?status=COMPLETED,FAILED&status=COMPLETED",
    );

    expect(response.status).toBe(200);
    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          archivedAt: null,
          parentTaskId: null,
          ownerId: "user_123",
          workspaceId: "11111111-1111-7111-8111-111111111111",
          AND: [...HUMAN_TASK_VISIBILITY_AND],
          status: {
            in: [TaskStatus.COMPLETED, TaskStatus.FAILED],
          },
        },
      }),
    );
  });

  it("lists only non-draft tasks assigned to the soko bot", async () => {
    const response = await createApp(ORCHESTRATOR_AUTH_CONTEXT).request(
      "http://localhost/",
    );

    expect(response.status).toBe(200);
    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          archivedAt: null,
          workspaceId: "11111111-1111-7111-8111-111111111111",
          assigneeSokoBotId: "33333333-3333-7333-8333-333333333333",
          status: { not: TaskStatus.DRAFT },
          AND: [...HUMAN_TASK_VISIBILITY_AND],
        },
      }),
    );
  });

  it("applies a case-insensitive task name filter when q is provided", async () => {
    const app = createApp();
    const response = await app.request("http://localhost/?q=review");

    expect(response.status).toBe(200);
    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          archivedAt: null,
          parentTaskId: null,
          ownerId: "user_123",
          workspaceId: "11111111-1111-7111-8111-111111111111",
          AND: [...HUMAN_TASK_VISIBILITY_AND],
          name: {
            contains: "review",
            mode: "insensitive",
          },
        },
      }),
    );
  });

  it("scopes owned task lists to the authenticated user", async () => {
    const app = createApp();
    const response = await app.request("http://localhost/");

    expect(response.status).toBe(200);
    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          archivedAt: null,
          parentTaskId: null,
          ownerId: "user_123",
          workspaceId: "11111111-1111-7111-8111-111111111111",
          AND: [...HUMAN_TASK_VISIBILITY_AND],
        },
      }),
    );
  });

  it("omits the authenticated user filter when scope=workspace is provided", async () => {
    const app = createApp();
    const response = await app.request("http://localhost/?scope=workspace");

    expect(response.status).toBe(200);
    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          archivedAt: null,
          parentTaskId: null,
          workspaceId: "11111111-1111-7111-8111-111111111111",
          AND: [...HUMAN_TASK_VISIBILITY_AND],
        },
      }),
    );
  });

  it("keeps tag filters, privacy and workspace scope on both the page and its count", async () => {
    const labelId = "33333333-3333-4333-8333-333333333333";
    const response = await createApp().request(
      `http://localhost/?scope=workspace&topicTagId=qa&workspaceTagId=${labelId}`,
    );

    expect(response.status).toBe(200);
    const where = {
      archivedAt: null,
      parentTaskId: null,
      workspaceId: USER_WORKSPACE_CONTEXT.workspaceId,
      AND: [...HUMAN_TASK_VISIBILITY_AND],
      visibleTopics: { some: { topicId: "qa" } },
      workspaceTags: { some: { labelId } },
    };
    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({ where }),
    );
    expect(taskCountMock).toHaveBeenCalledWith({ where });
  });

  it("filters tasks by projectId", async () => {
    const app = createApp();
    const projectId = "33333333-3333-4333-8333-333333333333";
    const response = await app.request(
      `http://localhost/?projectId=${projectId}`,
    );

    expect(response.status).toBe(200);
    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          archivedAt: null,
          parentTaskId: null,
          ownerId: "user_123",
          workspaceId: "11111111-1111-7111-8111-111111111111",
          AND: [...HUMAN_TASK_VISIBILITY_AND],
          projectId,
        },
      }),
    );
  });

  it("lists only the named Tasks that also match the other filters", async () => {
    const first = "01960001-0001-7001-8001-000000000001";
    const second = "01960001-0001-7001-8001-000000000002";
    const response = await createApp().request(
      `http://localhost/?ids=${first},${second}&ids=${first}&status=READY`,
    );

    expect(response.status).toBe(200);
    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          archivedAt: null,
          parentTaskId: null,
          ownerId: "user_123",
          workspaceId: "11111111-1111-7111-8111-111111111111",
          AND: [...HUMAN_TASK_VISIBILITY_AND],
          status: { in: [TaskStatus.READY] },
          id: { in: [first, second] },
        },
      }),
    );
  });

  it("rejects ids that are not Task ids, or more than 50", async () => {
    const tooMany = Array.from(
      { length: 51 },
      (_, index) =>
        `01960001-0001-7001-8001-${String(index).padStart(12, "0")}`,
    ).join(",");

    for (const ids of ["not-a-task-id", tooMany]) {
      const response = await createApp().request(
        `http://localhost/?ids=${ids}`,
      );
      expect(response.status).toBe(422);
    }
    expect(taskFindManyMock).not.toHaveBeenCalled();
  });

  it("filters tasks unassigned to a project with projectId=null", async () => {
    const app = createApp();
    const response = await app.request("http://localhost/?projectId=null");

    expect(response.status).toBe(200);
    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          archivedAt: null,
          parentTaskId: null,
          ownerId: "user_123",
          workspaceId: "11111111-1111-7111-8111-111111111111",
          AND: [...HUMAN_TASK_VISIBILITY_AND],
          projectId: null,
        },
      }),
    );
  });

  it("counts comments only for the returned page", async () => {
    taskFindManyMock.mockResolvedValue([
      createTask(),
      { ...createTask(), id: "tsk_lookahead" },
    ]);
    taskCountMock.mockResolvedValue(2);
    taskEventGroupByMock.mockResolvedValue([
      { taskId: "tsk_a", _count: { _all: 3 } },
    ]);
    const app = createApp();

    const response = await app.request("http://localhost/?limit=1");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: [{ id: "tsk_a", commentsCount: 3 }],
      meta: { pagination: { total: 2, nextCursor: "tsk_a" } },
    });
    expect(taskFindManyMock.mock.lastCall?.[0]?.where).toEqual({
      AND: [expect.any(Object), { id: { in: ["tsk_a"] } }],
    });
    const include = taskFindManyMock.mock.lastCall?.[0]?.include;
    // Only the latest status change, for how long the Task has sat in it.
    expect(include.events).toEqual({
      where: { status: { not: null } },
      orderBy: { createdAt: "desc" },
      take: 1,
      select: { createdAt: true },
    });
    expect(include).not.toHaveProperty("jobs");
    expect(include).not.toHaveProperty("linksFrom");
    expect(include).not.toHaveProperty("linksTo");
    expect(include).not.toHaveProperty("_count");
    expect(taskEventGroupByMock).toHaveBeenCalledExactlyOnceWith({
      by: ["taskId"],
      where: { taskId: { in: ["tsk_a"] }, comment: { not: null } },
      _count: { _all: true },
    });
  });

  it.each([
    {
      actor: "standalone coworker",
      auth: COWORKER_AUTH_CONTEXT,
      workspace: null,
      expected: { labelId: { in: [] } },
    },
    {
      actor: "delegated coworker",
      auth: DELEGATED_COWORKER_AUTH_CONTEXT,
      workspace: DELEGATED_WORKSPACE_CONTEXT,
      expected: {
        label: {
          workspaceId: DELEGATED_WORKSPACE_CONTEXT.workspaceId,
          workspace: {
            vendorGrants: {
              some: { vendorId: DELEGATED_VENDOR_ID, status: "GRANTED" },
            },
          },
        },
      },
    },
    {
      actor: "human API key",
      auth: { ...USER_AUTH_CONTEXT, authenticationMethod: "api_key" as const },
      workspace: USER_WORKSPACE_CONTEXT,
      expected: {
        state: "JEV_SUGGESTED",
        label: {
          workspaceId: USER_WORKSPACE_CONTEXT.workspaceId,
          workspace: {
            OR: [
              { userId: "user_123" },
              { organization: { members: { some: { userId: "user_123" } } } },
            ],
          },
        },
      },
    },
  ])(
    "limits workspace-label suggestions on a project list for a $actor",
    async ({ auth, workspace, expected }) => {
      taskFindManyMock.mockResolvedValue([createTask()]);
      const response = await createApp(auth, workspace).request(
        "http://localhost/?projectId=33333333-3333-4333-8333-333333333333",
      );
      expect(response.status).toBe(200);
      const include = taskFindManyMock.mock.lastCall?.[0].include;
      expect(include.workspaceTagDecisions.where).toMatchObject(expected);
      expect(include.workspaceTags).toBeDefined();
    },
  );

  it("does not include task links for coworker-scoped task list reads", async () => {
    taskFindManyMock.mockResolvedValue([createTask()]);
    const app = createApp(COWORKER_AUTH_CONTEXT, null);

    const response = await app.request("http://localhost/");

    expect(response.status).toBe(200);
    const include = taskFindManyMock.mock.lastCall?.[0]?.include;
    expect(include).not.toHaveProperty("linksFrom");
    expect(include).not.toHaveProperty("linksTo");
  });

  it("exposes a verified topic on an applied seed without exposing its private rubric or creator", async () => {
    const design = CURATED_FILE_VOCABULARY.find(
      (label) => label.kind === "TAG" && label.displayName === "Design",
    )!;
    const seed = {
      id: "00000000-0000-4000-8000-000000000001",
      kind: "TAG",
      displayName: design.displayName,
      description: design.description,
      color: null,
      archivedAt: null,
      createdByUserId: null,
    };
    const custom = {
      ...seed,
      customColor: "#127DA2",
      id: "00000000-0000-4000-8000-000000000002",
      createdByUserId: "user_other",
    };
    taskFindManyMock.mockResolvedValue([
      {
        ...createTask(),
        workspaceTags: [
          { state: "MANUAL", label: seed },
          { state: "MANUAL", label: custom },
        ],
      },
    ]);
    const response = await createApp(COWORKER_AUTH_CONTEXT, null).request(
      "http://localhost/",
    );
    expect(response.status).toBe(200);
    expect((await response.json()).data[0].workspaceTags).toEqual([
      {
        id: seed.id,
        displayName: "Design",
        color: null,
        source: "manual",
        taskTopicId: "design",
      },
      {
        id: custom.id,
        displayName: "Design",
        color: null,
        customColor: "#127DA2",
        source: "manual",
      },
    ]);
  });

  it("returns task list items without links", async () => {
    taskFindManyMock.mockResolvedValue([createTask()]);
    taskCountMock.mockResolvedValue(1);

    const app = createApp();
    const response = await app.request("http://localhost/");

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: Array<Record<string, unknown>>;
    };
    expect(body.data).toHaveLength(1);
    expect(body.data[0]).not.toHaveProperty("links");
    expect(body.data[0]).not.toHaveProperty("events");
    expect(body.data[0]).not.toHaveProperty("jobs");
    expect(body.data[0]).toMatchObject({
      commentsCount: 0,
      jobsCount: 0,
      participants: [],
    });
  });

  it("sends each description as null with includeDescription=false (SOKD-496)", async () => {
    taskFindManyMock.mockResolvedValue([
      { ...createTask(), description: "A long runbook" },
    ]);
    taskCountMock.mockResolvedValue(1);

    const lean = await createApp().request(
      "http://localhost/?includeDescription=false",
    );
    const full = await createApp().request("http://localhost/");

    expect(lean.status).toBe(200);
    const leanBody = (await lean.json()) as {
      data: { description: unknown }[];
    };
    const fullBody = (await full.json()) as {
      data: { description: unknown }[];
    };
    expect(leanBody.data[0]?.description).toBeNull();
    expect(fullBody.data[0]?.description).toBe("A long runbook");
  });

  it("rejects an includeDescription that is not true or false", async () => {
    const response = await createApp().request(
      "http://localhost/?includeDescription=no",
    );

    expect(response.status).toBe(422);
    expect(taskFindManyMock).not.toHaveBeenCalled();
  });

  it("names open sub-tasks to people only", async () => {
    taskFindManyMock.mockResolvedValue([
      {
        ...createTask(),
        subtasks: [
          {
            id: "tsk_sub",
            number: 7,
            name: "Draft plan",
            status: TaskStatus.DRAFT,
          },
        ],
      },
    ]);
    taskCountMock.mockResolvedValue(1);
    const firstItem = async (auth: AuthenticationContext) => {
      const response = await createApp(auth).request("http://localhost/");
      const body = (await response.json()) as {
        data: Array<Record<string, unknown>>;
      };
      return body.data[0];
    };

    expect(await firstItem(USER_AUTH_CONTEXT)).toMatchObject({
      openSubtasks: [{ id: "tsk_sub", name: "Draft plan" }],
    });
    expect(await firstItem(DELEGATED_COWORKER_AUTH_CONTEXT)).not.toHaveProperty(
      "openSubtasks",
    );
    expect(await firstItem(ORCHESTRATOR_AUTH_CONTEXT)).not.toHaveProperty(
      "openSubtasks",
    );
  });

  it("dates statusSince by the latest status change, else by creation", async () => {
    taskFindManyMock.mockResolvedValue([
      {
        ...createTask(),
        id: "tsk_changed",
        events: [{ createdAt: new Date("2026-03-28T08:00:00.000Z") }],
      },
      createTask(),
    ]);
    taskCountMock.mockResolvedValue(2);

    const response = await createApp().request("http://localhost/");

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: Array<{ statusSince: string }>;
    };
    expect(body.data.map((task) => task.statusSince)).toEqual([
      "2026-03-28T08:00:00.000Z",
      "2026-03-25T10:00:00.000Z",
    ]);
  });

  it("keeps only Tasks whose status has not changed since statusBefore", async () => {
    const cutoff = new Date("2026-11-11T09:00:00.000Z");
    const response = await createApp().request(
      `http://localhost/?statusBefore=${cutoff.toISOString()}&status=READY`,
    );

    expect(response.status).toBe(200);
    const statusAge = {
      createdAt: { lt: cutoff },
      events: {
        none: { status: { not: null }, createdAt: { gte: cutoff } },
      },
    };
    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining(statusAge) }),
    );
    expect(taskCountMock).toHaveBeenCalledWith({
      where: expect.objectContaining(statusAge),
    });
  });

  it("rejects a statusBefore that is not a date-time", async () => {
    const response = await createApp().request(
      "http://localhost/?statusBefore=yesterday",
    );

    expect(response.status).toBe(422);
    expect(taskFindManyMock).not.toHaveBeenCalled();
  });

  it("rejects coworker requests that include DRAFT", async () => {
    const app = createApp(COWORKER_AUTH_CONTEXT, null);
    const response = await app.request("http://localhost/?status=DRAFT,READY");

    expect(response.status).toBe(400);
    expect(taskFindManyMock).not.toHaveBeenCalled();
    expect(taskCountMock).not.toHaveBeenCalled();
  });

  it("allows coworker requests that filter by QUEUED", async () => {
    const app = createApp(COWORKER_AUTH_CONTEXT, null);
    const response = await app.request("http://localhost/?status=QUEUED");

    expect(response.status).toBe(200);
    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          archivedAt: null,
          AND: [COWORKER_SIBLING_LIST_FILTER],
          status: {
            in: [TaskStatus.QUEUED],
          },
        },
      }),
    );
  });

  it("rejects coworker requests when tasks capability is unavailable", async () => {
    requireCoworkerCapabilityMock.mockRejectedValue(
      new HTTPException(403, {
        message: "Coworker is not allowed to use tasks",
      }),
    );

    const app = createApp(COWORKER_AUTH_CONTEXT, null);
    const response = await app.request("http://localhost/");

    expect(response.status).toBe(403);
    expect(taskFindManyMock).not.toHaveBeenCalled();
    expect(taskCountMock).not.toHaveBeenCalled();
  });

  it("uses delegated user and workspace for delegated coworker owned scope", async () => {
    const app = createApp(
      DELEGATED_COWORKER_AUTH_CONTEXT,
      DELEGATED_WORKSPACE_CONTEXT,
    );
    const response = await app.request("http://localhost/");

    expect(response.status).toBe(200);
    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: delegatedCoworkerListWhere({
          ownerId: "user_delegate",
        }),
      }),
    );
  });

  it("uses delegated workspace scope for delegated coworker workspace queries", async () => {
    const app = createApp(
      DELEGATED_COWORKER_AUTH_CONTEXT,
      DELEGATED_WORKSPACE_CONTEXT,
    );
    const response = await app.request(
      "http://localhost/?scope=workspace&assigneeId=cow_999",
    );

    expect(response.status).toBe(200);
    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: delegatedCoworkerListWhere({
          assigneeId: "cow_999",
        }),
      }),
    );
  });

  it("accepts deprecated coworkerId query as assigneeId filter", async () => {
    const app = createApp(
      DELEGATED_COWORKER_AUTH_CONTEXT,
      DELEGATED_WORKSPACE_CONTEXT,
    );
    const response = await app.request(
      "http://localhost/?scope=workspace&coworkerId=cow_legacy",
    );

    expect(response.status).toBe(200);
    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: delegatedCoworkerListWhere({
          assigneeId: "cow_legacy",
        }),
      }),
    );
  });

  it("filters tasks by status list only", async () => {
    const app = createApp();
    const response = await app.request(
      `http://localhost/?status=${TaskStatus.READY},${TaskStatus.CREDITS_TOPPED_UP}`,
    );

    expect(response.status).toBe(200);
    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: [TaskStatus.READY, TaskStatus.CREDITS_TOPPED_UP] },
        }),
      }),
    );
  });

  it("filters grant-pending tasks by status", async () => {
    const app = createApp();
    const response = await app.request(
      `http://localhost/?status=${TaskStatus.GRANT_PENDING}`,
    );

    expect(response.status).toBe(200);
    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: [TaskStatus.GRANT_PENDING] },
        }),
      }),
    );
  });
  it("omitted human visibility does not restrict to PUBLIC", async () => {
    const app = createApp();
    const response = await app.request("http://localhost/?scope=workspace");

    expect(response.status).toBe(200);
    const where = taskFindManyMock.mock.calls[0]?.[0]?.where;
    expect(where).toEqual(
      expect.objectContaining({
        archivedAt: null,
        workspaceId: "11111111-1111-7111-8111-111111111111",
        AND: [...HUMAN_TASK_VISIBILITY_AND],
      }),
    );
    expect(where).not.toHaveProperty("visibility");
  });

  it("does not default coworker lists to PUBLIC visibility", async () => {
    const app = createApp(COWORKER_AUTH_CONTEXT, null);
    const response = await app.request("http://localhost/");

    expect(response.status).toBe(200);
    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          archivedAt: null,
          AND: [COWORKER_SIBLING_LIST_FILTER],
        },
      }),
    );
  });

  it("does not default soko bot lists to PUBLIC visibility", async () => {
    const response = await createApp(ORCHESTRATOR_AUTH_CONTEXT).request(
      "http://localhost/",
    );

    expect(response.status).toBe(200);
    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          archivedAt: null,
          workspaceId: "11111111-1111-7111-8111-111111111111",
          assigneeSokoBotId: "33333333-3333-7333-8333-333333333333",
          status: { not: TaskStatus.DRAFT },
          AND: [...HUMAN_TASK_VISIBILITY_AND],
        },
      }),
    );
  });

  it("applies explicit visibility on coworker lists", async () => {
    const app = createApp(COWORKER_AUTH_CONTEXT, null);
    const response = await app.request("http://localhost/?visibility=PRIVATE");

    expect(response.status).toBe(200);
    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          archivedAt: null,
          visibility: TaskVisibility.PRIVATE,
          AND: [COWORKER_SIBLING_LIST_FILTER],
        },
      }),
    );
  });

  it("applies explicit visibility on soko bot lists", async () => {
    const response = await createApp(ORCHESTRATOR_AUTH_CONTEXT).request(
      "http://localhost/?visibility=PRIVATE",
    );

    expect(response.status).toBe(200);
    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          archivedAt: null,
          workspaceId: "11111111-1111-7111-8111-111111111111",
          assigneeSokoBotId: "33333333-3333-7333-8333-333333333333",
          status: { not: TaskStatus.DRAFT },
          visibility: TaskVisibility.PRIVATE,
          AND: [...HUMAN_TASK_VISIBILITY_AND],
        },
      }),
    );
  });

  it("filters to PRIVATE when visibility=PRIVATE is provided", async () => {
    const app = createApp();
    const response = await app.request(
      "http://localhost/?scope=workspace&visibility=PRIVATE",
    );

    expect(response.status).toBe(200);
    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          archivedAt: null,
          parentTaskId: null,
          workspaceId: "11111111-1111-7111-8111-111111111111",
          visibility: TaskVisibility.PRIVATE,
          AND: [...HUMAN_TASK_VISIBILITY_AND],
        },
      }),
    );
  });

  it("rejects invalid visibility query values", async () => {
    const app = createApp();
    const response = await app.request(
      "http://localhost/?visibility=NOT_A_VISIBILITY",
    );

    expect(response.status).toBe(422);
    expect(taskFindManyMock).not.toHaveBeenCalled();
  });

  it("sorts by priority, then most recently updated, with sort=priority", async () => {
    const response = await createApp().request(
      "http://localhost/?sort=priority",
    );

    expect(response.status).toBe(200);
    expect(taskFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ priority: "asc" }, { updatedAt: "desc" }, { id: "desc" }],
      }),
    );
  });

  it("returns the priority of each Task", async () => {
    taskFindManyMock.mockResolvedValue([
      { ...createTask(), priority: TaskPriority.HIGH },
    ]);
    taskCountMock.mockResolvedValue(1);

    const response = await createApp().request("http://localhost/");
    const body = await response.json();

    expect(body.data[0].priority).toBe(TaskPriority.HIGH);
  });

  it("returns the number and identifier of each Task", async () => {
    const projectId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
    taskFindManyMock.mockResolvedValue([
      {
        ...createTask(),
        projectId,
        project: {
          id: projectId,
          name: "Sokosumi",
          identifier: "SOK",
          logo: null,
        },
        number: 7,
      },
      { ...createTask(), id: "tsk_b" },
    ]);
    taskCountMock.mockResolvedValue(2);

    const response = await createApp().request("http://localhost/");
    const body = await response.json();

    expect(body.data[0]).toMatchObject({ number: 7, identifier: "SOK-7" });
    expect(body.data[1]).toMatchObject({ number: null, identifier: null });
  });

  it("selects only the project identifier fields for the list", async () => {
    taskFindManyMock.mockResolvedValue([createTask()]);
    await createApp().request("http://localhost/");

    expect(taskFindManyMock.mock.lastCall?.[0].include.project).toEqual({
      select: { id: true, name: true, identifier: true, logo: true },
    });
  });

  it("no longer sorts by the removed nextRunAt", async () => {
    const app = createApp();
    const response = await app.request("http://localhost/?sort=nextRunAt");

    expect(response.status).toBe(422);
    expect(taskFindManyMock).not.toHaveBeenCalled();
  });

  describe("scheduleId", () => {
    const SCHEDULE_ID = "01960001-0001-7001-8001-000000000042";

    it("lists the Tasks a Task Schedule created", async () => {
      const response = await createApp().request(
        `http://localhost/?scope=workspace&scheduleId=${SCHEDULE_ID}`,
      );

      expect(response.status).toBe(200);
      expect(taskFindManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            archivedAt: null,
            parentTaskId: null,
            workspaceId: "11111111-1111-7111-8111-111111111111",
            AND: [...HUMAN_TASK_VISIBILITY_AND],
            scheduleId: SCHEDULE_ID,
          },
        }),
      );
    });

    it("narrows coworker and Soko Bot lists the same way", async () => {
      await createApp(COWORKER_AUTH_CONTEXT, null).request(
        `http://localhost/?scheduleId=${SCHEDULE_ID}`,
      );
      await createApp(ORCHESTRATOR_AUTH_CONTEXT).request(
        `http://localhost/?scheduleId=${SCHEDULE_ID}`,
      );

      expect(taskFindManyMock).toHaveBeenCalledTimes(2);
      for (const [args] of taskFindManyMock.mock.calls) {
        expect(args.where).toMatchObject({ scheduleId: SCHEDULE_ID });
      }
    });

    it("lists them newest created first with sort=createdAt", async () => {
      const response = await createApp().request(
        `http://localhost/?scheduleId=${SCHEDULE_ID}&sort=createdAt`,
      );

      expect(response.status).toBe(200);
      expect(taskFindManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        }),
      );
    });

    it("rejects a scheduleId that is not a UUID", async () => {
      const response = await createApp().request(
        "http://localhost/?scheduleId=not-a-uuid",
      );

      expect(response.status).toBe(422);
      expect(taskFindManyMock).not.toHaveBeenCalled();
    });

    it("returns the scheduleId of each Task", async () => {
      taskFindManyMock.mockResolvedValue([
        { ...createTask(), scheduleId: SCHEDULE_ID },
        { ...createTask(), id: "tsk_b" },
      ]);
      taskCountMock.mockResolvedValue(2);

      const response = await createApp().request("http://localhost/");
      const body = (await response.json()) as {
        data: Array<{ scheduleId: string | null }>;
      };

      expect(body.data.map((task) => task.scheduleId)).toEqual([
        SCHEDULE_ID,
        null,
      ]);
    });
  });

  // Home's "My day": open Tasks the reader owns or is assigned, due by today.
  describe("my due Tasks", () => {
    it("matches Tasks the caller owns or is assigned with scope=mine", async () => {
      const response = await createApp().request(
        "http://localhost/?scope=mine",
      );

      expect(response.status).toBe(200);
      expect(taskFindManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            archivedAt: null,
            parentTaskId: null,
            workspaceId: "11111111-1111-7111-8111-111111111111",
            AND: [...HUMAN_TASK_VISIBILITY_AND],
            OR: [{ ownerId: "user_123" }, { assigneeUserId: "user_123" }],
          },
        }),
      );
    });

    it("keeps the delegated coworker access filter with scope=mine", async () => {
      const response = await createApp(
        DELEGATED_COWORKER_AUTH_CONTEXT,
        DELEGATED_WORKSPACE_CONTEXT,
      ).request("http://localhost/?scope=mine");

      expect(response.status).toBe(200);
      expect(taskFindManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: delegatedCoworkerListWhere({
            OR: [
              { ownerId: "user_delegate" },
              { assigneeUserId: "user_delegate" },
            ],
          }),
        }),
      );
    });

    it("filters to Tasks due on or before dueOnTo, earliest first", async () => {
      const response = await createApp().request(
        "http://localhost/?scope=mine&dueOnTo=2026-11-10&sort=dueOn&status=READY,FAILED&limit=5",
      );

      expect(response.status).toBe(200);
      expect(taskFindManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            archivedAt: null,
            parentTaskId: null,
            workspaceId: "11111111-1111-7111-8111-111111111111",
            AND: [...HUMAN_TASK_VISIBILITY_AND],
            OR: [{ ownerId: "user_123" }, { assigneeUserId: "user_123" }],
            dueOn: { lte: new Date("2026-11-10T00:00:00.000Z") },
            status: { in: [TaskStatus.READY, TaskStatus.FAILED] },
          },
          orderBy: [{ dueOn: "asc" }, { id: "asc" }],
          take: 6,
        }),
      );
      // The count uses the same filter, so a cut-off list knows its total.
      expect(taskCountMock).toHaveBeenCalledWith({
        where: expect.objectContaining({
          dueOn: { lte: new Date("2026-11-10T00:00:00.000Z") },
        }),
      });
    });

    it("continues the due list from a cursor with the same filter", async () => {
      const response = await createApp().request(
        "http://localhost/?scope=mine&dueOnTo=2026-11-10&sort=dueOn&limit=5&cursor=tsk_e",
      );

      expect(response.status).toBe(200);
      expect(taskFindManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            OR: [{ ownerId: "user_123" }, { assigneeUserId: "user_123" }],
            dueOn: { lte: new Date("2026-11-10T00:00:00.000Z") },
          }),
          cursor: { id: "tsk_e" },
          skip: 1,
          orderBy: [{ dueOn: "asc" }, { id: "asc" }],
        }),
      );
    });

    it("rejects a dueOnTo that is not a calendar day", async () => {
      const response = await createApp().request(
        "http://localhost/?dueOnTo=2026-02-30",
      );

      expect(response.status).toBe(422);
      expect(taskFindManyMock).not.toHaveBeenCalled();
    });
  });
});
