import { type Notification, NotificationKind } from "@sokosumi/database";
import {
  CHAT_ROOM_MESSAGE_MESSAGE_KEY,
  COWORKER_ACCESS_PENDING_MESSAGE_KEY,
  VENDOR_GRANT_PENDING_MESSAGE_KEY,
} from "@sokosumi/utils";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import prisma from "@/lib/db/prisma";
import * as networkConfig from "@/lib/network";
import {
  expectBackgroundProbe,
  probeBackgroundFailure,
} from "@/test/background-probe";
import { coreLogEvents, expectCoreLogWhys } from "@/test/core-log";
import { inRequest } from "@/test/in-request";
import {
  type CreateNotificationInput,
  createNotification,
  deletePendingCoworkerAccessNotifications,
  deletePendingVendorGrantNotifications,
  publishClearedNotifications,
  publishNotificationRow,
  resolveDelivery,
} from "./notifications";

const {
  publishNotificationEventMock,
  userFindUniqueMock,
  notificationFindManyMock,
  findPassedRowsMock,
} = vi.hoisted(() => ({
  publishNotificationEventMock: vi.fn(),
  userFindUniqueMock: vi.fn(),
  notificationFindManyMock: vi.fn(),
  findPassedRowsMock: vi.fn(),
}));

vi.mock("@/helpers/chat-thread-reply-notifications", () => ({
  findThreadReplyRowsPassedByRoomRead: (...args: unknown[]) =>
    findPassedRowsMock(...args),
}));

vi.mock("@/lib/ably/publish", () => ({
  publishChatRoomsChanged: vi.fn(),
  publishNotificationEvent: publishNotificationEventMock,
}));

/** `createManyAndReturn` over one row, answered by the `create` mock. */
const { insertThrough } = vi.hoisted(() => ({
  insertThrough:
    (create: (args: { data: unknown }) => unknown) =>
    async ({ data }: { data: unknown[] }) => {
      try {
        return [await create({ data: data[0] })];
      } catch (error) {
        if ((error as { code?: string }).code === "P2002") return [];
        throw error;
      }
    },
}));

vi.mock("@/lib/db/prisma", () => {
  const create = vi.fn();
  return {
    default: {
      user: {
        findUnique: userFindUniqueMock,
      },
      notification: {
        create,
        createManyAndReturn: insertThrough(create),
        findFirst: vi.fn(),
        findUnique: vi.fn(),
        findMany: notificationFindManyMock,
      },
    },
  };
});

const { captureExceptionMock } = vi.hoisted(() => ({
  captureExceptionMock: vi.fn(),
}));

vi.mock("@sentry/node", () => ({
  captureException: (...args: unknown[]) => captureExceptionMock(...args),
}));

const { dispatchNotificationEmailMock, cancelNotificationEmailsMock } =
  vi.hoisted(() => ({
    dispatchNotificationEmailMock: vi.fn(),
    cancelNotificationEmailsMock: vi.fn(),
  }));

vi.mock("@/helpers/notification-email-dispatch", () => ({
  EMAILED_NOTIFICATION_COLUMNS: {
    id: true,
    emailId: true,
    emailScheduledAt: true,
  },
  dispatchNotificationEmail: (...args: unknown[]) =>
    dispatchNotificationEmailMock(...args),
  cancelNotificationEmails: (...args: unknown[]) =>
    cancelNotificationEmailsMock(...args),
}));

vi.mock("@vercel/functions", () => ({
  waitUntil: vi.fn((promise: Promise<unknown>) => promise),
}));

const { schedulePublishMock } = vi.hoisted(() => ({
  schedulePublishMock: vi.fn(),
}));
vi.mock("@/helpers/notification-publish-queue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./notification-publish-queue")>()),
  scheduleNotificationPublish: schedulePublishMock,
}));

const CREATED_AT = new Date("2026-06-18T09:00:00.000Z");
const READ_AT = new Date("2026-06-18T09:30:00.000Z");
const TASK_KIND = NotificationKind.TASK;

const notificationInput: CreateNotificationInput = {
  userId: "user_123",
  kind: TASK_KIND,
  referenceId: "task_123",
  eventId: "task_event_123",
  messageKey: "Notifications.Task.completed",
  messageParams: {
    coworkerName: "Ada",
    taskName: "Market Analysis",
  },
  metadata: {
    projectId: "project_123",
  },
};

function createNotificationRecord(
  overrides: Partial<Notification> = {},
): Notification {
  return {
    id: "notification_123",
    userId: notificationInput.userId,
    workspaceId: null,
    organizationId: null,
    kind: notificationInput.kind,
    referenceId: notificationInput.referenceId,
    eventId: notificationInput.eventId,
    messageKey: notificationInput.messageKey,
    messageParams: JSON.stringify(notificationInput.messageParams),
    metadata: JSON.stringify(notificationInput.metadata),
    isRead: false,
    readAt: null,
    createdAt: CREATED_AT,
    network: null,
    inApp: true,
    emailId: null,
    emailScheduledAt: null,
    publishId: null,
    publishPush: null,
    publishCreated: null,
    publishQueuedAt: null,
    publishNextAttemptAt: null,
    ...overrides,
  };
}

function createPrismaMock() {
  const create = vi.fn();
  return {
    projectSeoAnalysis: { findFirst: vi.fn() },
    projectSeoObservation: { findFirst: vi.fn().mockResolvedValue(null) },
    $executeRaw: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn().mockResolvedValue([]),
    notification: {
      create,
      createManyAndReturn: insertThrough(create),
      findFirst: vi.fn(),
      findMany: notificationFindManyMock,
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      upsert: vi.fn(),
      deleteMany: vi.fn(),
    },
    workspace: {
      findFirst: vi.fn().mockResolvedValue({ id: "workspace_123" }),
    },
  };
}

function createUniqueViolation() {
  return Object.assign(new Error("Unique constraint failed"), {
    code: "P2002",
  });
}

