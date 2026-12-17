import { type Task, TaskPriority, TaskStatus } from "@sokosumi/database";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { notFound } from "@/helpers/error";
import { publicWorkMadeBy, WORK_MAKERS } from "@/test-fixtures/work-made-by";
import { createTaskForActor, updateTaskForActor } from "./task-domain.service";
import { restoreTaskRecord } from "./task-domain-archive";

const access = vi.hoisted(() => ({ requireTaskWriteAccess: vi.fn() }));
vi.mock("@/helpers/access-control", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/access-control")>()),
  requireTaskWriteAccess: access.requireTaskWriteAccess,
}));

describe("createTaskForActor", () => {
  it("rejects a human assignee on a private Task", async () => {
    const taskCreateMock = vi.fn();
    const tx = { task: { create: taskCreateMock } } as never;

    await expect(
      createTaskForActor(
        {
          actor: { kind: "user", userId: "user_123" },
          ownerId: "user_123",
          organizationId: "org_123",
          workspaceId: "workspace_123",
          name: "Secret",
          status: TaskStatus.DRAFT,
          visibility: "PRIVATE",
          assigneeUserId: "user_teammate",
        },
        tx,
      ),
    ).rejects.toMatchObject({
      status: 400,
      message: "Private Tasks cannot be assigned to a human teammate",
    });
    expect(taskCreateMock).not.toHaveBeenCalled();
  });

  it.each([
    { label: "a shared Soko Bot", botUserId: null, visibility: "PUBLIC" },
    {
      label: "a personal Soko Bot",
      botUserId: "user_123",
      visibility: "PRIVATE",
    },
  ])(
    "creates $visibility when $label asks for PRIVATE",
    async ({ botUserId, visibility }) => {
      const taskCreateMock = vi.fn().mockResolvedValue({ id: "tsk_123" });
      const botFindUniqueMock = vi
        .fn()
        .mockResolvedValue({ userId: botUserId });
      const tx = {
        task: { create: taskCreateMock },
        sokoBot: { findUnique: botFindUniqueMock },
      } as never;

      await createTaskForActor(
        {
          actor: { kind: "soko_bot", sokoBotId: "bot_123" },
          ownerId: "member_123",
          organizationId: "org_123",
          workspaceId: "workspace_123",
          name: "Team Task",
          status: TaskStatus.DRAFT,
          visibility: "PRIVATE",
        },
        tx,
      );

      expect(botFindUniqueMock).toHaveBeenCalledWith({
        where: { id: "bot_123" },
        select: { userId: true },
      });
      expect(taskCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            ownerId: "member_123",
            visibility,
            creatorSokoBotId: "bot_123",
            creatorUserId: null,
          }),
        }),
      );
    },
  );

  it("reads no bot when a Soko Bot creates a PUBLIC Task", async () => {
    const taskCreateMock = vi.fn().mockResolvedValue({ id: "tsk_123" });
    const botFindUniqueMock = vi.fn();
    const tx = {
      task: { create: taskCreateMock },
      sokoBot: { findUnique: botFindUniqueMock },
    } as never;

    await createTaskForActor(
      {
        actor: { kind: "soko_bot", sokoBotId: "bot_123" },
        ownerId: "member_123",
        organizationId: "org_123",
        workspaceId: "workspace_123",
        name: "Team Task",
        status: TaskStatus.DRAFT,
      },
      tx,
    );

    expect(botFindUniqueMock).not.toHaveBeenCalled();
    expect(taskCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ visibility: "PUBLIC" }),
      }),
    );
  });

  it("persists the requested priority", async () => {
    const taskCreateMock = vi.fn().mockResolvedValue({ id: "tsk_123" });
    const tx = { task: { create: taskCreateMock } } as never;

    await createTaskForActor(
      {
        actor: { kind: "user", userId: "user_123" },
        ownerId: "user_123",
        organizationId: "org_123",
        workspaceId: "workspace_123",
        name: "Urgent",
        status: TaskStatus.DRAFT,
        priority: TaskPriority.URGENT,
      },
      tx,
    );

    expect(taskCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ priority: TaskPriority.URGENT }),
      }),
    );
  });

  it("writes the creation event, then the initial status event", async () => {
    const taskCreateMock = vi.fn().mockResolvedValue({ id: "tsk_123" });
    const tx = { task: { create: taskCreateMock } } as never;

    await createTaskForActor(
      {
        actor: { kind: "soko_bot", sokoBotId: "bot_123" },
        ownerId: "user_123",
        organizationId: "org_123",
        workspaceId: "workspace_123",
        name: "Bot Task",
        status: TaskStatus.DRAFT,
        effectEventId: "event_effect",
      },
      tx,
    );

    const [created, status] = taskCreateMock.mock.calls[0]![0].data.events
      .create as {
      id?: string;
      status: TaskStatus | null;
      comment: string | null;
      sokoBotId: string;
      createdAt: Date;
    }[];
    expect(created).toMatchObject({
      status: TaskStatus.CREATED,
      comment: null,
      sokoBotId: "bot_123",
    });
    expect(created.id).toBeUndefined();
    // The effect receipt points at the status event, not the creation event.
    expect(status).toMatchObject({
      id: "event_effect",
      status: TaskStatus.DRAFT,
      sokoBotId: "bot_123",
    });
    expect(created.createdAt.getTime()).toBeLessThan(
      status.createdAt.getTime(),
    );
  });
});

