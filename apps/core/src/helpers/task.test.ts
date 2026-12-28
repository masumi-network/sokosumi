import {
  Channel,
  GrantResumeStatus,
  TaskPriority,
  TaskStatus,
} from "@sokosumi/database";
import { convertCreditsToCents } from "@sokosumi/utils";
import { describe, expect, it } from "vitest";
import type { AuthenticationContext } from "@/middleware/auth";
import { taskStatusSchema } from "@/schemas/domain-enums.schema";
import { taskSchema } from "@/schemas/task.schema";
import type { TaskListItemWithIncludes, TaskWithIncludes } from "@/types/task";

import {
  mapTask,
  mapTaskEvent,
  mapTaskEventActor,
  mapTaskFile,
  mapTaskListItem,
  validateQueuedRequiresRunAt,
  validateStatusTransition,
  validateTaskAssigneeAssignment,
} from "./task";

const TEST_USER_AUTH: AuthenticationContext = {
  actor: "user",
  userId: "user_123",
  organizationId: null,
  role: "user",
};

const defaultTaskUser = {
  id: "user_123",
  name: "Test User",
  image: null,
};

const defaultTaskCoworker = {
  id: "cow_123",
  name: "Test Coworker",
  image: null,
  slug: "test-coworker",
};

const defaultNestedJobUserOrg = {
  ownerId: "user_123",
  owner: defaultTaskUser,
  // Deprecated aliases kept for dual-emit fixture coverage.
  userId: "user_123",
  user: defaultTaskUser,
  organization: null as { id: string; name: string; slug: string } | null,
};

describe("validateStatusTransition", () => {
  it.each(taskStatusSchema.options)(
    "rejects %s to CREATED, which is only the first event",
    (from) => {
      expect(() => validateStatusTransition(from, TaskStatus.CREATED)).toThrow(
        "CREATED is reserved",
      );
    },
  );

  it("rejects same-status transition", () => {
    expect(() => {
      validateStatusTransition(TaskStatus.RUNNING, TaskStatus.RUNNING);
    }).toThrow("Invalid status transition: same status");
  });

  it.each([
    [TaskStatus.DRAFT, TaskStatus.READY],
    [TaskStatus.READY, TaskStatus.RUNNING],
    [TaskStatus.RUNNING, TaskStatus.COMPLETED],
    [TaskStatus.COMPLETED, TaskStatus.READY],
    [TaskStatus.COMPLETED, TaskStatus.RUNNING],
    [TaskStatus.CANCELED, TaskStatus.READY],
    [TaskStatus.CANCELED, TaskStatus.RUNNING],
    [TaskStatus.FAILED, TaskStatus.READY],
    [TaskStatus.QUEUED, TaskStatus.COMPLETED],
    [TaskStatus.READY, TaskStatus.OUT_OF_CREDITS],
    [TaskStatus.OUT_OF_CREDITS, TaskStatus.CREDITS_TOPPED_UP],
    [TaskStatus.INPUT_REQUIRED, TaskStatus.RUNNING],
    [TaskStatus.DRAFT, TaskStatus.QUEUED],
  ])("allows free transition %s → %s", (from, to) => {
    expect(() => validateStatusTransition(from, to)).not.toThrow();
  });
});

describe("validateTaskAssigneeAssignment", () => {
  it("allows DRAFT tasks without a coworker", () => {
    expect(() =>
      validateTaskAssigneeAssignment({
        status: TaskStatus.DRAFT,
        assigneeId: null,
      }),
    ).not.toThrow();
  });

  it("allows CANCELED tasks without a coworker", () => {
    expect(() =>
      validateTaskAssigneeAssignment({
        status: TaskStatus.CANCELED,
        assigneeId: null,
      }),
    ).not.toThrow();
  });

  it("allows non-DRAFT tasks with a coworker", () => {
    expect(() =>
      validateTaskAssigneeAssignment({
        status: TaskStatus.READY,
        assigneeId: "cow_123",
      }),
    ).not.toThrow();
  });

  it("allows QUEUED tasks with a coworker", () => {
    expect(() =>
      validateTaskAssigneeAssignment({
        status: TaskStatus.QUEUED,
        assigneeId: "cow_123",
      }),
    ).not.toThrow();
  });

  it("rejects QUEUED without a Run at", () => {
    expect(() =>
      validateQueuedRequiresRunAt({ status: TaskStatus.QUEUED, runAt: null }),
    ).toThrow("Set a Run at on the task to move it to Queued");
  });

  it("allows QUEUED when the Task has a Run at", () => {
    expect(() =>
      validateQueuedRequiresRunAt({
        status: TaskStatus.QUEUED,
        runAt: new Date("2099-01-01T09:00:00.000Z"),
      }),
    ).not.toThrow();
  });

  it("ignores non-QUEUED statuses for the Run at guard", () => {
    expect(() =>
      validateQueuedRequiresRunAt({ status: TaskStatus.READY, runAt: null }),
    ).not.toThrow();
  });

  it("allows READY tasks unset (SOK-868)", () => {
    expect(() =>
      validateTaskAssigneeAssignment({
        status: TaskStatus.READY,
        assigneeId: null,
        assigneeUserId: null,
      }),
    ).not.toThrow();
  });

  it("rejects QUEUED tasks without an agent assignee", () => {
    expect(() =>
      validateTaskAssigneeAssignment({
        status: TaskStatus.QUEUED,
        assigneeId: null,
      }),
    ).toThrow();
  });

  it("rejects QUEUED tasks with only a human assignee", () => {
    expect(() =>
      validateTaskAssigneeAssignment({
        status: TaskStatus.QUEUED,
        assigneeId: null,
        assigneeUserId: "user_123",
      }),
    ).toThrow();
  });

  it("rejects more than one assignee", () => {
    expect(() =>
      validateTaskAssigneeAssignment({
        status: TaskStatus.READY,
        assigneeId: "cow_123",
        assigneeUserId: "user_123",
      }),
    ).toThrow();
  });

  it("allows non-DRAFT tasks with empty assigneeId at invariant layer", () => {
    expect(() =>
      validateTaskAssigneeAssignment({
        status: TaskStatus.READY,
        assigneeId: "   ",
      }),
    ).not.toThrow();
  });
});