describe("createNotification", () => {
  it.each(["failed", "requested", "completed"])(
    "keeps a %s import eligible for a later lookup without promising a ready report",
    async (status) => {
      const db = createPrismaMock();
      db.projectSeoAnalysis.findFirst.mockResolvedValue({ status });
      db.notification.create.mockResolvedValue(createNotificationRecord());
      await createNotification(
        { ...notificationInput, workspaceId: "workspace_123" },
        db as unknown as typeof prisma,
      );
      const { metadata, messageParams } =
        db.notification.create.mock.calls[0][0].data;
      expect(JSON.parse(metadata).seoResult).toBeNull();
      expect(JSON.parse(messageParams).seoResult).not.toBe(true);
    },
  );
  it("marks a completed SEO analysis for its own workspace without exposing its audit id", async () => {
    const db = createPrismaMock();
    db.projectSeoAnalysis.findFirst.mockResolvedValue({
      id: "private-analysis-id",
      status: "completed",
    });
    db.projectSeoObservation.findFirst.mockResolvedValue({ id: "imported" });
    db.notification.create.mockResolvedValue(createNotificationRecord());
    await createNotification(
      { ...notificationInput, workspaceId: "workspace_123" },
      db as unknown as typeof prisma,
    );
    const where = db.projectSeoAnalysis.findFirst.mock.calls[0]?.[0]?.where;
    expect(where).toEqual({
      taskId: notificationInput.referenceId,
      OR: [
        {
          audit: {
            workspaceId: "workspace_123",
            deletedAt: null,
            archivedAt: null,
          },
        },
        { project: { workspaceId: "workspace_123" } },
      ],
    });
    const { metadata, messageParams } =
      db.notification.create.mock.calls[0][0].data;
    expect(JSON.parse(metadata)).toEqual({
      projectId: "project_123",
      seoResult: true,
    });
    expect(JSON.parse(messageParams).seoResult).toBe(true);
    expect(metadata).not.toContain("private-analysis-id");
  });

  it("creates a notification and serializes structured fields", async () => {
    publishNotificationEventMock.mockResolvedValue(undefined);
    const notification = createNotificationRecord();
    const prismaMock = createPrismaMock();
    prismaMock.notification.create.mockResolvedValue(notification);

    const result = await createNotification(
      notificationInput,
      prismaMock as unknown as typeof prisma,
    );

    expect(result).toEqual({ notification, created: true });
    expect(prismaMock.notification.create).toHaveBeenCalledWith({
      data: {
        userId: notificationInput.userId,
        kind: notificationInput.kind,
        referenceId: notificationInput.referenceId,
        eventId: notificationInput.eventId,
        messageKey: notificationInput.messageKey,
        messageParams: JSON.stringify(notificationInput.messageParams),
        metadata: JSON.stringify(notificationInput.metadata),
        inApp: true,
        publishId: expect.any(String),
        publishPush: false,
        publishCreated: true,
        publishQueuedAt: expect.any(Date),
        publishNextAttemptAt: expect.any(Date),
      },
    });
    expect(schedulePublishMock).toHaveBeenCalledWith(notification.id);
    expect(publishNotificationEventMock).not.toHaveBeenCalled();
    expect(prismaMock.notification.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.notification.upsert).not.toHaveBeenCalled();
  });

  it("persists the workspace scope used for access cleanup", async () => {
    const notification = createNotificationRecord({
      workspaceId: "11111111-1111-7111-8111-111111111111",
    });
    const prismaMock = createPrismaMock();
    prismaMock.notification.create.mockResolvedValue(notification);

    await createNotification(
      {
        ...notificationInput,
        workspaceId: "11111111-1111-7111-8111-111111111111",
      },
      prismaMock as unknown as typeof prisma,
    );

    expect(prismaMock.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        workspaceId: "11111111-1111-7111-8111-111111111111",
      }),
    });
  });

  it("retains one durable publication revision after an outbox handoff retry", async () => {
    const queued = createNotificationRecord({
      publishId: "stable-publication-revision",
      publishQueuedAt: CREATED_AT,
      publishNextAttemptAt: CREATED_AT,
    });
    vi.mocked(prisma.notification.create).mockRejectedValueOnce(
      createUniqueViolation(),
    );
    vi.mocked(prisma.notification.findFirst).mockResolvedValueOnce(queued);
    schedulePublishMock.mockClear();
    publishNotificationEventMock.mockClear();

    const result = await createNotification(notificationInput);

    expect(result).toEqual({ notification: queued, created: false });
    expect(result.notification.publishId).toBe("stable-publication-revision");
    expect(schedulePublishMock).not.toHaveBeenCalled();
    expect(publishNotificationEventMock).not.toHaveBeenCalled();
  });

  it("returns the existing row unchanged on duplicate emits", async () => {
    publishNotificationEventMock.mockClear();
    const existing = createNotificationRecord({
      messageParams: JSON.stringify({ jobName: "Original job name" }),
      metadata: JSON.stringify({ agentId: "original_agent" }),
      createdAt: new Date("2026-06-18T08:00:00.000Z"),
    });
    const prismaMock = createPrismaMock();
    prismaMock.notification.create.mockRejectedValue(createUniqueViolation());
    prismaMock.notification.findFirst.mockResolvedValue(existing);

    const result = await createNotification(
      {
        ...notificationInput,
        messageParams: { jobName: "Changed job name" },
        metadata: { agentId: "changed_agent" },
      },
      prismaMock as unknown as typeof prisma,
    );

    expect(result).toEqual({ notification: existing, created: false });
    expect(publishNotificationEventMock).not.toHaveBeenCalled();
    expect(prismaMock.notification.findFirst).toHaveBeenCalledWith({
      where: {
        userId: notificationInput.userId,
        kind: notificationInput.kind,
        referenceId: notificationInput.referenceId,
        eventId: notificationInput.eventId,
        messageKey: notificationInput.messageKey,
        network: null,
      },
    });
    expect(prismaMock.notification.update).not.toHaveBeenCalled();
    expect(prismaMock.notification.upsert).not.toHaveBeenCalled();
  });

  it("creates a separate row when the message key differs for the same event", async () => {
    publishNotificationEventMock.mockClear();
    const existing = createNotificationRecord({
      messageKey: "Notifications.Task.completed",
    });
    const created = createNotificationRecord({
      id: "notification_456",
      messageKey: "Notifications.Task.outOfCredits",
    });
    const prismaMock = createPrismaMock();
    prismaMock.notification.create.mockResolvedValue(created);

    const result = await createNotification(
      {
        ...notificationInput,
        messageKey: "Notifications.Task.outOfCredits",
      },
      prismaMock as unknown as typeof prisma,
    );

    expect(result).toEqual({ notification: created, created: true });
    expect(prismaMock.notification.create).toHaveBeenCalledWith({
      data: {
        userId: notificationInput.userId,
        kind: notificationInput.kind,
        referenceId: notificationInput.referenceId,
        eventId: notificationInput.eventId,
        messageKey: "Notifications.Task.outOfCredits",
        messageParams: JSON.stringify(notificationInput.messageParams),
        metadata: JSON.stringify(notificationInput.metadata),
        inApp: true,
        publishId: expect.any(String),
        publishPush: false,
        publishCreated: true,
        publishQueuedAt: expect.any(Date),
        publishNextAttemptAt: expect.any(Date),
      },
    });
    expect(schedulePublishMock).toHaveBeenCalledWith(created.id);
    expect(prismaMock.notification.findFirst).not.toHaveBeenCalled();
    expect(existing.messageKey).toBe("Notifications.Task.completed");
  });

  it("preserves read state when a duplicate emit arrives after mark-read", async () => {
    publishNotificationEventMock.mockClear();
    const existing = createNotificationRecord({
      isRead: true,
      readAt: READ_AT,
    });
    const prismaMock = createPrismaMock();
    prismaMock.notification.create.mockRejectedValue(createUniqueViolation());
    prismaMock.notification.findFirst.mockResolvedValue(existing);

    const result = await createNotification(
      notificationInput,
      prismaMock as unknown as typeof prisma,
    );

    expect(result.notification.isRead).toBe(true);
    expect(result.notification.readAt).toBe(READ_AT);
    expect(result.created).toBe(false);
    expect(publishNotificationEventMock).not.toHaveBeenCalled();
    expect(prismaMock.notification.update).not.toHaveBeenCalled();
    expect(prismaMock.notification.upsert).not.toHaveBeenCalled();
  });
});

