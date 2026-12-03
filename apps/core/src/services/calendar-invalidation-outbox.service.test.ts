import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { coreEvlogMiddleware } from "@/lib/evlog";
import { causeMessage, expectCoreLog } from "@/test/core-log";

const {
  cancelNotificationEmailsMock,
  findManyMock,
  findUniqueMock,
  deleteManyMock,
  executeRawMock,
  queryRawMock,
  projectUpdateManyMock,
  publishAccessRevokedMock,
  publishMock,
  transactionMock,
  updateManyMock,
  workspaceUpdateManyMock,
  workspaceFindUniqueMock,
  inTransaction,
} = vi.hoisted(() => ({
  cancelNotificationEmailsMock: vi.fn(),
  deleteManyMock: vi.fn(),
  findManyMock: vi.fn(),
  findUniqueMock: vi.fn(),
  executeRawMock: vi.fn(),
  queryRawMock: vi.fn(),
  projectUpdateManyMock: vi.fn(),
  publishAccessRevokedMock: vi.fn(),
  publishMock: vi.fn(),
  transactionMock: vi.fn(),
  updateManyMock: vi.fn(),
  workspaceFindUniqueMock: vi.fn(),
  workspaceUpdateManyMock: vi.fn(),
  inTransaction: { value: false },
}));

vi.mock("@/helpers/notification-email-dispatch", () => ({
  cancelNotificationEmails: cancelNotificationEmailsMock,
}));

vi.mock("@/lib/ably/publish", () => ({
  publishChatRoomsChanged: vi.fn(),
  publishCalendarAccessRevoked: publishAccessRevokedMock,
  publishCalendarInvalidationToUsers: publishMock,
}));

function outboxDatabase() {
  return {
    $executeRaw: executeRawMock,
    $queryRaw: queryRawMock,
    calendarInvalidationOutbox: {
      deleteMany: deleteManyMock,
      findMany: findManyMock,
      findUnique: findUniqueMock,
      updateMany: updateManyMock,
    },
    project: { updateMany: projectUpdateManyMock },
    workspace: {
      findUnique: workspaceFindUniqueMock,
      updateMany: workspaceUpdateManyMock,
    },
  };
}
vi.mock("@/lib/db/prisma", () => ({
  default: { ...outboxDatabase(), $transaction: transactionMock },
}));

const OUTBOX_ROW = {
  id: "11111111-1111-7111-8111-111111111111",
  workspaceId: "22222222-2222-7222-8222-222222222222",
  projectId: "33333333-3333-7333-8333-333333333333",
  calendarRevision: 7,
  attempts: 1,
  publishedAt: null,
  failedAt: null,
  payload: {
    kind: "task_changed",
    projectIds: ["33333333-3333-7333-8333-333333333333"],
  },
};

const WORKSPACE = {
  userId: null,
  organization: {
    members: [{ userId: "user-1" }, { userId: "user-2" }],
  },
};