function buildTaskEventFixture(
  overrides: Record<string, unknown> = {},
): Parameters<typeof mapTaskEvent>[0] {
  return {
    id: "evt_123",
    taskId: "tsk_123",
    createdAt: new Date("2025-01-01T00:00:00.000Z"),
    updatedAt: new Date("2025-01-01T00:00:00.000Z"),
    status: TaskStatus.RUNNING,
    comment: null,
    agentName: null,
    authenticationUrl: null,
    channel: Channel.SOKOSUMI,
    userId: null,
    coworkerId: null,
    sokoBotId: null,
    network: null,
    idempotencyKey: null,
    idempotencyRequestHash: null,
    cents: null,
    user: null,
    coworker: null,
    sokoBot: null,
    ...overrides,
  };
}

describe("mapTaskEventActor", () => {
  it("maps a user actor", () => {
    const event = buildTaskEventFixture({
      userId: "user_123",
      user: defaultTaskUser,
    });

    expect(mapTaskEventActor(event)).toEqual({
      type: "user",
      id: "user_123",
      user: defaultTaskUser,
    });
  });

  it("maps a coworker actor", () => {
    const event = buildTaskEventFixture({
      coworkerId: "cow_123",
      coworker: defaultTaskCoworker,
    });

    expect(mapTaskEventActor(event)).toEqual({
      type: "coworker",
      id: "cow_123",
      coworker: defaultTaskCoworker,
    });
  });

  it("maps a soko bot actor", () => {
    const sokoBot = {
      id: "01960001-0001-7001-8001-000000000099",
      name: "Hermes",
      avatarSeed: "orb:jewel-sky:user_123",
      userId: defaultTaskUser.id,
      user: defaultTaskUser,
    };
    const event = buildTaskEventFixture({
      sokoBotId: sokoBot.id,
      sokoBot: sokoBot,
    });

    expect(mapTaskEventActor(event)).toEqual({
      type: "sokoBot",
      id: sokoBot.id,
      sokoBot: {
        id: sokoBot.id,
        name: sokoBot.name,
        avatarSeed: sokoBot.avatarSeed,
        owner: defaultTaskUser,
      },
    });
  });

  it("returns null when no actor FK is set", () => {
    expect(mapTaskEventActor(buildTaskEventFixture())).toBeNull();
  });

  it("prefers coworker over user for legacy multi-FK rows", () => {
    expect(
      mapTaskEventActor(
        buildTaskEventFixture({
          userId: "user_123",
          user: defaultTaskUser,
          coworkerId: "cow_123",
          coworker: defaultTaskCoworker,
        }),
      ),
    ).toEqual({
      type: "coworker",
      id: "cow_123",
      coworker: defaultTaskCoworker,
    });
  });

  it("prefers soko bot over user for legacy multi-FK rows", () => {
    const sokoBot = {
      id: "01960001-0001-7001-8001-000000000099",
      name: "Hermes",
      avatarSeed: null,
      userId: defaultTaskUser.id,
      user: defaultTaskUser,
    };

    expect(
      mapTaskEventActor(
        buildTaskEventFixture({
          userId: "user_123",
          user: defaultTaskUser,
          sokoBotId: sokoBot.id,
          sokoBot: sokoBot,
        }),
      ),
    ).toEqual({
      type: "sokoBot",
      id: sokoBot.id,
      sokoBot: {
        id: sokoBot.id,
        name: sokoBot.name,
        avatarSeed: sokoBot.avatarSeed,
        owner: defaultTaskUser,
      },
    });
  });

  it("prefers soko bot over coworker for legacy multi-FK rows", () => {
    const sokoBot = {
      id: "01960001-0001-7001-8001-000000000099",
      name: "Hermes",
      avatarSeed: null,
      userId: defaultTaskUser.id,
      user: defaultTaskUser,
    };

    expect(
      mapTaskEventActor(
        buildTaskEventFixture({
          coworkerId: "cow_123",
          coworker: defaultTaskCoworker,
          sokoBotId: sokoBot.id,
          sokoBot: sokoBot,
        }),
      ),
    ).toEqual({
      type: "sokoBot",
      id: sokoBot.id,
      sokoBot: {
        id: sokoBot.id,
        name: sokoBot.name,
        avatarSeed: sokoBot.avatarSeed,
        owner: defaultTaskUser,
      },
    });
  });

  it("throws when a single actor FK is set without the loaded relation", () => {
    expect(() =>
      mapTaskEventActor(
        buildTaskEventFixture({
          userId: "user_123",
          user: null,
        }),
      ),
    ).toThrow(/user relation must be loaded/);
  });
});