describe("createNotification push gating", () => {
  beforeEach(() => {
    schedulePublishMock.mockClear();
    // mockReset, not mockClear: these cases arm rejections and differing
    // resolved values, so a leftover implementation would leak forward and
    // let a later case pass on the previous case's publish.
    userFindUniqueMock.mockReset();
    publishNotificationEventMock.mockReset();
    publishNotificationEventMock.mockResolvedValue(undefined);
  });

  /** The reader's account row, as the delivery read selects it. */
  function mockReader({
    pushOptIn = true,
    preferences = [],
  }: {
    pushOptIn?: boolean;
    preferences?: {
      category: string;
      channel: string;
      enabled: boolean;
    }[];
  } = {}) {
    userFindUniqueMock.mockResolvedValue({
      pushOptIn,
      notificationPreferences: preferences,
    });
  }

  /**
   * The banner is off until a reader asks for it, so a test about the push
   * gate says which row asked. The gate under test is the account-wide opt-in,
   * and a row that never asked would hide it behind a second answer.
   */
  function bannerOn(category: string) {
    return [{ category, channel: "OS_BANNER", enabled: true }];
  }

  const chatInput: CreateNotificationInput = {
    ...notificationInput,
    kind: NotificationKind.CHAT,
    referenceId: "room_123",
    eventId: "chat_message_123",
    messageKey: "Notifications.Chat.mentioned",
    messageParams: { senderName: "Alice", roomName: "General" },
    metadata: { roomId: "room_123" },
  };

  function createChatRecord(): Notification {
    return createNotificationRecord({
      kind: chatInput.kind,
      referenceId: chatInput.referenceId,
      eventId: chatInput.eventId,
      messageKey: chatInput.messageKey,
      messageParams: JSON.stringify(chatInput.messageParams),
      metadata: JSON.stringify(chatInput.metadata),
    });
  }

  it.each([false, true])(
    "keeps enabled direct channels missing from mention delivery (mention toast: %s)",
    async (mentionToast) => {
      mockReader({
        preferences: [
          {
            category: "CHAT_MENTION",
            channel: "IN_APP",
            enabled: mentionToast,
          },
          { category: "CHAT_MENTION", channel: "OS_BANNER", enabled: false },
          { category: "CHAT_MENTION", channel: "EMAIL", enabled: false },
          { category: "CHAT_DIRECT_MESSAGE", channel: "IN_APP", enabled: true },
          {
            category: "CHAT_DIRECT_MESSAGE",
            channel: "OS_BANNER",
            enabled: true,
          },
          { category: "CHAT_DIRECT_MESSAGE", channel: "EMAIL", enabled: true },
        ],
      });
      expect(
        await resolveDelivery({
          ...chatInput,
          messageKey: "Notifications.Chat.directMessage",
          suppressMentionDelivery: true,
        }),
      ).toEqual({ inApp: !mentionToast, osBanner: true, email: true });
    },
  );

  it("does not duplicate direct channels already delivered by a mention", async () => {
    mockReader({
      preferences: [
        ...["CHAT_MENTION", "CHAT_DIRECT_MESSAGE"].flatMap((category) =>
          ["IN_APP", "OS_BANNER", "EMAIL"].map((channel) => ({
            category,
            channel,
            enabled: true,
          })),
        ),
      ],
    });
    expect(
      await resolveDelivery({
        ...chatInput,
        messageKey: "Notifications.Chat.directMessage",
        suppressMentionDelivery: true,
      }),
    ).toEqual({ inApp: false, osBanner: false, email: false });
  });

  it("queues push for a chat notification when the user opted in", async () => {
    const prismaMock = createPrismaMock();
    prismaMock.notification.create.mockResolvedValue(createChatRecord());
    mockReader({ pushOptIn: true, preferences: bannerOn("CHAT_MENTION") });

    await createNotification(chatInput, prismaMock as unknown as typeof prisma);

    expect(prismaMock.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ publishPush: true }),
      }),
    );
    expect(userFindUniqueMock).toHaveBeenCalledWith({
      where: { id: chatInput.userId },
      select: {
        pushOptIn: true,
        notificationPreferences: {
          select: { category: true, channel: true, enabled: true },
        },
      },
    });
  });

  it("does not push a chat notification when the user did not opt in", async () => {
    const prismaMock = createPrismaMock();
    prismaMock.notification.create.mockResolvedValue(createChatRecord());
    mockReader({ pushOptIn: false });

    await createNotification(chatInput, prismaMock as unknown as typeof prisma);

    expect(prismaMock.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ publishPush: false }),
      }),
    );
  });

  /**
   * A caller that already asked hands the answer in, and this must not ask
   * again. The follow-up sync reads delivery to decide whether a reminder is
   * worth writing at all, and a second read could disagree with the first.
   *
   * The reader here wants the banner, and the answer handed in is the quieter
   * one. A test that went the other way would be asserting that an override
   * can push to someone who opted out, which is the one thing an override must
   * never be used for.
   */
  it("uses the delivery the caller resolved instead of reading again", async () => {
    const prismaMock = createPrismaMock();
    prismaMock.notification.create.mockResolvedValue(createChatRecord());
    // Reading the reader would answer `{ inApp: true, osBanner: true, email: false }`, so
    // every assertion below fails if this asks rather than uses what it was
    // handed.
    mockReader({ pushOptIn: true, preferences: bannerOn("CHAT_MENTION") });

    await createNotification(
      chatInput,
      prismaMock as unknown as typeof prisma,
      { inApp: false, osBanner: false, email: false },
    );

    expect(userFindUniqueMock).not.toHaveBeenCalled();
    expect(prismaMock.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ inApp: false }),
      }),
    );
    // Nothing to render and nothing to interrupt with, so nothing published.
    expect(schedulePublishMock).not.toHaveBeenCalled();
  });

  // Every kind pushes now, not chat alone, so the gate is the opt-in and
  // nothing else. Listed rather than derived from the enum: a kind added later
  // should fail this list and make someone decide whether it pushes.
  const NON_CHAT_KINDS = [
    NotificationKind.JOB,
    NotificationKind.TASK,
    NotificationKind.SYSTEM,
    NotificationKind.BILLING,
  ] as const;

  /**
   * The row each kind lands on with this input's message key. A billing key
   * the delivery module does not list as attention is an update (SOK-932).
   * Jobs have no row, since SOK-930 retired theirs along with the
   * notifications that used them.
   */
  const KIND_CATEGORY: Partial<Record<NotificationKind, string>> = {
    [NotificationKind.TASK]: "TASK_COMPLETED",
    [NotificationKind.SYSTEM]: "SYSTEM",
    [NotificationKind.BILLING]: "BILLING_UPDATE",
  };

  for (const kind of NON_CHAT_KINDS) {
    it(`queues push for a ${kind} notification when the user opted in`, async () => {
      const prismaMock = createPrismaMock();
      prismaMock.notification.create.mockResolvedValue(
        createNotificationRecord({ kind }),
      );
      const category = KIND_CATEGORY[kind];
      mockReader({
        pushOptIn: true,
        preferences: category ? bannerOn(category) : [],
      });

      await createNotification(
        { ...notificationInput, kind },
        prismaMock as unknown as typeof prisma,
      );

      expect(prismaMock.notification.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ publishPush: true }),
        }),
      );
    });

    it(`does not push a ${kind} notification when the user did not opt in`, async () => {
      const prismaMock = createPrismaMock();
      prismaMock.notification.create.mockResolvedValue(
        createNotificationRecord({ kind }),
      );
      mockReader({ pushOptIn: false });

      await createNotification(
        { ...notificationInput, kind },
        prismaMock as unknown as typeof prisma,
      );

      expect(prismaMock.notification.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ publishPush: false }),
        }),
      );
    });
  }

  it("does not push when the user row is missing", async () => {
    const prismaMock = createPrismaMock();
    prismaMock.notification.create.mockResolvedValue(createChatRecord());
    userFindUniqueMock.mockResolvedValue(null);

    await createNotification(chatInput, prismaMock as unknown as typeof prisma);

    expect(prismaMock.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ publishPush: false }),
      }),
    );
  });

  it("reads opt-in off the global client, never the caller's transaction client", async () => {
    // Shaped like a Prisma.TransactionClient handed in by a caller mid-transaction.
    // A read on this client that fails would abort the transaction and lose the
    // row we just created, so the opt-in read must not touch it at all.
    const create = vi.fn().mockResolvedValue(createChatRecord());
    const txMock = {
      notification: {
        create,
        createManyAndReturn: insertThrough(create),
        findUnique: vi.fn(),
      },
    };
    mockReader({ pushOptIn: true, preferences: bannerOn("CHAT_MENTION") });

    const result = await createNotification(
      chatInput,
      txMock as unknown as typeof prisma,
    );

    expect(result.created).toBe(true);
    expect(txMock.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ publishPush: true }),
      }),
    );
    expect(userFindUniqueMock).toHaveBeenCalledTimes(1);
  });

  it("keeps the notification row when the push-gated publish fails", async () => {
    publishNotificationEventMock.mockRejectedValue(new Error("ably down"));
    const notification = createChatRecord();
    const prismaMock = createPrismaMock();
    prismaMock.notification.create.mockResolvedValue(notification);
    mockReader({ pushOptIn: true });

    await expect(
      createNotification(chatInput, prismaMock as unknown as typeof prisma),
    ).resolves.toEqual({ notification, created: true });
  });

  it("stores the notification unseen when the reader silenced the category in the app", async () => {
    const prismaMock = createPrismaMock();
    prismaMock.notification.create.mockResolvedValue(
      createNotificationRecord({ inApp: false }),
    );
    mockReader({
      preferences: [
        { category: "TASK_COMPLETED", channel: "IN_APP", enabled: false },
        { category: "TASK_COMPLETED", channel: "OS_BANNER", enabled: true },
      ],
    });

    await createNotification(
      notificationInput,
      prismaMock as unknown as typeof prisma,
    );

    // Still written, so a later duplicate emit stays a no-op and the row can
    // still be deleted by reference. Hidden, not dropped.
    expect(prismaMock.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ inApp: false }),
      }),
    );
    // The banner survives the in-app choice: they are separate columns.
    expect(prismaMock.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ publishPush: true }),
      }),
    );
  });

  it("keeps a notification in the app when the reader silenced only its banner", async () => {
    const prismaMock = createPrismaMock();
    prismaMock.notification.create.mockResolvedValue(
      createNotificationRecord(),
    );
    mockReader({
      preferences: [
        { category: "TASK_COMPLETED", channel: "OS_BANNER", enabled: false },
      ],
    });

    await createNotification(
      notificationInput,
      prismaMock as unknown as typeof prisma,
    );

    expect(prismaMock.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ inApp: true }),
      }),
    );
    // An open tab renders its own banner from this event, so the answer has to
    // ride the payload and not only the push extras.
    expect(prismaMock.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ publishPush: false }),
      }),
    );
  });

  it("splits the chat rows, so muting mentions leaves direct messages alone", async () => {
    const prismaMock = createPrismaMock();
    prismaMock.notification.create.mockResolvedValue(createChatRecord());
    mockReader({
      preferences: [
        { category: "CHAT_MENTION", channel: "IN_APP", enabled: false },
        { category: "CHAT_MENTION", channel: "OS_BANNER", enabled: false },
        ...bannerOn("CHAT_DIRECT_MESSAGE"),
      ],
    });

    await createNotification(
      {
        ...chatInput,
        messageKey: "Notifications.Chat.directMessage",
      },
      prismaMock as unknown as typeof prisma,
    );

    expect(prismaMock.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ publishPush: true }),
      }),
    );
  });

  it("does not publish a notification the reader silenced on both channels", async () => {
    const prismaMock = createPrismaMock();
    prismaMock.notification.create.mockResolvedValue(
      createNotificationRecord({ inApp: false }),
    );
    mockReader({
      preferences: [
        { category: "TASK_COMPLETED", channel: "IN_APP", enabled: false },
        { category: "TASK_COMPLETED", channel: "OS_BANNER", enabled: false },
      ],
    });

    await createNotification(
      notificationInput,
      prismaMock as unknown as typeof prisma,
    );

    // Nothing to render and nothing to interrupt with, so the publish would be
    // an Ably message no client acts on.
    expect(schedulePublishMock).not.toHaveBeenCalled();
  });

  it("queues unknown push consent for retry when the opt-in read fails", async () => {
    expectCoreLogWhys(
      "error",
      "Failed to read the notification preferences; skipping push",
      ["Reading the user's notification preferences failed"],
      ["db down"],
    );
    const notification = createChatRecord();
    const prismaMock = createPrismaMock();
    prismaMock.notification.create.mockResolvedValue(notification);
    userFindUniqueMock.mockRejectedValue(new Error("db down"));

    await expect(
      createNotification(chatInput, prismaMock as unknown as typeof prisma),
    ).resolves.toEqual({ notification, created: true });
    // Push is additive: a consent-read failure must not cost the in-app toast
    // or the live Notification Center event (ADR-0022).
    expect(prismaMock.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ publishPush: null }),
      }),
    );
  });
});