describe("a Soko Bot archiving a Task", () => {
  const updatedAt = new Date("2026-10-01T10:00:00Z");
  const teammateTask = {
    id: "task_teammate",
    ownerId: "user_teammate",
    workspaceId: "workspace_org",
    status: TaskStatus.DRAFT,
    runAt: null,
    updatedAt,
  } as unknown as Task;
  const tx = {
    task: {
      updateMany: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      findMany: vi.fn().mockResolvedValue([]),
    },
    taskEvent: { create: vi.fn() },
    // The archive locks the Task before it reads its sub-tasks.
    $queryRaw: vi.fn(),
  };
  const archive = () =>
    updateTaskForActor(
      {
        actor: { kind: "soko_bot", sokoBotId: "bot_owner" },
        userId: "user_owner",
        workspaceId: "workspace_org",
        taskId: teammateTask.id,
        intent: "metadata",
        archive: true,
        expectedUpdatedAt: updatedAt,
        effectEventId: "event_archive",
      },
      tx as never,
    );

  beforeEach(() => {
    vi.resetAllMocks();
    tx.task.updateMany.mockResolvedValue({ count: 1 });
    tx.task.findMany.mockResolvedValue([]);
    tx.task.findUniqueOrThrow.mockResolvedValue(teammateTask);
    tx.$queryRaw.mockResolvedValue([{ id: "locked" }]);
  });

  it("archives a teammate's Task its owner could archive in the app", async () => {
    access.requireTaskWriteAccess.mockResolvedValue(teammateTask);

    await expect(archive()).resolves.toBe(teammateTask);
    expect(access.requireTaskWriteAccess).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user_owner" }),
      teammateTask.id,
      tx,
      { right: "manage" },
    );
    expect(tx.task.updateMany).toHaveBeenCalledOnce();
  });

  it("cannot see a Task its owner cannot", async () => {
    access.requireTaskWriteAccess.mockRejectedValue(notFound("Task not found"));

    await expect(archive()).rejects.toMatchObject({ status: 404 });
    expect(tx.task.updateMany).not.toHaveBeenCalled();
  });

  it("stays inside its own workspace", async () => {
    access.requireTaskWriteAccess.mockResolvedValue({
      ...teammateTask,
      workspaceId: "workspace_other",
    });

    await expect(archive()).rejects.toMatchObject({ status: 404 });
    expect(tx.task.updateMany).not.toHaveBeenCalled();
  });
});