describe("mapTaskEvent", () => {
  it("includes nested actor and deprecated flat aliases", () => {
    const event = buildTaskEventFixture({
      userId: "user_123",
      user: defaultTaskUser,
    });

    expect(mapTaskEvent(event)).toMatchObject({
      actor: {
        type: "user",
        id: "user_123",
        user: defaultTaskUser,
      },
      userId: "user_123",
      user: defaultTaskUser,
    });
  });

  it("exposes actor null without flat aliases when no actor FK is set", () => {
    expect(mapTaskEvent(buildTaskEventFixture())).toMatchObject({
      actor: null,
    });
    expect(mapTaskEvent(buildTaskEventFixture())).not.toHaveProperty("user");
    expect(mapTaskEvent(buildTaskEventFixture())).not.toHaveProperty(
      "coworker",
    );
    expect(mapTaskEvent(buildTaskEventFixture())).not.toHaveProperty("sokoBot");
  });

  it("keeps all flat FKs but only preferred summary on legacy multi-FK rows", () => {
    const mapped = mapTaskEvent(
      buildTaskEventFixture({
        userId: "user_123",
        user: defaultTaskUser,
        coworkerId: "cow_123",
        coworker: defaultTaskCoworker,
      }),
    );

    expect(mapped).toMatchObject({
      actor: {
        type: "coworker",
        id: "cow_123",
        coworker: defaultTaskCoworker,
      },
      userId: "user_123",
      coworkerId: "cow_123",
      coworker: defaultTaskCoworker,
    });
    expect(mapped).not.toHaveProperty("user");
    expect(mapped).not.toHaveProperty("sokoBot");
  });

  it("answers the linked debit's id and no charge key", () => {
    const mapped = mapTaskEvent(
      buildTaskEventFixture({
        transactionId: "txn_column",
        network: "mainnet",
        charge: { transactionId: "txn_link" },
      }),
    );
    expect(mapped.transactionId).toBe("txn_link");
    expect(mapped).not.toHaveProperty("charge");
  });

  it("answers no charge for a column without a link", () => {
    const mapped = mapTaskEvent(
      buildTaskEventFixture({ transactionId: "txn_old", charge: null }),
    );
    expect(mapped.transactionId).toBeNull();
  });
});