describe("createNotification email", () => {
  beforeEach(() => {
    userFindUniqueMock.mockReset();
    dispatchNotificationEmailMock.mockReset();
    publishNotificationEventMock.mockReset();
    publishNotificationEventMock.mockResolvedValue(undefined);
  });

  it("hands the row to the email dispatch as background work, so a failure inside it is not put on the request's event", async () => {
    expectBackgroundProbe("dispatchNotificationEmail");
    dispatchNotificationEmailMock.mockImplementationOnce(async () =>
      probeBackgroundFailure("dispatchNotificationEmail"),
    );
    const prismaMock = createPrismaMock();
    prismaMock.notification.create.mockResolvedValue(
      createNotificationRecord(),
    );

    await inRequest(() =>
      createNotification(
        notificationInput,
        prismaMock as unknown as typeof prisma,
        { inApp: true, osBanner: false, email: true },
      ),
    );
  });

  it("hands a new row to the email dispatch when the delivery says inbox", async () => {
    const notification = createNotificationRecord();
    const prismaMock = createPrismaMock();
    prismaMock.notification.create.mockResolvedValue(notification);

    await createNotification(
      notificationInput,
      prismaMock as unknown as typeof prisma,
      { inApp: true, osBanner: false, email: true },
    );

    expect(dispatchNotificationEmailMock).toHaveBeenCalledWith(notification);
  });

  it("dispatches no email when the delivery says no inbox", async () => {
    const prismaMock = createPrismaMock();
    prismaMock.notification.create.mockResolvedValue(
      createNotificationRecord(),
    );

    await createNotification(
      notificationInput,
      prismaMock as unknown as typeof prisma,
      { inApp: true, osBanner: false, email: false },
    );

    expect(dispatchNotificationEmailMock).not.toHaveBeenCalled();
  });

  /**
   * A finished task emails by default (SOK-1090), so a reader who stored
   * nothing gets the email, and one who turned that cell off does not.
   */
  it("mails a finished task to a reader who stored nothing", async () => {
    userFindUniqueMock.mockResolvedValue({
      pushOptIn: false,
      notificationPreferences: [],
    });
    const notification = createNotificationRecord();
    const prismaMock = createPrismaMock();
    prismaMock.notification.create.mockResolvedValue(notification);

    await createNotification(
      notificationInput,
      prismaMock as unknown as typeof prisma,
    );

    expect(dispatchNotificationEmailMock).toHaveBeenCalledWith(notification);
  });

  it("dispatches no email when the reader turned that cell off", async () => {
    userFindUniqueMock.mockResolvedValue({
      pushOptIn: false,
      notificationPreferences: [
        { category: "TASK_COMPLETED", channel: "EMAIL", enabled: false },
      ],
    });
    const prismaMock = createPrismaMock();
    prismaMock.notification.create.mockResolvedValue(
      createNotificationRecord(),
    );

    await createNotification(
      notificationInput,
      prismaMock as unknown as typeof prisma,
    );

    expect(dispatchNotificationEmailMock).not.toHaveBeenCalled();
  });

  it("dispatches no email for a duplicate emit, since the first one was mailed", async () => {
    const prismaMock = createPrismaMock();
    prismaMock.notification.create.mockRejectedValue(createUniqueViolation());
    prismaMock.notification.findFirst.mockResolvedValue(
      createNotificationRecord(),
    );

    await createNotification(
      notificationInput,
      prismaMock as unknown as typeof prisma,
      { inApp: true, osBanner: false, email: true },
    );

    expect(dispatchNotificationEmailMock).not.toHaveBeenCalled();
  });

  /**
   * The other task updates mail by default like the finish before them, so a
   * reader who stored nothing still hears that a task died or healed
   * (SOK-1142).
   */
  it("mails a task update to a reader who stored nothing", async () => {
    userFindUniqueMock.mockResolvedValue({
      pushOptIn: false,
      notificationPreferences: [],
    });
    const notification = createNotificationRecord();
    const prismaMock = createPrismaMock();
    prismaMock.notification.create.mockResolvedValue(notification);

    await createNotification(
      {
        ...notificationInput,
        messageKey: "Notifications.Task.canceled",
      },
      prismaMock as unknown as typeof prisma,
    );

    expect(dispatchNotificationEmailMock).toHaveBeenCalledWith(notification);
  });

  /**
   * The room's email waits to be asked for, so a reader who stored nothing is
   * not mailed about every room they are in; one who turned the row on is
   * (SOK-1142).
   */
  it("mails a room message only once the reader turned that cell on", async () => {
    userFindUniqueMock.mockResolvedValue({
      pushOptIn: false,
      notificationPreferences: [],
    });
    const prismaMock = createPrismaMock();
    prismaMock.notification.create.mockResolvedValue(
      createNotificationRecord(),
    );

    await createNotification(
      {
        ...notificationInput,
        kind: NotificationKind.CHAT,
        referenceId: "room_123",
        eventId: "message_123",
        messageKey: CHAT_ROOM_MESSAGE_MESSAGE_KEY,
        messageParams: { roomName: "Design" },
      },
      prismaMock as unknown as typeof prisma,
    );

    expect(dispatchNotificationEmailMock).not.toHaveBeenCalled();

    userFindUniqueMock.mockResolvedValue({
      pushOptIn: false,
      notificationPreferences: [
        { category: "CHAT_ROOM_MESSAGE", channel: "EMAIL", enabled: true },
      ],
    });

    await createNotification(
      {
        ...notificationInput,
        kind: NotificationKind.CHAT,
        referenceId: "room_123",
        eventId: "message_124",
        messageKey: CHAT_ROOM_MESSAGE_MESSAGE_KEY,
        messageParams: { roomName: "Design" },
      },
      prismaMock as unknown as typeof prisma,
    );

    expect(dispatchNotificationEmailMock).toHaveBeenCalledTimes(1);
  });
});