describe("calendarInvalidationOutboxService", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    inTransaction.value = false;
    const client = outboxDatabase();
    transactionMock.mockImplementation(
      async (operation: (tx: typeof client) => unknown) => {
        inTransaction.value = true;
        try {
          return await operation(client);
        } finally {
          inTransaction.value = false;
        }
      },
    );
    cancelNotificationEmailsMock.mockResolvedValue(undefined);
    findManyMock.mockResolvedValue([{ id: OUTBOX_ROW.id, attempts: 0 }]);
    findUniqueMock.mockResolvedValue(OUTBOX_ROW);
    workspaceFindUniqueMock.mockResolvedValue(WORKSPACE);
    deleteManyMock.mockResolvedValue({ count: 1 });
    updateManyMock.mockResolvedValue({ count: 1 });
    executeRawMock.mockResolvedValue(0);
    queryRawMock.mockResolvedValue([{ id: OUTBOX_ROW.id }]);
    projectUpdateManyMock.mockResolvedValue({ count: 1 });
    workspaceUpdateManyMock.mockResolvedValue({ count: 1 });
    publishMock.mockResolvedValue(undefined);
    publishAccessRevokedMock.mockResolvedValue(undefined);
  });

  it("logs one error event when pruning published invalidations fails, and still returns the run", async () => {
    const errors = expectCoreLog(
      "error",
      "Could not delete old published Calendar invalidations",
    );
    findManyMock.mockResolvedValue([]);
    executeRawMock.mockRejectedValue(new Error("connection reset"));
    const { calendarInvalidationOutboxService } = await import(
      "./calendar-invalidation-outbox.service"
    );

    await expect(
      calendarInvalidationOutboxService.syncInvalidations({
        shouldContinue: () => true,
      }),
    ).resolves.toEqual({
      claimed: 0,
      published: 0,
      failed: 0,
      permanentlyFailed: 0,
    });

    expect(causeMessage(errors[0]?.cause)).toBe("connection reset");
    expect(errors[0]).toMatchObject({
      why: "The database delete failed",
      fix: expect.stringContaining("next Calendar invalidation sync"),
    });
    expect(errors[0]?.event).toMatchObject({
      operation: "calendar_invalidation_prune",
    });
  });

  it("records a prune failure on the request's event when a request delivers invalidations", async () => {
    const errors = expectCoreLog(
      "error",
      "Could not delete old published Calendar invalidations",
    );
    findManyMock.mockResolvedValue([]);
    executeRawMock.mockRejectedValue(new Error("connection reset"));
    const { calendarInvalidationOutboxService } = await import(
      "./calendar-invalidation-outbox.service"
    );
    const app = new Hono();
    app.use(coreEvlogMiddleware());
    app.patch("/tasks/:id", async (c) => {
      await calendarInvalidationOutboxService.syncInvalidations({
        shouldContinue: () => true,
      });
      return c.json({ ok: true });
    });

    await app.request("http://localhost/tasks/task-1", { method: "PATCH" });

    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ why: "The database delete failed" });
    expect(causeMessage(errors[0]?.cause)).toBe("connection reset");
    expect(errors[0]?.event).toMatchObject({
      method: "PATCH",
      path: "/tasks/task-1",
    });
    expect(errors[0]?.event.operation).toBeUndefined();
  });

  it("cancels departed members' scheduled emails without exposing provider IDs", async () => {
    findUniqueMock.mockResolvedValue({
      ...OUTBOX_ROW,
      payload: {
        kind: "calendar_access_revoked",
        userId: "departed-user",
        organizationId: "org-1",
        pendingNotificationEmails: [
          {
            id: "n1",
            emailId: "e1",
            emailScheduledAt: "2026-09-21T20:00:00.000Z",
          },
        ],
      },
    });
    const { calendarInvalidationOutboxService } = await import(
      "./calendar-invalidation-outbox.service"
    );
    await calendarInvalidationOutboxService.syncInvalidations({
      shouldContinue: () => true,
      maxBatches: 1,
    });
    expect(cancelNotificationEmailsMock).toHaveBeenCalledWith(
      [
        {
          id: "n1",
          emailId: "e1",
          emailScheduledAt: new Date("2026-09-21T20:00:00.000Z"),
        },
      ],
      { retryOnFailure: true },
    );
    expect(
      publishMock.mock.calls[0]?.[0].invalidation.payload,
    ).not.toHaveProperty("pendingNotificationEmails");
  });

  it("keeps revocations retryable when email cancellation fails", async () => {
    findUniqueMock.mockResolvedValue({
      ...OUTBOX_ROW,
      payload: {
        kind: "calendar_access_revoked",
        userId: "departed-user",
        organizationId: "org-1",
      },
    });
    cancelNotificationEmailsMock.mockRejectedValue(
      new Error("provider unavailable"),
    );
    const { calendarInvalidationOutboxService } = await import(
      "./calendar-invalidation-outbox.service"
    );
    const result = await calendarInvalidationOutboxService.syncInvalidations({
      shouldContinue: () => true,
      maxBatches: 1,
    });
    expect(result.failed).toBe(1);
    expect(publishAccessRevokedMock).toHaveBeenCalled();
  });

  it("signals a departed member on the always-owned control channel", async () => {
    findUniqueMock.mockResolvedValue({
      ...OUTBOX_ROW,
      projectId: null,
      payload: {
        kind: "calendar_access_revoked",
        userId: "departed-user",
        organizationId: "org-1",
      },
    });
    const { calendarInvalidationOutboxService } = await import(
      "./calendar-invalidation-outbox.service"
    );

    await calendarInvalidationOutboxService.syncInvalidations({
      shouldContinue: () => true,
    });

    expect(publishAccessRevokedMock).toHaveBeenCalledWith({
      userId: "departed-user",
      organizationId: "org-1",
      workspaceId: OUTBOX_ROW.workspaceId,
    });
  });

  it("claims and publishes a committed invalidation to current members", async () => {
    const { calendarInvalidationOutboxService } = await import(
      "./calendar-invalidation-outbox.service"
    );

    await expect(
      calendarInvalidationOutboxService.syncInvalidations({
        shouldContinue: () => true,
      }),
    ).resolves.toEqual({
      claimed: 1,
      published: 1,
      failed: 0,
      permanentlyFailed: 0,
    });

    expect(updateManyMock.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        where: expect.objectContaining({
          id: OUTBOX_ROW.id,
          attempts: 0,
          publishedAt: null,
          failedAt: null,
          nextAttemptAt: { lte: expect.any(Date) },
        }),
      }),
    );
    expect(publishMock).toHaveBeenCalledWith({
      userIds: ["user-1", "user-2"],
      workspaceId: OUTBOX_ROW.workspaceId,
      invalidation: expect.objectContaining({
        id: OUTBOX_ROW.id,
        calendarRevision: 7,
      }),
    });
    expect(transactionMock).toHaveBeenCalledTimes(2);
    expect(executeRawMock).toHaveBeenCalledTimes(2);
    expect(workspaceUpdateManyMock).toHaveBeenCalledWith({
      where: {
        id: OUTBOX_ROW.workspaceId,
        calendarRevision: { lt: OUTBOX_ROW.calendarRevision },
      },
      data: { calendarRevision: OUTBOX_ROW.calendarRevision },
    });
    expect(projectUpdateManyMock).toHaveBeenCalledWith({
      where: {
        id: { in: [OUTBOX_ROW.projectId] },
        workspaceId: OUTBOX_ROW.workspaceId,
        calendarRevision: { lt: OUTBOX_ROW.calendarRevision },
      },
      data: { calendarRevision: OUTBOX_ROW.calendarRevision },
    });
    expect(updateManyMock.mock.calls[1]?.[0]).toEqual(
      expect.objectContaining({
        where: {
          id: OUTBOX_ROW.id,
          attempts: 1,
          publishedAt: null,
          failedAt: null,
        },
        data: expect.objectContaining({ publishedAt: expect.any(Date) }),
      }),
    );
  });

  it("can restrict a low-latency delivery pass to one workspace", async () => {
    const { calendarInvalidationOutboxService } = await import(
      "./calendar-invalidation-outbox.service"
    );

    await calendarInvalidationOutboxService.syncInvalidations({
      newestFirst: true,
      shouldContinue: () => true,
      workspaceId: OUTBOX_ROW.workspaceId,
    });

    expect(findManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          workspaceId: OUTBOX_ROW.workspaceId,
        }),
        orderBy: [{ calendarRevision: "desc" }, { id: "desc" }],
      }),
    );
  });

  it("can target one former member's durable revocation", async () => {
    const { calendarInvalidationOutboxService } = await import(
      "./calendar-invalidation-outbox.service"
    );

    await calendarInvalidationOutboxService.syncInvalidations({
      maxBatches: 1,
      newestFirst: true,
      revokedUserId: "departed-user",
      shouldContinue: () => true,
      workspaceId: OUTBOX_ROW.workspaceId,
    });

    expect(findManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: [
            {
              payload: {
                path: ["kind"],
                equals: "calendar_access_revoked",
              },
            },
            {
              payload: { path: ["userId"], equals: "departed-user" },
            },
          ],
        }),
      }),
    );
  });

  it("drains every due batch in one run", async () => {
    const candidates = Array.from({ length: 25 }, (_, index) => ({
      id: `00000000-0000-7000-8000-${String(index).padStart(12, "0")}`,
      attempts: 0,
    }));
    findManyMock.mockResolvedValueOnce(candidates).mockResolvedValueOnce([]);
    findUniqueMock.mockImplementation(({ where }: { where: { id: string } }) =>
      Promise.resolve({ ...OUTBOX_ROW, id: where.id }),
    );
    const { calendarInvalidationOutboxService } = await import(
      "./calendar-invalidation-outbox.service"
    );

    await expect(
      calendarInvalidationOutboxService.syncInvalidations({
        shouldContinue: () => true,
      }),
    ).resolves.toEqual({
      claimed: 25,
      published: 25,
      failed: 0,
      permanentlyFailed: 0,
    });

    expect(findManyMock).toHaveBeenCalledTimes(2);
  });

  it("can bound immediate delivery to one batch", async () => {
    const candidates = Array.from({ length: 25 }, (_, index) => ({
      id: `00000000-0000-7000-8000-${String(index).padStart(12, "0")}`,
      attempts: 0,
    }));
    findManyMock.mockResolvedValue(candidates);
    findUniqueMock.mockImplementation(({ where }: { where: { id: string } }) =>
      Promise.resolve({ ...OUTBOX_ROW, id: where.id }),
    );
    const { calendarInvalidationOutboxService } = await import(
      "./calendar-invalidation-outbox.service"
    );

    await expect(
      calendarInvalidationOutboxService.syncInvalidations({
        maxBatches: 1,
        shouldContinue: () => true,
      }),
    ).resolves.toEqual({
      claimed: 25,
      published: 25,
      failed: 0,
      permanentlyFailed: 0,
    });

    expect(findManyMock).toHaveBeenCalledOnce();
  });

  it("discards an invalidation after its workspace is deleted", async () => {
    workspaceFindUniqueMock.mockResolvedValue(null);
    const { calendarInvalidationOutboxService } = await import(
      "./calendar-invalidation-outbox.service"
    );

    await expect(
      calendarInvalidationOutboxService.syncInvalidations({
        shouldContinue: () => true,
      }),
    ).resolves.toEqual({
      claimed: 1,
      published: 0,
      failed: 0,
      permanentlyFailed: 0,
    });

    expect(deleteManyMock).toHaveBeenCalledWith({
      where: { id: OUTBOX_ROW.id, attempts: 1 },
    });
    expect(publishMock).not.toHaveBeenCalled();
  });

  it("does not revoke Calendar access after the user has rejoined", async () => {
    findUniqueMock.mockResolvedValue({
      ...OUTBOX_ROW,
      projectId: null,
      payload: {
        kind: "calendar_access_revoked",
        userId: "user-1",
        organizationId: "org-1",
      },
    });
    const { calendarInvalidationOutboxService } = await import(
      "./calendar-invalidation-outbox.service"
    );

    await calendarInvalidationOutboxService.syncInvalidations({
      shouldContinue: () => true,
    });

    expect(publishAccessRevokedMock).not.toHaveBeenCalled();
    expect(publishMock).toHaveBeenCalledOnce();
  });

  it("does not publish after another worker supersedes the claim", async () => {
    queryRawMock.mockResolvedValue([]);
    const { calendarInvalidationOutboxService } = await import(
      "./calendar-invalidation-outbox.service"
    );

    await calendarInvalidationOutboxService.syncInvalidations({
      shouldContinue: () => true,
    });

    expect(publishMock).not.toHaveBeenCalled();
    expect(publishAccessRevokedMock).not.toHaveBeenCalled();
  });

  it("publishes Ably after the membership-fence transaction commits", async () => {
    let publishedInsideTransaction = false;
    publishMock.mockImplementation(async () => {
      if (inTransaction.value) {
        publishedInsideTransaction = true;
      }
    });
    publishAccessRevokedMock.mockImplementation(async () => {
      if (inTransaction.value) {
        publishedInsideTransaction = true;
      }
    });
    const { calendarInvalidationOutboxService } = await import(
      "./calendar-invalidation-outbox.service"
    );

    await calendarInvalidationOutboxService.syncInvalidations({
      shouldContinue: () => true,
      maxBatches: 1,
    });

    expect(publishMock).toHaveBeenCalledOnce();
    expect(publishedInsideTransaction).toBe(false);
  });

  it("retries a failed publish without marking the row published", async () => {
    publishMock.mockRejectedValue(new Error("Ably unavailable"));
    const { calendarInvalidationOutboxService } = await import(
      "./calendar-invalidation-outbox.service"
    );

    await expect(
      calendarInvalidationOutboxService.syncInvalidations({
        shouldContinue: () => true,
      }),
    ).resolves.toEqual({
      claimed: 1,
      published: 0,
      failed: 1,
      permanentlyFailed: 0,
    });

    expect(updateManyMock.mock.calls[1]?.[0]).toEqual(
      expect.objectContaining({
        where: {
          id: OUTBOX_ROW.id,
          attempts: 1,
          publishedAt: null,
          failedAt: null,
        },
        data: expect.objectContaining({
          nextAttemptAt: expect.any(Date),
          lastError: "Ably unavailable",
        }),
      }),
    );
  });

  it("retries a permanent authorization rejection before reaching the attempt bound", async () => {
    const authError = Object.assign(
      new Error("Unauthorized to publish to channel"),
      { code: 40160, statusCode: 401 },
    );
    findManyMock.mockResolvedValue([{ id: OUTBOX_ROW.id, attempts: 1 }]);
    findUniqueMock.mockResolvedValue({ ...OUTBOX_ROW, attempts: 2 });
    publishMock.mockRejectedValue(authError);
    const { calendarInvalidationOutboxService } = await import(
      "./calendar-invalidation-outbox.service"
    );

    await expect(
      calendarInvalidationOutboxService.syncInvalidations({
        shouldContinue: () => true,
      }),
    ).resolves.toEqual({
      claimed: 1,
      published: 0,
      failed: 1,
      permanentlyFailed: 0,
    });

    expect(updateManyMock.mock.calls[1]?.[0]).toEqual(
      expect.objectContaining({
        where: {
          id: OUTBOX_ROW.id,
          attempts: 2,
          publishedAt: null,
          failedAt: null,
        },
        data: {
          nextAttemptAt: expect.any(Date),
          lastError: "Unauthorized to publish to channel",
        },
      }),
    );
  });

  it("marks a permanent authorization rejection failed at the attempt bound and keeps it visible for replay", async () => {
    const errors = expectCoreLog(
      "error",
      "Calendar invalidation publish permanently rejected by Ably",
    );
    const authError = Object.assign(
      new Error("Unauthorized to publish to channel"),
      { code: 40160, statusCode: 401 },
    );
    findManyMock.mockResolvedValue([{ id: OUTBOX_ROW.id, attempts: 2 }]);
    findUniqueMock.mockResolvedValue({ ...OUTBOX_ROW, attempts: 3 });
    publishMock.mockRejectedValue(authError);
    const { calendarInvalidationOutboxService } = await import(
      "./calendar-invalidation-outbox.service"
    );

    await expect(
      calendarInvalidationOutboxService.syncInvalidations({
        shouldContinue: () => true,
      }),
    ).resolves.toEqual({
      claimed: 1,
      published: 0,
      failed: 1,
      permanentlyFailed: 1,
    });

    expect(findManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          publishedAt: null,
          failedAt: null,
        }),
      }),
    );
    expect(updateManyMock.mock.calls[1]?.[0]).toEqual({
      where: {
        id: OUTBOX_ROW.id,
        attempts: 3,
        publishedAt: null,
        failedAt: null,
      },
      data: {
        failedAt: expect.any(Date),
        lastError: "Unauthorized to publish to channel",
      },
    });
    expect(causeMessage(errors[0]?.cause)).toBe(
      "Unauthorized to publish to channel",
    );
    expect(errors[0]?.event).toMatchObject({
      operation: "calendar_invalidation_publish",
      calendarInvalidation: { permanentlyFailed: 1 },
    });
  });

  it("does not count a permanent rejection after another worker reclaims the row", async () => {
    const firstPublishStarted = Promise.withResolvers<void>();
    const firstPublish = Promise.withResolvers<void>();
    findManyMock.mockResolvedValueOnce([{ id: OUTBOX_ROW.id, attempts: 2 }]);
    findUniqueMock.mockResolvedValue({ ...OUTBOX_ROW, attempts: 3 });
    updateManyMock
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    publishMock.mockImplementationOnce(() => {
      firstPublishStarted.resolve();
      return firstPublish.promise;
    });
    const { calendarInvalidationOutboxService } = await import(
      "./calendar-invalidation-outbox.service"
    );
    const options = { shouldContinue: () => true };

    const firstSync =
      calendarInvalidationOutboxService.syncInvalidations(options);
    await firstPublishStarted.promise;
    findManyMock.mockResolvedValueOnce([{ id: OUTBOX_ROW.id, attempts: 3 }]);
    findUniqueMock.mockResolvedValue({ ...OUTBOX_ROW, attempts: 4 });
    const replacement =
      await calendarInvalidationOutboxService.syncInvalidations(options);

    firstPublish.reject(
      Object.assign(new Error("Unauthorized to publish to channel"), {
        code: 40160,
      }),
    );
    await expect(firstSync).resolves.toEqual({
      claimed: 1,
      published: 0,
      failed: 0,
      permanentlyFailed: 0,
    });
    expect(replacement).toEqual({
      claimed: 1,
      published: 1,
      failed: 0,
      permanentlyFailed: 0,
    });
    expect(updateManyMock).toHaveBeenCalledTimes(4);
    expect(updateManyMock).toHaveBeenNthCalledWith(4, {
      where: {
        id: OUTBOX_ROW.id,
        attempts: 3,
        publishedAt: null,
        failedAt: null,
      },
      data: {
        failedAt: expect.any(Date),
        lastError: "Unauthorized to publish to channel",
      },
    });
  });

  it.each([
    { code: 40101, statusCode: 401, message: "Invalid credentials" },
    { code: 40131, statusCode: 401, message: "Key revoked" },
    { code: 40300, statusCode: 403, message: "Forbidden" },
  ])(
    "marks backlog rows failed immediately on permanent auth rejection ($message)",
    async (errorFields) => {
      expectCoreLog(
        "error",
        "Calendar invalidation publish permanently rejected by Ably",
      );
      const authError = Object.assign(
        new Error(errorFields.message),
        errorFields,
      );
      findManyMock.mockResolvedValue([{ id: OUTBOX_ROW.id, attempts: 2634 }]);
      findUniqueMock.mockResolvedValue({ ...OUTBOX_ROW, attempts: 2635 });
      publishMock.mockRejectedValue(authError);
      const { calendarInvalidationOutboxService } = await import(
        "./calendar-invalidation-outbox.service"
      );

      await expect(
        calendarInvalidationOutboxService.syncInvalidations({
          shouldContinue: () => true,
        }),
      ).resolves.toEqual({
        claimed: 1,
        published: 0,
        failed: 1,
        permanentlyFailed: 1,
      });

      expect(updateManyMock.mock.calls[1]?.[0]).toEqual({
        where: {
          id: OUTBOX_ROW.id,
          attempts: 2635,
          publishedAt: null,
          failedAt: null,
        },
        data: {
          failedAt: expect.any(Date),
          lastError: errorFields.message,
        },
      });
    },
  );

  it.each([
    { code: 50000, statusCode: 500, message: "Internal error" },
    { code: 42910, statusCode: 429, message: "Rate limit exceeded" },
    { code: 40142, statusCode: 401, message: "Token expired" },
    { code: 40112, statusCode: 401, message: "Account message limit exceeded" },
    {
      code: 40331,
      statusCode: 403,
      message: "Account not permitted in cluster",
    },
    { statusCode: 401, message: "Unauthorized" },
    { statusCode: 403, message: "Forbidden" },
  ])(
    "keeps retrying transient errors even past the permanent-auth attempt bound ($message)",
    async (errorFields) => {
      const transientError = Object.assign(
        new Error(errorFields.message),
        errorFields,
      );
      findManyMock.mockResolvedValue([{ id: OUTBOX_ROW.id, attempts: 10 }]);
      findUniqueMock.mockResolvedValue({ ...OUTBOX_ROW, attempts: 11 });
      publishMock.mockRejectedValue(transientError);
      const { calendarInvalidationOutboxService } = await import(
        "./calendar-invalidation-outbox.service"
      );

      await expect(
        calendarInvalidationOutboxService.syncInvalidations({
          shouldContinue: () => true,
        }),
      ).resolves.toEqual({
        claimed: 1,
        published: 0,
        failed: 1,
        permanentlyFailed: 0,
      });

      expect(updateManyMock.mock.calls[1]?.[0]).toEqual({
        where: {
          id: OUTBOX_ROW.id,
          attempts: 11,
          publishedAt: null,
          failedAt: null,
        },
        data: {
          nextAttemptAt: expect.any(Date),
          lastError: errorFields.message,
        },
      });
    },
  );

  it("keeps retrying when email cancellation fails alongside a permanent auth rejection", async () => {
    const authError = Object.assign(
      new Error("Unauthorized to publish to channel"),
      { code: 40160, statusCode: 401 },
    );
    findManyMock.mockResolvedValue([{ id: OUTBOX_ROW.id, attempts: 5 }]);
    findUniqueMock.mockResolvedValue({ ...OUTBOX_ROW, attempts: 6 });
    publishMock.mockRejectedValue(authError);
    cancelNotificationEmailsMock.mockRejectedValue(
      new Error("provider unavailable"),
    );
    const { calendarInvalidationOutboxService } = await import(
      "./calendar-invalidation-outbox.service"
    );

    await expect(
      calendarInvalidationOutboxService.syncInvalidations({
        shouldContinue: () => true,
      }),
    ).resolves.toEqual({
      claimed: 1,
      published: 0,
      failed: 1,
      permanentlyFailed: 0,
    });

    expect(updateManyMock.mock.calls[1]?.[0]).toEqual({
      where: {
        id: OUTBOX_ROW.id,
        attempts: 6,
        publishedAt: null,
        failedAt: null,
      },
      data: {
        nextAttemptAt: expect.any(Date),
        lastError: "provider unavailable",
      },
    });
  });

  it("stops before claiming when the execution budget is exhausted", async () => {
    const { calendarInvalidationOutboxService } = await import(
      "./calendar-invalidation-outbox.service"
    );

    await expect(
      calendarInvalidationOutboxService.syncInvalidations({
        shouldContinue: () => false,
      }),
    ).resolves.toEqual({
      claimed: 0,
      published: 0,
      failed: 0,
      permanentlyFailed: 0,
    });
    expect(updateManyMock).not.toHaveBeenCalled();
    expect(publishMock).not.toHaveBeenCalled();
  });
});