describe("mapTask", () => {
  it("preserves the raw share relation for schema parsing to shape later", () => {
    const share = {
      id: "share_123",
      token: "public-share-token",
      allowSearchIndexing: true,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      jobId: null,
      taskId: "tsk_123",
    };
    const task = {
      id: "tsk_123",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      ownerId: "user_123",
      organizationId: null,
      projectId: null,
      project: null,
      owner: defaultTaskUser,
      organization: null,
      assigneeId: "cow_123",
      assignee: defaultTaskCoworker,
      creatorUserId: "user_123",
      creatorUser: defaultTaskUser,
      creatorCoworkerId: null,
      creatorCoworker: null,
      creatorSokoBotId: null,
      creatorSokoBot: null,
      name: "Task with share",
      description: null,
      status: TaskStatus.READY,
      share,
      jobs: [],
      files: [],
      linksFrom: [],
      linksTo: [],
      events: [],
      workspace: {
        id: "11111111-1111-7111-8111-111111111111",
        organizationId: null,
        organization: null,
      },
    } as unknown as TaskWithIncludes;

    const result = mapTask(task, TEST_USER_AUTH);

    expect(result.share).toEqual(share);
  });

  it("shows a full audit's request line only to the assigned Coworker", () => {
    const description =
      'Full SEO audit of 2 selected pages:\n\nseo_audit: {"version":1}';
    const task = {
      id: "tsk_123",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      ownerId: "user_123",
      organizationId: null,
      projectId: null,
      project: null,
      owner: defaultTaskUser,
      organization: null,
      assigneeId: "cow_123",
      assignee: defaultTaskCoworker,
      creatorUserId: "user_123",
      creatorUser: defaultTaskUser,
      creatorCoworkerId: null,
      creatorCoworker: null,
      creatorSokoBotId: null,
      creatorSokoBot: null,
      name: "Full SEO audit",
      description,
      status: TaskStatus.READY,
      share: null,
      jobs: [],
      files: [],
      linksFrom: [],
      linksTo: [],
      events: [],
      workspace: {
        id: "11111111-1111-7111-8111-111111111111",
        organizationId: null,
        organization: null,
      },
    } as unknown as TaskWithIncludes;

    expect(mapTask(task, TEST_USER_AUTH).description).toBe(
      "Full SEO audit of 2 selected pages:",
    );
    expect(
      mapTask(task, {
        actor: "coworker",
        coworkerId: "cow_123",
        vendorId: "vendor_123",
      } as AuthenticationContext).description,
    ).toBe(description);
    expect(
      mapTask(task, {
        actor: "coworker",
        coworkerId: "cow_other",
        vendorId: "vendor_other",
      } as AuthenticationContext).description,
    ).toBe("Full SEO audit of 2 selected pages:");
  });

  it("shows a focused SEO check's seo_job line only to the assigned Coworker", () => {
    const description =
      'SEO page check of 1 selected page:\n\nseo_job: {"version":1,"kind":"page_check"}';
    const task = {
      id: "tsk_seo_job",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      ownerId: "user_123",
      organizationId: null,
      projectId: null,
      project: null,
      owner: defaultTaskUser,
      organization: null,
      assigneeId: "cow_123",
      assignee: defaultTaskCoworker,
      creatorUserId: "user_123",
      creatorUser: defaultTaskUser,
      creatorCoworkerId: null,
      creatorCoworker: null,
      creatorSokoBotId: null,
      creatorSokoBot: null,
      name: "SEO page check",
      description,
      status: TaskStatus.READY,
      share: null,
      jobs: [],
      files: [],
      linksFrom: [],
      linksTo: [],
      events: [],
      workspace: {
        id: "11111111-1111-7111-8111-111111111111",
        organizationId: null,
        organization: null,
      },
    } as unknown as TaskWithIncludes;

    expect(mapTask(task, TEST_USER_AUTH).description).toBe(
      "SEO page check of 1 selected page:",
    );
    expect(
      mapTask(task, {
        actor: "coworker",
        coworkerId: "cow_123",
        vendorId: "vendor_123",
      } as AuthenticationContext).description,
    ).toBe(description);
    expect(
      mapTask(task, {
        actor: "coworker",
        coworkerId: "cow_other",
        vendorId: "vendor_other",
      } as AuthenticationContext).description,
    ).toBe("SEO page check of 1 selected page:");
  });

  it("returns the Owner of a Task a Coworker made for them", () => {
    const task = {
      id: "tsk_made_for",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      ownerId: "user_123",
      organizationId: null,
      projectId: null,
      project: null,
      owner: defaultTaskUser,
      organization: null,
      assigneeId: "cow_123",
      assignee: defaultTaskCoworker,
      creatorUserId: null,
      creatorUser: null,
      creatorCoworkerId: "cow_123",
      creatorCoworker: defaultTaskCoworker,
      creatorSokoBotId: null,
      creatorSokoBot: null,
      name: "Made by a Coworker",
      description: null,
      status: TaskStatus.READY,
      share: null,
      jobs: [],
      files: [],
      linksFrom: [],
      linksTo: [],
      events: [],
      workspace: {
        id: "11111111-1111-7111-8111-111111111111",
        organizationId: null,
        organization: null,
      },
    } as unknown as TaskWithIncludes;

    expect(mapTask(task, TEST_USER_AUTH)).toMatchObject({
      ownerId: "user_123",
      creator: { type: "coworker", id: "cow_123" },
    });
    expect(
      mapTaskListItem(
        {
          ...task,
          _count: { jobs: 0, events: 0 },
        } as unknown as TaskListItemWithIncludes,
        TEST_USER_AUTH,
      ),
    ).toMatchObject({
      ownerId: "user_123",
      creator: { type: "coworker", id: "cow_123" },
    });
  });

  it("returns a null Owner and Creator once the person who made a public Task is deleted", () => {
    const task = {
      id: "tsk_without_owner",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      ownerId: null,
      organizationId: null,
      projectId: null,
      project: null,
      owner: null,
      organization: null,
      assigneeId: "cow_123",
      assignee: defaultTaskCoworker,
      creatorUserId: null,
      creatorUser: null,
      creatorCoworkerId: null,
      creatorCoworker: null,
      creatorSokoBotId: null,
      creatorSokoBot: null,
      name: "Left behind",
      description: null,
      status: TaskStatus.COMPLETED,
      share: null,
      jobs: [],
      files: [],
      linksFrom: [],
      linksTo: [],
      events: [],
      workspace: {
        id: "11111111-1111-7111-8111-111111111111",
        organizationId: null,
        organization: null,
      },
    } as unknown as TaskWithIncludes;

    // The response schema accepts the null Owner and Creator it documents.
    const mapped = taskSchema
      .pick({
        ownerId: true,
        owner: true,
        userId: true,
        user: true,
        creator: true,
      })
      .parse(mapTask(task, TEST_USER_AUTH));

    expect(mapped).toEqual({
      ownerId: null,
      owner: null,
      userId: null,
      user: null,
      creator: null,
    });
  });

  it("exposes the stored priority", () => {
    const task = {
      id: "tsk_priority",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      ownerId: "user_123",
      organizationId: null,
      projectId: null,
      project: null,
      owner: defaultTaskUser,
      organization: null,
      assigneeId: "cow_123",
      assignee: defaultTaskCoworker,
      creatorUserId: "user_123",
      creatorUser: defaultTaskUser,
      creatorCoworkerId: null,
      creatorCoworker: null,
      creatorSokoBotId: null,
      creatorSokoBot: null,
      name: "Prioritised",
      description: null,
      status: TaskStatus.READY,
      priority: TaskPriority.URGENT,
      share: null,
      jobs: [],
      files: [],
      linksFrom: [],
      linksTo: [],
      events: [],
      workspace: {
        id: "11111111-1111-7111-8111-111111111111",
        organizationId: null,
        organization: null,
      },
    } as unknown as TaskWithIncludes;

    expect(mapTask(task, TEST_USER_AUTH).priority).toBe(TaskPriority.URGENT);
  });

  it("exposes the stored due day as YYYY-MM-DD, or null", () => {
    const task = {
      id: "tsk_due",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      ownerId: "user_123",
      organizationId: null,
      projectId: null,
      project: null,
      owner: defaultTaskUser,
      organization: null,
      assigneeId: null,
      assignee: null,
      creatorUserId: "user_123",
      creatorUser: defaultTaskUser,
      creatorCoworkerId: null,
      creatorCoworker: null,
      creatorSokoBotId: null,
      creatorSokoBot: null,
      name: "Due soon",
      description: null,
      status: TaskStatus.DRAFT,
      priority: TaskPriority.NONE,
      dueOn: new Date("2026-11-20T00:00:00.000Z"),
      share: null,
      jobs: [],
      files: [],
      linksFrom: [],
      linksTo: [],
      events: [],
      workspace: {
        id: "11111111-1111-7111-8111-111111111111",
        organizationId: null,
        organization: null,
      },
    } as unknown as TaskWithIncludes;

    expect(mapTask(task, TEST_USER_AUTH).dueOn).toBe("2026-11-20");
    expect(mapTask({ ...task, dueOn: null }, TEST_USER_AUTH).dueOn).toBeNull();
  });

  it("builds the identifier from the project prefix and the task number", () => {
    const projectId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
    const base = {
      id: "tsk_numbered",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      ownerId: "user_123",
      organizationId: null,
      owner: defaultTaskUser,
      organization: null,
      assigneeId: "cow_123",
      assignee: defaultTaskCoworker,
      creatorUserId: "user_123",
      creatorUser: defaultTaskUser,
      creatorCoworkerId: null,
      creatorCoworker: null,
      creatorSokoBotId: null,
      creatorSokoBot: null,
      name: "Numbered",
      description: null,
      status: TaskStatus.READY,
      share: null,
      jobs: [],
      files: [],
      linksFrom: [],
      linksTo: [],
      events: [],
      workspace: {
        id: "11111111-1111-7111-8111-111111111111",
        organizationId: null,
        organization: null,
      },
    };
    const inProject = {
      ...base,
      projectId,
      project: {
        id: projectId,
        name: "Sokosumi",
        identifier: "SOK",
        logo: null,
      },
      number: 123,
    } as unknown as TaskWithIncludes;
    const loose = {
      ...base,
      projectId: null,
      project: null,
      number: null,
    } as unknown as TaskWithIncludes;

    expect(mapTask(inProject, TEST_USER_AUTH)).toMatchObject({
      number: 123,
      identifier: "SOK-123",
    });
    expect(mapTask(loose, TEST_USER_AUTH)).toMatchObject({
      number: null,
      identifier: null,
    });
  });

  it("exposes grant fields only while status is GRANT_PENDING", () => {
    const grantId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
    const parkedTask = {
      id: "tsk_parked",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      ownerId: "user_123",
      organizationId: null,
      projectId: null,
      project: null,
      owner: defaultTaskUser,
      organization: null,
      assigneeId: "cow_123",
      assignee: defaultTaskCoworker,
      creatorUserId: "user_123",
      creatorUser: defaultTaskUser,
      creatorCoworkerId: null,
      creatorCoworker: null,
      creatorSokoBotId: null,
      creatorSokoBot: null,
      name: "Parked task",
      description: null,
      status: TaskStatus.GRANT_PENDING,
      grantResumeStatus: GrantResumeStatus.READY,
      pendingVendorGrantId: grantId,
      share: null,
      jobs: [],
      files: [],
      linksFrom: [],
      linksTo: [],
      events: [],
      workspace: {
        id: "11111111-1111-7111-8111-111111111111",
        organizationId: null,
        organization: null,
      },
    } as unknown as TaskWithIncludes;

    const readyTask = {
      ...parkedTask,
      id: "tsk_ready",
      status: TaskStatus.READY,
      grantResumeStatus: GrantResumeStatus.READY,
      pendingVendorGrantId: grantId,
    } as unknown as TaskWithIncludes;

    expect(mapTask(parkedTask, TEST_USER_AUTH)).toMatchObject({
      status: TaskStatus.GRANT_PENDING,
      grantResumeStatus: GrantResumeStatus.READY,
      pendingVendorGrantId: grantId,
    });
    expect(mapTask(readyTask, TEST_USER_AUTH)).toMatchObject({
      status: TaskStatus.READY,
      grantResumeStatus: null,
      pendingVendorGrantId: null,
    });
  });

  it("maps a soko bot assignee from assigneeSokoBotId", () => {
    const assigneeSokoBot = {
      id: "01960001-0001-7001-8001-000000000099",
      name: "Soko Bot",
      avatarSeed: null,
      avatarImageUrl: null,
      userId: defaultTaskUser.id,
      user: defaultTaskUser,
    };
    const task = {
      id: "tsk_pa_assignee",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      ownerId: "user_123",
      organizationId: null,
      projectId: null,
      project: null,
      owner: defaultTaskUser,
      organization: null,
      assigneeId: null,
      assignee: null,
      assigneeSokoBotId: assigneeSokoBot.id,
      assigneeSokoBot,
      creatorUserId: "user_123",
      creatorUser: defaultTaskUser,
      creatorCoworkerId: null,
      creatorCoworker: null,
      creatorSokoBotId: null,
      creatorSokoBot: null,
      name: "PA assigned task",
      description: null,
      status: TaskStatus.READY,
      share: null,
      jobs: [],
      files: [],
      linksFrom: [],
      linksTo: [],
      events: [],
      workspace: {
        id: "11111111-1111-7111-8111-111111111111",
        organizationId: null,
        organization: null,
      },
    } as unknown as TaskWithIncludes;

    expect(mapTask(task, TEST_USER_AUTH)).toMatchObject({
      assigneeId: null,
      assigneeSokoBotId: assigneeSokoBot.id,
      coworkerId: null,
      coworker: null,
      assignee: {
        type: "sokoBot",
        id: assigneeSokoBot.id,
        sokoBot: {
          id: assigneeSokoBot.id,
          name: assigneeSokoBot.name,
          avatarSeed: null,
          avatarImageUrl: null,
          owner: defaultTaskUser,
        },
      },
    });
  });

  it("maps nested creator and deprecated owner/assignee/soko bot aliases", () => {
    const creatorSokoBot = {
      id: "01960001-0001-7001-8001-000000000099",
      name: "Hermes",
      avatarSeed: null,
      userId: defaultTaskUser.id,
      user: defaultTaskUser,
    };
    const task = {
      id: "tsk_alias",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      ownerId: "user_123",
      organizationId: null,
      projectId: null,
      project: null,
      owner: defaultTaskUser,
      organization: null,
      assigneeId: "cow_123",
      assignee: defaultTaskCoworker,
      creatorUserId: null,
      creatorUser: null,
      creatorCoworkerId: null,
      creatorCoworker: null,
      creatorSokoBotId: creatorSokoBot.id,
      creatorSokoBot,
      name: "Alias task",
      description: null,
      status: TaskStatus.READY,
      share: null,
      jobs: [],
      files: [],
      linksFrom: [],
      linksTo: [],
      events: [],
      workspace: {
        id: "11111111-1111-7111-8111-111111111111",
        organizationId: null,
        organization: null,
      },
    } as unknown as TaskWithIncludes;

    const mappedSokoBot = {
      id: creatorSokoBot.id,
      name: creatorSokoBot.name,
      avatarSeed: creatorSokoBot.avatarSeed,
      owner: defaultTaskUser,
    };

    expect(mapTask(task, TEST_USER_AUTH)).toMatchObject({
      ownerId: "user_123",
      userId: "user_123",
      user: defaultTaskUser,
      assigneeId: "cow_123",
      coworkerId: "cow_123",
      coworker: defaultTaskCoworker,
      creator: {
        type: "sokoBot",
        id: creatorSokoBot.id,
        sokoBot: mappedSokoBot,
      },
      sokoBotId: creatorSokoBot.id,
      sokoBot: mappedSokoBot,
    });
  });

  it("serializes nested job workspaces", () => {
    const task = {
      id: "tsk_123",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      ownerId: "user_123",
      organizationId: null,
      projectId: null,
      project: null,
      owner: defaultTaskUser,
      organization: null,
      assigneeId: "cow_123",
      assignee: defaultTaskCoworker,
      creatorUserId: "user_123",
      creatorUser: defaultTaskUser,
      creatorCoworkerId: null,
      creatorCoworker: null,
      creatorSokoBotId: null,
      creatorSokoBot: null,
      name: "Task with job",
      description: null,
      status: TaskStatus.READY,
      share: null,
      linksFrom: [],
      linksTo: [],
      files: [],
      events: [],
      workspace: {
        id: "11111111-1111-7111-8111-111111111111",
        organizationId: null,
        organization: null,
      },
      jobs: [
        {
          id: "job_123",
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
          updatedAt: new Date("2026-01-01T00:00:00.000Z"),
          agentId: "agent_123",
          organizationId: null,
          taskId: "tsk_123",
          name: "Job",
          jobType: "FREE",
          completedAt: null,
          result: null,
          resultHash: null,
          workspace: {
            id: "22222222-2222-7222-8222-222222222222",
            organizationId: "org_123",
            organization: {
              id: "org_123",
              name: "Workspace Org",
              slug: "workspace-org",
            },
          },
          purchase: null,
          charge: null,
          events: [],
          ...defaultNestedJobUserOrg,
        },
      ],
    } as unknown as TaskWithIncludes;

    const result = mapTask(task, TEST_USER_AUTH);

    expect(result.jobs[0]?.workspace).toEqual({
      id: "22222222-2222-7222-8222-222222222222",
      organizationId: "org_123",
      organization: {
        id: "org_123",
        name: "Workspace Org",
        slug: "workspace-org",
      },
    });
  });

  it("aggregates credits from multiple charged events (historical rows)", () => {
    const task = {
      id: "tsk_123",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      ownerId: "user_123",
      organizationId: null,
      projectId: null,
      project: null,
      owner: defaultTaskUser,
      organization: null,
      assigneeId: "cow_123",
      assignee: defaultTaskCoworker,
      creatorUserId: "user_123",
      creatorUser: defaultTaskUser,
      creatorCoworkerId: null,
      creatorCoworker: null,
      creatorSokoBotId: null,
      creatorSokoBot: null,
      name: "Task with retries",
      description: null,
      status: TaskStatus.COMPLETED,
      share: null,
      jobs: [],
      files: [],
      linksFrom: [],
      linksTo: [],
      workspace: {
        id: "11111111-1111-7111-8111-111111111111",
        organizationId: null,
        organization: null,
      },
      events: [
        {
          id: "evt_cancel",
          taskId: "tsk_123",
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
          updatedAt: new Date("2026-01-01T00:00:00.000Z"),
          status: TaskStatus.CANCELED,
          comment: null,
          authenticationUrl: null,
          channel: Channel.SOKOSUMI,
          userId: null,
          coworkerId: "cow_123",
          transactionId: "txn_cancel",
          network: null,
          cents: convertCreditsToCents(2),
          user: null,
          coworker: defaultTaskCoworker,
          charge: {
            transactionId: "txn_cancel",
            transaction: {
              amount: convertCreditsToCents(2) * -1n,
            },
          },
        },
        {
          id: "evt_ready",
          taskId: "tsk_123",
          createdAt: new Date("2026-01-01T00:01:00.000Z"),
          updatedAt: new Date("2026-01-01T00:01:00.000Z"),
          status: TaskStatus.READY,
          comment: null,
          authenticationUrl: null,
          channel: Channel.SOKOSUMI,
          userId: "user_123",
          coworkerId: null,
          transactionId: null,
          network: null,
          cents: null,
          charge: null,
          user: defaultTaskUser,
        },
        {
          id: "evt_complete",
          taskId: "tsk_123",
          createdAt: new Date("2026-01-01T00:02:00.000Z"),
          updatedAt: new Date("2026-01-01T00:02:00.000Z"),
          status: TaskStatus.COMPLETED,
          comment: null,
          authenticationUrl: null,
          channel: Channel.SOKOSUMI,
          userId: null,
          coworkerId: "cow_123",
          transactionId: "txn_complete",
          network: null,
          cents: convertCreditsToCents(3),
          coworker: defaultTaskCoworker,
          charge: {
            transactionId: "txn_complete",
            transaction: {
              amount: convertCreditsToCents(3) * -1n,
            },
          },
          user: null,
        },
      ],
    } as unknown as TaskWithIncludes;

    const result = mapTask(task, TEST_USER_AUTH);

    expect(result.credits).toBe(5);
    expect(result.events).toHaveLength(3);
    expect(result.events[0]?.credits).toBe(2);
    expect(result.events[1]?.credits).toBeNull();
    expect(result.events[2]?.credits).toBe(3);
  });

  it("excludes CREDITS_TOPPED_UP event credits from task total", () => {
    const task = {
      id: "tsk_123",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      ownerId: "user_123",
      organizationId: null,
      projectId: null,
      project: null,
      owner: defaultTaskUser,
      organization: null,
      assigneeId: "cow_123",
      assignee: defaultTaskCoworker,
      creatorUserId: "user_123",
      creatorUser: defaultTaskUser,
      creatorCoworkerId: null,
      creatorCoworker: null,
      creatorSokoBotId: null,
      creatorSokoBot: null,
      name: "Task with top-up",
      description: null,
      status: TaskStatus.COMPLETED,
      share: null,
      jobs: [],
      files: [],
      linksFrom: [],
      linksTo: [],
      workspace: {
        id: "11111111-1111-7111-8111-111111111111",
        organizationId: null,
        organization: null,
      },
      events: [
        {
          id: "evt_complete",
          taskId: "tsk_123",
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
          updatedAt: new Date("2026-01-01T00:00:00.000Z"),
          status: TaskStatus.COMPLETED,
          comment: null,
          authenticationUrl: null,
          channel: Channel.SOKOSUMI,
          userId: null,
          coworkerId: "cow_123",
          transactionId: "txn_complete",
          network: null,
          cents: convertCreditsToCents(3),
          user: null,
          coworker: defaultTaskCoworker,
          charge: {
            transactionId: "txn_complete",
            transaction: { amount: convertCreditsToCents(3) * -1n },
          },
        },
        {
          id: "evt_topup",
          taskId: "tsk_123",
          createdAt: new Date("2026-01-01T00:01:00.000Z"),
          updatedAt: new Date("2026-01-01T00:01:00.000Z"),
          status: TaskStatus.CREDITS_TOPPED_UP,
          comment: null,
          authenticationUrl: null,
          channel: Channel.SOKOSUMI,
          userId: "user_123",
          coworkerId: null,
          transactionId: null,
          network: null,
          cents: convertCreditsToCents(10),
          charge: null,
          user: defaultTaskUser,
        },
      ],
    } as unknown as TaskWithIncludes;

    const result = mapTask(task, TEST_USER_AUTH);

    expect(result.credits).toBe(3);
    expect(result.events).toHaveLength(2);
    expect(result.events[0]?.credits).toBe(3);
    expect(result.events[1]?.credits).toBe(10);
  });

  it("ignores OUT_OF_CREDITS attempt-only cents in task credit total", () => {
    const task = {
      id: "tsk_123",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      ownerId: "user_123",
      organizationId: null,
      projectId: null,
      project: null,
      owner: defaultTaskUser,
      organization: null,
      assigneeId: "cow_123",
      assignee: defaultTaskCoworker,
      creatorUserId: "user_123",
      creatorUser: defaultTaskUser,
      creatorCoworkerId: null,
      creatorCoworker: null,
      creatorSokoBotId: null,
      creatorSokoBot: null,
      name: "Task with pause attempt",
      description: null,
      status: TaskStatus.OUT_OF_CREDITS,
      share: null,
      jobs: [],
      files: [],
      linksFrom: [],
      linksTo: [],
      workspace: {
        id: "11111111-1111-7111-8111-111111111111",
        organizationId: null,
        organization: null,
      },
      events: [
        {
          id: "evt_settled",
          taskId: "tsk_123",
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
          updatedAt: new Date("2026-01-01T00:00:00.000Z"),
          status: TaskStatus.RUNNING,
          comment: null,
          authenticationUrl: null,
          channel: Channel.SOKOSUMI,
          userId: null,
          coworkerId: "cow_123",
          transactionId: "txn_settled",
          network: null,
          cents: convertCreditsToCents(2),
          user: null,
          coworker: defaultTaskCoworker,
          charge: {
            transactionId: "txn_settled",
            transaction: {
              amount: convertCreditsToCents(2) * -1n,
            },
          },
        },
        {
          id: "evt_attempt",
          taskId: "tsk_123",
          createdAt: new Date("2026-01-01T00:01:00.000Z"),
          updatedAt: new Date("2026-01-01T00:01:00.000Z"),
          status: TaskStatus.OUT_OF_CREDITS,
          comment: null,
          authenticationUrl: null,
          channel: Channel.SOKOSUMI,
          userId: null,
          coworkerId: "cow_123",
          transactionId: null,
          network: null,
          cents: convertCreditsToCents(7),
          user: null,
          coworker: defaultTaskCoworker,
          charge: null,
        },
      ],
    } as unknown as TaskWithIncludes;

    const result = mapTask(task, TEST_USER_AUTH);

    expect(result.credits).toBe(2);
    expect(result.events[0]?.credits).toBe(2);
    expect(result.events[1]?.credits).toBe(7);
  });

  it("aggregates consumed transaction credits for out-of-credits fallback events", () => {
    const task = {
      id: "tsk_123",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      ownerId: "user_123",
      organizationId: null,
      projectId: null,
      project: null,
      owner: defaultTaskUser,
      organization: null,
      assigneeId: "cow_123",
      assignee: defaultTaskCoworker,
      creatorUserId: "user_123",
      creatorUser: defaultTaskUser,
      creatorCoworkerId: null,
      creatorCoworker: null,
      creatorSokoBotId: null,
      creatorSokoBot: null,
      name: "Task with partial charge",
      description: null,
      status: TaskStatus.OUT_OF_CREDITS,
      share: null,
      jobs: [],
      files: [],
      linksFrom: [],
      linksTo: [],
      workspace: {
        id: "11111111-1111-7111-8111-111111111111",
        organizationId: null,
        organization: null,
      },
      events: [
        {
          id: "evt_partial",
          taskId: "tsk_123",
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
          updatedAt: new Date("2026-01-01T00:00:00.000Z"),
          status: TaskStatus.OUT_OF_CREDITS,
          comment: null,
          authenticationUrl: null,
          channel: Channel.SOKOSUMI,
          userId: null,
          coworkerId: "cow_123",
          transactionId: "txn_partial",
          network: null,
          cents: convertCreditsToCents(5),
          user: null,
          coworker: defaultTaskCoworker,
          charge: {
            transactionId: "txn_partial",
            transaction: {
              amount: convertCreditsToCents(2) * -1n,
            },
          },
        },
      ],
    } as unknown as TaskWithIncludes;

    const result = mapTask(task, TEST_USER_AUTH);

    expect(result.credits).toBe(2);
    expect(result.events[0]?.credits).toBe(5);
  });

  it("maps project summary from a loaded project relation", () => {
    const project = {
      id: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
      name: "Autumn",
      logo: "https://example.com/logo.png",
    };
    const task = {
      id: "tsk_project",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      ownerId: "user_123",
      organizationId: null,
      projectId: project.id,
      project,
      owner: defaultTaskUser,
      organization: null,
      assigneeId: "cow_123",
      assignee: defaultTaskCoworker,
      creatorUserId: "user_123",
      creatorUser: defaultTaskUser,
      creatorCoworkerId: null,
      creatorCoworker: null,
      creatorSokoBotId: null,
      creatorSokoBot: null,
      name: "Task with project",
      description: null,
      status: TaskStatus.READY,
      share: null,
      jobs: [],
      files: [],
      linksFrom: [],
      linksTo: [],
      events: [],
      workspace: {
        id: "11111111-1111-7111-8111-111111111111",
        organizationId: null,
        organization: null,
      },
    } as unknown as TaskWithIncludes;

    expect(mapTask(task, TEST_USER_AUTH)).toMatchObject({
      projectId: project.id,
      project,
    });
  });

  it("maps project to null when projectId is null", () => {
    const task = {
      id: "tsk_no_project",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      ownerId: "user_123",
      organizationId: null,
      projectId: null,
      project: null,
      owner: defaultTaskUser,
      organization: null,
      assigneeId: "cow_123",
      assignee: defaultTaskCoworker,
      creatorUserId: "user_123",
      creatorUser: defaultTaskUser,
      creatorCoworkerId: null,
      creatorCoworker: null,
      creatorSokoBotId: null,
      creatorSokoBot: null,
      name: "Task without project",
      description: null,
      status: TaskStatus.READY,
      share: null,
      jobs: [],
      files: [],
      linksFrom: [],
      linksTo: [],
      events: [],
      workspace: {
        id: "11111111-1111-7111-8111-111111111111",
        organizationId: null,
        organization: null,
      },
    } as unknown as TaskWithIncludes;

    expect(mapTask(task, TEST_USER_AUTH)).toMatchObject({
      projectId: null,
      project: null,
    });
  });
});