describe("deletePendingVendorGrantNotifications", () => {
  beforeEach(() => {
    cancelNotificationEmailsMock.mockReset();
  });

  it("deletes SYSTEM pending vendor-grant notifications for the grant id", async () => {
    const prismaMock = createPrismaMock();
    prismaMock.notification.deleteMany.mockResolvedValue({ count: 2 });

    await expect(
      deletePendingVendorGrantNotifications(
        "grant_123",
        prismaMock as unknown as typeof prisma,
      ),
    ).resolves.toBe(2);

    expect(prismaMock.notification.deleteMany).toHaveBeenCalledWith({
      where: {
        referenceId: "grant_123",
        messageKey: VENDOR_GRANT_PENDING_MESSAGE_KEY,
        kind: NotificationKind.SYSTEM,
      },
    });
  });

  it("takes the emails back as background work, so a failure inside it is not put on the request's event", async () => {
    expectBackgroundProbe("cancelNotificationEmails");
    cancelNotificationEmailsMock.mockImplementationOnce(async () =>
      probeBackgroundFailure("cancelNotificationEmails"),
    );
    const prismaMock = createPrismaMock();
    prismaMock.notification.findMany.mockResolvedValue([
      {
        id: "notification_admin",
        emailId: "email_admin",
        emailScheduledAt: new Date("2026-09-19T10:05:00.000Z"),
      },
    ]);
    prismaMock.notification.deleteMany.mockResolvedValue({ count: 1 });

    await inRequest(() =>
      deletePendingVendorGrantNotifications(
        "grant_123",
        prismaMock as unknown as typeof prisma,
      ),
    );
  });

  it("takes back the emails still scheduled for the rows it deletes", async () => {
    const prismaMock = createPrismaMock();
    const scheduled = [
      {
        id: "notification_admin",
        emailId: "email_admin",
        emailScheduledAt: new Date("2026-09-19T10:05:00.000Z"),
      },
    ];
    prismaMock.notification.findMany.mockResolvedValue(scheduled);
    prismaMock.notification.deleteMany.mockResolvedValue({ count: 1 });

    await deletePendingVendorGrantNotifications(
      "grant_123",
      prismaMock as unknown as typeof prisma,
    );

    // Read before the delete: after it there is nothing left to name.
    expect(prismaMock.notification.findMany).toHaveBeenCalledWith({
      where: {
        referenceId: "grant_123",
        messageKey: VENDOR_GRANT_PENDING_MESSAGE_KEY,
        kind: NotificationKind.SYSTEM,
        emailScheduledAt: { not: null },
      },
      select: { id: true, emailId: true, emailScheduledAt: true },
    });
    expect(
      prismaMock.notification.findMany.mock.invocationCallOrder[0],
    ).toBeLessThan(
      prismaMock.notification.deleteMany.mock.invocationCallOrder[0] ??
        Number.POSITIVE_INFINITY,
    );
    expect(cancelNotificationEmailsMock).toHaveBeenCalledWith(scheduled);
  });

  // The dispatcher writes a row's email with an `isRead: false` of its own.
  // A read that runs before the rows are locked can miss a write that lands
  // right after it, and the reader is then mailed about a resolved request.
  it("waits for the rows' locks before it reads their emails", async () => {
    const prismaMock = createPrismaMock();
    let releaseLock: () => void = () => {};
    const locked = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });

    prismaMock.notification.updateMany.mockImplementationOnce(async () => {
      await locked;
      return { count: 1 };
    });
    prismaMock.notification.deleteMany.mockResolvedValue({ count: 1 });

    const pending = deletePendingVendorGrantNotifications(
      "grant_123",
      prismaMock as unknown as typeof prisma,
    );

    await Promise.resolve();

    // Held, not merely called earlier: an `updateMany` nothing waits for is a
    // Prisma promise that never runs, and the rows would be read unlocked.
    expect(prismaMock.notification.findMany).not.toHaveBeenCalled();

    releaseLock();
    await pending;

    expect(prismaMock.notification.updateMany).toHaveBeenCalledWith({
      where: {
        referenceId: "grant_123",
        messageKey: VENDOR_GRANT_PENDING_MESSAGE_KEY,
        kind: NotificationKind.SYSTEM,
      },
      data: { isRead: true },
    });
    expect(prismaMock.notification.findMany).toHaveBeenCalled();
  });

  it("returns zero when no matching notifications exist", async () => {
    const prismaMock = createPrismaMock();
    prismaMock.notification.deleteMany.mockResolvedValue({ count: 0 });

    await expect(
      deletePendingVendorGrantNotifications(
        "grant_missing",
        prismaMock as unknown as typeof prisma,
      ),
    ).resolves.toBe(0);
  });
});