describe("a person changing a Task through the domain update (ADR 0057)", () => {
  const tx = { task: { findFirst: vi.fn(), update: vi.fn() } };
  const rename = () =>
    updateTaskForActor(
      {
        actor: { kind: "user", userId: "user_123" },
        userId: "user_123",
        taskId: "task_1",
        intent: "metadata",
        name: "Renamed",
      },
      tx as never,
    );

  function storedTask(columns: ReturnType<typeof publicWorkMadeBy>) {
    return {
      id: "task_1",
      workspaceId: "workspace_org",
      status: TaskStatus.DRAFT,
      visibility: "PUBLIC",
      assigneeId: null,
      assigneeSokoBotId: null,
      assigneeUserId: null,
      runAt: null,
      updatedAt: new Date("2026-10-01T10:00:00Z"),
      ...columns,
    };
  }

  beforeEach(() => {
    vi.resetAllMocks();
    tx.task.update.mockImplementation(async ({ data }) => ({
      id: "task_1",
      ...data,
    }));
  });

  it.each(WORK_MAKERS)(
    "lets the Owner change a Task made by a %s",
    async (maker) => {
      tx.task.findFirst.mockResolvedValue(
        storedTask(publicWorkMadeBy(maker, "user_123")),
      );

      await expect(rename()).resolves.toMatchObject({ name: "Renamed" });
      expect(tx.task.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: "task_1",
            ownerId: "user_123",
          }),
        }),
      );
      expect(tx.task.update).toHaveBeenCalledOnce();
    },
  );

  it("refuses a Task the person does not own, with or without an Owner", async () => {
    tx.task.findFirst.mockResolvedValue(null);

    await expect(rename()).rejects.toMatchObject({ status: 404 });
    expect(tx.task.update).not.toHaveBeenCalled();
  });
});

describe("a shared Soko Bot acting on its own (ADR 0057)", () => {
  const sharedBot = {
    id: "bot_shared",
    userId: null,
    workspaceId: "workspace_org",
    projectId: "project_1",
  };

  it("makes a public Task without an Owner", async () => {
    const taskCreateMock = vi.fn().mockResolvedValue({ id: "tsk_123" });
    const tx = {
      task: { create: taskCreateMock },
      sokoBot: { findUnique: vi.fn().mockResolvedValue({ userId: null }) },
    } as never;

    await createTaskForActor(
      {
        actor: { kind: "soko_bot", sokoBotId: "bot_shared" },
        ownerId: null,
        organizationId: "org_123",
        workspaceId: "workspace_org",
        name: "Team Task",
        status: TaskStatus.DRAFT,
      },
      tx,
    );

    expect(taskCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ ownerId: null, visibility: "PUBLIC" }),
      }),
    );
  });

  it.each([
    { label: "a personal Soko Bot", actor: "soko_bot", botUserId: "user_1" },
    { label: "a person", actor: "user", botUserId: null },
  ])(
    "refuses a Task without an Owner from $label",
    async ({ actor, botUserId }) => {
      const taskCreateMock = vi.fn();
      const tx = {
        task: { create: taskCreateMock },
        sokoBot: {
          findUnique: vi.fn().mockResolvedValue({ userId: botUserId }),
        },
      } as never;

      await expect(
        createTaskForActor(
          {
            actor:
              actor === "user"
                ? { kind: "user", userId: "user_1" }
                : { kind: "soko_bot", sokoBotId: "bot_personal" },
            ownerId: null,
            organizationId: "org_123",
            workspaceId: "workspace_org",
            name: "Task",
            status: TaskStatus.DRAFT,
          },
          tx,
        ),
      ).rejects.toMatchObject({ status: 400 });
      expect(taskCreateMock).not.toHaveBeenCalled();
    },
  );

  const tx = {
    sokoBot: { findUnique: vi.fn() },
    task: { findFirst: vi.fn(), update: vi.fn() },
  };
  const update = (archive = false, sokoBotId = "bot_shared") =>
    updateTaskForActor(
      {
        actor: { kind: "soko_bot", sokoBotId },
        userId: null,
        workspaceId: "workspace_org",
        taskId: "task_1",
        intent: "metadata",
        ...(archive
          ? { archive, expectedUpdatedAt: new Date("2026-10-01T10:00:00Z") }
          : { name: "Renamed" }),
      },
      tx as never,
    );

  beforeEach(() => {
    vi.resetAllMocks();
    tx.sokoBot.findUnique.mockResolvedValue(sharedBot);
    tx.task.update.mockImplementation(async ({ data }) => ({
      id: "task_1",
      ...data,
    }));
  });

  it("edits a public Task of its scope, not by a person's reach", async () => {
    tx.task.findFirst.mockResolvedValue({
      id: "task_1",
      workspaceId: "workspace_org",
      projectId: "project_1",
      ownerId: null,
      status: TaskStatus.DRAFT,
      visibility: "PUBLIC",
      assigneeId: null,
      assigneeSokoBotId: null,
      assigneeUserId: null,
      runAt: null,
      updatedAt: new Date("2026-10-01T10:00:00Z"),
    });

    await expect(update()).resolves.toMatchObject({ name: "Renamed" });
    expect(tx.task.findFirst).toHaveBeenCalledWith({
      where: {
        id: "task_1",
        archivedAt: null,
        workspaceId: "workspace_org",
        visibility: "PUBLIC",
        projectId: "project_1",
      },
    });
    expect(access.requireTaskWriteAccess).not.toHaveBeenCalled();
  });

  it("cannot archive: managing work needs an Organization owner or admin", async () => {
    await expect(update(true)).rejects.toMatchObject({ status: 403 });
    expect(tx.task.findFirst).not.toHaveBeenCalled();
  });

  it.each([
    { label: "a personal bot", bot: { ...sharedBot, userId: "user_1" } },
    {
      label: "a bot of another workspace",
      bot: { ...sharedBot, workspaceId: "workspace_other" },
    },
  ])("finds nothing for $label acting for nobody", async ({ bot }) => {
    tx.sokoBot.findUnique.mockResolvedValue(bot);

    await expect(update()).rejects.toMatchObject({ status: 404 });
    expect(tx.task.findFirst).not.toHaveBeenCalled();
  });
});