describe("mapTaskFile", () => {
  it("maps user and coworker uploaders and coerces size to number", () => {
    const createdAt = new Date("2026-01-02T00:00:00.000Z");
    const updatedAt = new Date("2026-01-02T00:00:00.000Z");

    const userUploaded = mapTaskFile({
      id: "tfile_user",
      taskId: "tsk_123",
      createdAt,
      updatedAt,
      name: "report.pdf",
      fileUrl: "https://blob.example.com/tasks/tsk_123/report.pdf",
      sourceUrl: null,
      mimeType: "application/pdf",
      size: 2048n,
      status: "READY",
      origin: "USER_UPLOAD",
      uploadedByUserId: "user_123",
      uploadedByUser: defaultTaskUser,
      uploadedByCoworkerId: null,
      uploadedByCoworker: null,
    } as unknown as Parameters<typeof mapTaskFile>[0]);

    expect(userUploaded).toEqual({
      id: "tfile_user",
      taskId: "tsk_123",
      createdAt,
      updatedAt,
      name: "report.pdf",
      fileUrl: "https://blob.example.com/tasks/tsk_123/report.pdf",
      mimeType: "application/pdf",
      size: 2048,
      status: "READY",
      origin: "USER_UPLOAD",
      sourceUrl: null,
      uploader: {
        type: "user",
        id: "user_123",
        user: defaultTaskUser,
      },
    });

    const coworkerUploaded = mapTaskFile({
      id: "tfile_cow",
      taskId: "tsk_123",
      createdAt,
      updatedAt,
      name: "notes.txt",
      fileUrl: "https://blob.example.com/tasks/tsk_123/notes.txt",
      sourceUrl: null,
      mimeType: "text/plain",
      size: null,
      status: "READY",
      origin: "TASK_OUTPUT",
      uploadedByUserId: null,
      uploadedByUser: null,
      uploadedByCoworkerId: "cow_123",
      uploadedByCoworker: defaultTaskCoworker,
    } as unknown as Parameters<typeof mapTaskFile>[0]);

    expect(coworkerUploaded).toEqual({
      id: "tfile_cow",
      taskId: "tsk_123",
      createdAt,
      updatedAt,
      name: "notes.txt",
      fileUrl: "https://blob.example.com/tasks/tsk_123/notes.txt",
      mimeType: "text/plain",
      size: null,
      status: "READY",
      origin: "TASK_OUTPUT",
      sourceUrl: null,
      uploader: {
        type: "coworker",
        id: "cow_123",
        coworker: defaultTaskCoworker,
      },
    });
  });
});