describe("deletePendingCoworkerAccessNotifications", () => {
  it("deletes SYSTEM pending coworker-access notifications for the access id", async () => {
    const prismaMock = createPrismaMock();
    prismaMock.notification.deleteMany.mockResolvedValue({ count: 1 });

    await expect(
      deletePendingCoworkerAccessNotifications(
        "access_123",
        prismaMock as unknown as typeof prisma,
      ),
    ).resolves.toBe(1);

    expect(prismaMock.notification.deleteMany).toHaveBeenCalledWith({
      where: {
        referenceId: "access_123",
        messageKey: COWORKER_ACCESS_PENDING_MESSAGE_KEY,
        kind: NotificationKind.SYSTEM,
      },
    });
  });
});

/**
 * How many messages are waiting for the reader in a room, sent with every
 * chat notification so a banner standing for the whole room can say so.
 *
 * The banner replaces the one before it, and the service worker can query
 * nothing, so the number has to arrive with the payload (ADR-0023).
 */
describe("chat room arrival count", () => {
  beforeEach(() => {
    userFindUniqueMock.mockReset();
    userFindUniqueMock.mockResolvedValue({
      pushOptIn: true,
      notificationPreferences: [],
    });
    publishNotificationEventMock.mockReset();
    publishNotificationEventMock.mockResolvedValue(undefined);
    notificationFindManyMock.mockReset();
    notificationFindManyMock.mockResolvedValue([]);
    findPassedRowsMock.mockReset().mockResolvedValue([]);
  });

  const chatInput: CreateNotificationInput = {
    ...notificationInput,
    kind: NotificationKind.CHAT,
    referenceId: "room_123",
    eventId: "chat_message_123",
    messageKey: "Notifications.Chat.mentioned",
    messageParams: { authorName: "Alice", roomName: "General" },
    metadata: { roomId: "room_123" },
  };

  function chatRecord(overrides: Partial<Notification> = {}): Notification {
    return createNotificationRecord({
      kind: chatInput.kind,
      referenceId: chatInput.referenceId,
      eventId: chatInput.eventId,
      messageKey: chatInput.messageKey,
      messageParams: JSON.stringify(chatInput.messageParams),
      metadata: JSON.stringify(chatInput.metadata),
      ...overrides,
    });
  }

  /** The count the publish carried, or undefined when it carried none. */
  function publishedGroupCount(): unknown {
    const call = publishNotificationEventMock.mock.calls.at(-1)?.[0] as
      | { notification: Record<string, unknown> }
      | undefined;
    return call?.notification.groupCount;
  }

  /**
   * A room's messages are counted onto one row, so counting rows would read
   * eleven messages and a mention as two. The row says what it stands for.
   */
  it("sums what each unread row in the room stands for", async () => {
    notificationFindManyMock.mockResolvedValue([
      {
        id: "counted_row",
        eventId: "first-message",
        inApp: true,
        metadata: null,
        messageParams: JSON.stringify({ roomName: "General", count: 4 }),
      },
      {
        id: "uncounted_row",
        eventId: "another-message",
        inApp: true,
        metadata: null,
        messageParams: JSON.stringify({ authorName: "Alice" }),
      },
    ]);
    const prismaMock = createPrismaMock();
    prismaMock.notification.create.mockResolvedValue(chatRecord());

    await publishNotificationRow(chatRecord(), {
      inApp: true,
      osBanner: true,
      email: false,
    });

    expect(publishedGroupCount()).toBe(5);
    expect(notificationFindManyMock).toHaveBeenCalledWith({
      where: {
        userId: chatInput.userId,
        kind: NotificationKind.CHAT,
        referenceId: chatInput.referenceId,
        isRead: false,
      },
      select: {
        id: true,
        messageKey: true,
        eventId: true,
        messageParams: true,
        inApp: true,
        metadata: true,
      },
    });
  });

  it.each([
    ["Notifications.Chat.directMessageFollowUp", true],
    ["Notifications.Chat.mentionedFollowUp", true],
    ["Notifications.Chat.directMessageFollowUp", false],
    ["Notifications.Chat.mentionedFollowUp", false],
  ])(
    "excludes %s reminders (inApp: %s) from message arrivals",
    async (messageKey, inApp) => {
      const source = chatRecord({
        id: "source_message",
        eventId: "source_message",
        messageKey: "Notifications.Chat.directMessage",
      });
      const reminder = chatRecord({
        id: "reminder",
        messageKey,
        inApp,
        metadata: null,
      });
      const nextMessage = chatRecord({
        id: "next_message",
        eventId: "next_message",
        messageKey: "Notifications.Chat.directMessage",
      });
      notificationFindManyMock.mockResolvedValue([
        source,
        reminder,
        nextMessage,
      ]);

      await publishNotificationRow(nextMessage, {
        inApp: true,
        osBanner: true,
        email: false,
      });

      expect(publishedGroupCount()).toBe(2);
    },
  );

  /**
   * SOK-1217. Room last-read leaves a Thread reply's row unread for its
   * Thread. Once the reader has opened the room past it, it is no arrival.
   */
  it("leaves out the Thread-reply rows Room last-read has passed", async () => {
    const passed = chatRecord({
      id: "passed_thread_reply",
      messageKey: "Notifications.Chat.mentioned",
    });
    const next = chatRecord({
      id: "next_message",
      messageKey: "Notifications.Chat.directMessage",
    });
    notificationFindManyMock.mockResolvedValue([passed, next]);
    findPassedRowsMock.mockResolvedValue([{ id: "passed_thread_reply" }]);

    await publishNotificationRow(next, {
      inApp: true,
      osBanner: true,
      email: false,
    });

    expect(publishedGroupCount()).toBe(1);
    expect(findPassedRowsMock).toHaveBeenCalledWith(
      [chatInput.referenceId],
      chatInput.userId,
      expect.anything(),
    );
  });

  it("counts a room holding only this arrival as one", async () => {
    notificationFindManyMock.mockResolvedValue([
      {
        id: "only_row",
        inApp: true,
        metadata: null,
        messageParams: JSON.stringify({ authorName: "Alice" }),
      },
    ]);
    const prismaMock = createPrismaMock();
    prismaMock.notification.create.mockResolvedValue(chatRecord());

    await publishNotificationRow(chatRecord(), {
      inApp: true,
      osBanner: true,
      email: false,
    });

    expect(publishedGroupCount()).toBe(1);
  });

  /** Params nobody can read still stand for the message that wrote them. */
  it("counts a row whose params will not parse as one message", async () => {
    notificationFindManyMock.mockResolvedValue([
      {
        id: "notification_1",
        eventId: "message_1",
        inApp: true,
        metadata: null,
        messageParams: "not json",
      },
      {
        id: "notification_2",
        eventId: "message_2",
        inApp: true,
        metadata: null,
        messageParams: JSON.stringify({ count: "many" }),
      },
    ]);
    const prismaMock = createPrismaMock();
    prismaMock.notification.create.mockResolvedValue(chatRecord());

    await publishNotificationRow(chatRecord(), {
      inApp: true,
      osBanner: true,
      email: false,
    });

    expect(publishedGroupCount()).toBe(2);
  });

  // Two: the shared message once across its three rows, and the room row's
  // other counted message.
  it("counts one arrival when retries leave Direct, room, and mention rows for one message", async () => {
    notificationFindManyMock.mockResolvedValue([
      chatRecord({ messageKey: "Notifications.Chat.directMessage" }),
      chatRecord({
        messageKey: "Notifications.Chat.roomMessage",
        messageParams: JSON.stringify({ count: 2 }),
      }),
      chatRecord({ messageKey: "Notifications.Chat.mentioned" }),
    ]);

    await publishNotificationRow(chatRecord(), {
      inApp: true,
      osBanner: true,
      email: false,
    });

    expect(publishedGroupCount()).toBe(2);
  });

  /**
   * The count it undercounts by is invisible from outside: a banner saying
   * four when nine are waiting reads exactly like a banner saying four. So
   * the row that will not read is what is said, and it is said once per row.
   */
  it("reports each row it could not read the count from", async () => {
    notificationFindManyMock.mockResolvedValue([
      {
        id: "arrival_throwing",
        inApp: true,
        metadata: null,
        messageParams: "door code 4417, written raw into the column",
      },
      {
        id: "arrival_bare_number",
        inApp: true,
        metadata: null,
        messageParams: "12",
      },
    ]);
    const prismaMock = createPrismaMock();
    prismaMock.notification.create.mockResolvedValue(chatRecord());

    await publishNotificationRow(chatRecord(), {
      inApp: true,
      osBanner: true,
      email: false,
    });

    expect(captureExceptionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "A notification row will not read: SyntaxError",
      }),
      expect.objectContaining({
        extra: expect.objectContaining({
          rowId: "arrival_throwing",
          field: "messageParams",
        }),
      }),
    );
    expect(captureExceptionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "A notification row will not read: it is not an object",
      }),
      expect.objectContaining({
        extra: expect.objectContaining({ rowId: "arrival_bare_number" }),
      }),
    );
    // `message` and `stack` are non-enumerable, so serialising the calls
    // alone would pass whatever the Error was built from.
    const said = captureExceptionMock.mock.calls
      .flat()
      .map((argument) =>
        argument instanceof Error
          ? `${argument.message} ${argument.stack}`
          : JSON.stringify(argument),
      )
      .join(" ");
    expect(said).not.toContain("door code");
  });

  it.each([null, "{}", '{"osBannerEligible":"true"}', "invalid json"])(
    "omits an uncertain count when a hidden row has metadata %s",
    async (metadata) => {
      notificationFindManyMock.mockResolvedValue([
        chatRecord(),
        chatRecord({ inApp: false, metadata }),
      ]);
      await publishNotificationRow(chatRecord(), {
        inApp: true,
        osBanner: true,
        email: false,
      });
      expect(publishNotificationEventMock).toHaveBeenCalledTimes(1);
      expect(publishedGroupCount()).toBeUndefined();
    },
  );

  /**
   * The hidden row's own column is read the same way the count is. Parsed in
   * the loop, a column that will not read threw into the generic catch, which
   * fires on every publish of every message and names no row. The count it
   * costs is the same either way: a hidden row that cannot say whether it was
   * banner-only takes the whole count down with it.
   */
  it.each([false, true])(
    "diagnoses empty metadata on a hidden counting row: %s",
    async (hidden) => {
      const damaged = chatRecord({
        id: hidden ? "empty_hidden_metadata" : "empty_published_metadata",
        metadata: "",
        inApp: !hidden,
      });
      notificationFindManyMock.mockResolvedValue(hidden ? [damaged] : []);
      const published = hidden ? chatRecord() : damaged;
      await publishNotificationRow(published, {
        inApp: true,
        osBanner: true,
        email: false,
      });
      await publishNotificationRow(published, {
        inApp: true,
        osBanner: true,
        email: false,
      });
      expect(captureExceptionMock).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          message: "A notification row will not read: SyntaxError",
        }),
        expect.objectContaining({
          extra: expect.objectContaining({
            rowId: damaged.id,
            field: "metadata",
          }),
        }),
      );
      if (hidden) {
        expect(publishNotificationEventMock).toHaveBeenCalledTimes(2);
        expect(publishedGroupCount()).toBeUndefined();
      } else {
        expect(publishNotificationEventMock).not.toHaveBeenCalled();
      }
    },
  );

  it("names a hidden row whose metadata will not read, once", async () => {
    notificationFindManyMock.mockResolvedValue([
      chatRecord(),
      chatRecord({
        id: "hidden_unreadable",
        inApp: false,
        metadata: "door code 4417, written raw into the column",
      }),
    ]);

    await publishNotificationRow(chatRecord(), {
      inApp: true,
      osBanner: true,
      email: false,
    });
    await publishNotificationRow(chatRecord(), {
      inApp: true,
      osBanner: true,
      email: false,
    });

    expect(publishedGroupCount()).toBeUndefined();
    const named = captureExceptionMock.mock.calls.filter(
      (call) =>
        (call[1] as { extra?: { rowId?: string } })?.extra?.rowId ===
        "hidden_unreadable",
    );
    expect(named).toHaveLength(1);
    const said = captureExceptionMock.mock.calls
      .flat()
      .map((argument) =>
        argument instanceof Error
          ? `${argument.message} ${argument.stack}`
          : JSON.stringify(argument),
      )
      .join(" ");
    expect(said).not.toContain("door code");
  });

  /**
   * The published row's own columns are read the same way the count reads
   * them. Parsed with a bare `JSON.parse`, a damaged column threw into the
   * generic catch below, which names the publish rather than the column and
   * is written again on every publish of that row. The count had already
   * named the row by then, so one damaged column filed two events and went on
   * filing one of them.
   */
  it("names a published row whose params will not read, once and by name", async () => {
    const damaged = chatRecord({
      id: "published_unreadable",
      messageParams: "door code 4417, written raw into the column",
    });
    notificationFindManyMock.mockResolvedValue([damaged]);

    await publishNotificationRow(damaged, {
      inApp: true,
      osBanner: true,
      email: false,
    });
    await publishNotificationRow(damaged, {
      inApp: true,
      osBanner: true,
      email: false,
    });

    // Nothing is published for a row that will not read, as before.
    expect(publishNotificationEventMock).not.toHaveBeenCalled();

    const named = captureExceptionMock.mock.calls.filter(
      (call) =>
        (call[1] as { extra?: { rowId?: string } })?.extra?.rowId ===
        "published_unreadable",
    );
    expect(named).toHaveLength(1);

    // The generic publish event is what the bare parse used to raise, and it
    // named no column and repeated for ever.
    const generic = captureExceptionMock.mock.calls.filter(
      (call) =>
        (call[1] as { extra?: { errorType?: string } })?.extra?.errorType ===
        "ably-publish-notification",
    );
    expect(generic).toHaveLength(0);

    const said = captureExceptionMock.mock.calls
      .flat()
      .map((argument) =>
        argument instanceof Error
          ? `${argument.message} ${argument.stack}`
          : JSON.stringify(argument),
      )
      .join(" ");
    expect(said).not.toContain("door code");
  });

  it("omits the count when a concurrent read leaves no unread rows", async () => {
    notificationFindManyMock.mockResolvedValue([]);
    await publishNotificationRow(chatRecord(), {
      inApp: true,
      osBanner: true,
      email: false,
    });
    expect(publishNotificationEventMock).toHaveBeenCalledTimes(1);
    expect(publishedGroupCount()).toBeUndefined();
  });

  /** Only chat collapses into one banner. A job happened once. */
  it("sends no count with a notification that is not chat", async () => {
    const prismaMock = createPrismaMock();
    prismaMock.notification.create.mockResolvedValue(
      createNotificationRecord(),
    );

    await createNotification(
      notificationInput,
      prismaMock as unknown as typeof prisma,
    );

    expect(publishedGroupCount()).toBeUndefined();
    expect(notificationFindManyMock).not.toHaveBeenCalled();
  });

  /**
   * A cleared row is published to take a banner down, not to raise one. The
   * count would be the rooms the reader has left to read, on a row about the
   * one they just finished.
   */
  it("sends no count with a row that is already read", async () => {
    await publishNotificationRow(
      chatRecord({ isRead: true, readAt: READ_AT }),
      { inApp: true, osBanner: false, email: false },
      false,
    );

    expect(publishedGroupCount()).toBeUndefined();
    expect(notificationFindManyMock).not.toHaveBeenCalled();
  });

  /**
   * The banner matters more than the number on it. A failed count must not
   * cost the reader the interruption itself.
   */
  it("keeps a failed publish's text, which can quote the notification, out of the log", async () => {
    const errors = expectCoreLogWhys(
      "error",
      "A notification was not published over Ably",
      ["The Ably publish of the notification failed"],
    );
    publishNotificationEventMock.mockRejectedValue(
      new Error("rejected payload: 'Ada private note'"),
    );

    await publishNotificationRow(chatRecord(), {
      inApp: true,
      osBanner: false,
      email: false,
    });

    expect(errors[0]?.cause).toBeUndefined();
    expect(errors[0]?.event).toMatchObject({ failure: { errorName: "Error" } });
    expect(JSON.stringify(coreLogEvents())).not.toContain("Ada private note");
  });

  it("still publishes when the arrivals cannot be counted", async () => {
    expectCoreLogWhys(
      "error",
      "Failed to count the room's unread notifications",
      ["Reading the room's unread notification rows failed"],
      ["database gone"],
    );
    notificationFindManyMock.mockRejectedValue(new Error("database gone"));
    const prismaMock = createPrismaMock();
    prismaMock.notification.create.mockResolvedValue(chatRecord());

    await publishNotificationRow(chatRecord(), {
      inApp: true,
      osBanner: true,
      email: false,
    });

    expect(publishNotificationEventMock).toHaveBeenCalledTimes(1);
    expect(publishedGroupCount()).toBeUndefined();
  });
});