describe("restoreTaskRecord", () => {
  const actor = { kind: "user", userId: "user_123" } as const;
  const updatedAt = new Date("2026-11-10T10:00:00.000Z");

  function restoreTx(count = 1) {
    const updateMany = vi.fn().mockResolvedValue({ count });
    const eventCreate = vi.fn();
    return {
      tx: {
        task: { updateMany },
        taskEvent: { create: eventCreate },
        projectSeoAnalysis: { findUnique: vi.fn().mockResolvedValue(null) },
      } as never,
      updateMany,
      eventCreate,
    };
  }

  it.each([TaskStatus.QUEUED, TaskStatus.READY, TaskStatus.GRANT_PENDING])(
    "brings a %s Task back as a Draft that will not run",
    async (status) => {
      const { tx, updateMany, eventCreate } = restoreTx();

      await restoreTaskRecord(
        tx,
        { id: "tsk_1", status, updatedAt } as Task,
        actor,
      );

      expect(updateMany).toHaveBeenCalledWith({
        where: { id: "tsk_1", archivedAt: { not: null }, updatedAt },
        data: {
          archivedAt: null,
          status: TaskStatus.DRAFT,
          runAt: null,
          pendingVendorGrantId: null,
          grantResumeStatus: null,
        },
      });
      expect(eventCreate).toHaveBeenCalledWith({
        data: expect.objectContaining({
          taskId: "tsk_1",
          comment: "Task restored",
          status: TaskStatus.DRAFT,
          userId: "user_123",
        }),
      });
    },
  );

  it("keeps a finished Task's status", async () => {
    const { tx, updateMany } = restoreTx();

    await restoreTaskRecord(
      tx,
      { id: "tsk_2", status: TaskStatus.COMPLETED, updatedAt } as Task,
      actor,
    );

    expect(updateMany.mock.calls[0][0].data).toEqual({ archivedAt: null });
  });

  it("refuses when the Task changed meanwhile", async () => {
    const { tx, eventCreate } = restoreTx(0);

    await expect(
      restoreTaskRecord(
        tx,
        { id: "tsk_3", status: TaskStatus.DRAFT, updatedAt } as Task,
        actor,
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(eventCreate).not.toHaveBeenCalled();
  });
});

describe("createTaskForActor autoApproveSpendWithinCap guard", () => {
  it.each([
    {
      label: "coworker",
      actor: {
        kind: "coworker" as const,
        coworkerId: "cow_tp",
        vendorId: "vendor_tp",
        enforceWorkspaceGrant: false,
      },
    },
    {
      label: "soko_bot",
      actor: { kind: "soko_bot" as const, sokoBotId: "bot_1" },
    },
  ])(
    "forbids non-human $label actor from setting autoApproveSpendWithinCap=true",
    async ({ actor }) => {
      const tx = {
        task: { create: vi.fn() },
      } as never;

      await expect(
        createTaskForActor(
          {
            actor,
            ownerId: "user_1",
            organizationId: null,
            workspaceId: "ws_1",
            name: "Self-approved spend bypass attempt",
            status: TaskStatus.READY,
            assigneeId: "cow_tp",
            autoApproveSpendWithinCap: true,
          },
          tx,
        ),
      ).rejects.toMatchObject({ status: 403 });
    },
  );
});