describe("publishNotificationRow network", () => {
  beforeEach(() => {
    publishNotificationEventMock.mockReset();
    publishNotificationEventMock.mockResolvedValue(undefined);
  });

  it.each([null, "mainnet", "preprod"] as const)(
    "tells the reader's tabs the row's Network (%s)",
    async (network) => {
      const flag = vi.spyOn(networkConfig, "isPreprodOn").mockReturnValue(true);
      onTestFinished(() => void flag.mockRestore());
      await publishNotificationRow(createNotificationRecord({ network }), {
        inApp: true,
        osBanner: true,
        email: false,
      });

      expect(publishNotificationEventMock).toHaveBeenCalledWith(
        expect.objectContaining({
          notification: expect.objectContaining({ network }),
        }),
      );
    },
  );
});

/**
 * How a banner and a bell learn that rows they stand for are finished with.
 *
 * Three callers, one word: the room-read route clears a whole room, and the
 * Notification Center clears one row or every row it lists. A reader's open
 * tabs act on the row itself rather than on an id, because a tab holding it
 * replaces what it holds and a tab that never loaded it can tell it from a
 * new arrival.
 */
describe("publishClearedNotifications", () => {
  beforeEach(() => {
    publishNotificationEventMock.mockReset();
    publishNotificationEventMock.mockResolvedValue(undefined);
    notificationFindManyMock.mockReset();
    captureExceptionMock.mockReset();
    userFindUniqueMock.mockReset();
    userFindUniqueMock.mockResolvedValue({
      pushOptIn: true,
      notificationPreferences: [],
    });
  });

  /**
   * None of them raises a banner: nothing arrived, one stopped waiting. The
   * `created` flag is false, so no tab counts the row towards the badge a
   * second time, and each row carries its own in-app answer.
   */
  it("publishes each cleared row, raising no banner", async () => {
    notificationFindManyMock.mockResolvedValue([
      createNotificationRecord({
        id: "notification_1",
        isRead: true,
        readAt: READ_AT,
      }),
      createNotificationRecord({
        id: "notification_2",
        isRead: true,
        readAt: READ_AT,
        inApp: false,
      }),
    ]);

    await publishClearedNotifications(["notification_1", "notification_2"]);

    expect(publishNotificationEventMock).toHaveBeenCalledTimes(2);
    expect(publishNotificationEventMock.mock.calls[0]?.[0]).toMatchObject({
      push: false,
      notification: { id: "notification_1", inApp: true, created: false },
    });
    expect(publishNotificationEventMock.mock.calls[1]?.[0]).toMatchObject({
      push: false,
      notification: { id: "notification_2", inApp: false, created: false },
    });
  });

  it("reads nothing and publishes nothing for an empty list", async () => {
    await publishClearedNotifications([]);

    expect(notificationFindManyMock).not.toHaveBeenCalled();
    expect(publishNotificationEventMock).not.toHaveBeenCalled();
  });

  /**
   * This runs after the reader has been answered, so a failed read must not
   * leave a rejected promise behind it. The rows come back on the next fetch,
   * so the cost is a bell that lags and a banner the reader dismisses.
   */
  it("swallows a failed read rather than rejecting behind the response", async () => {
    notificationFindManyMock.mockRejectedValue(new Error("db down"));

    await expect(
      publishClearedNotifications(["notification_1"]),
    ).resolves.toBeUndefined();
    expect(publishNotificationEventMock).not.toHaveBeenCalled();
    expect(captureExceptionMock).toHaveBeenCalledTimes(1);
  });
});
