import { NotificationKind } from "@sokosumi/database";
import {
  CHAT_MENTION_MESSAGE_KEY,
  CHAT_ROOM_MESSAGE_MESSAGE_KEY,
  MAILBOX_ASSIGNED_MESSAGE_KEY,
} from "@sokosumi/utils";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { notificationFeedWhere } from "@/helpers/notification-feed";
import { coreEvlogMiddleware } from "@/lib/evlog";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";
import {
  expectBackgroundProbe,
  probeBackgroundFailure,
} from "@/test/background-probe";

import mountMarkNotificationRead from "./[id]/read/patch";
import mountMarkAllRead from "./read-all/patch";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const {
  publishClearedNotificationsMock,
  cancelNotificationEmailsMock,
  waitUntilPromises,
  notificationCountMock,
  notificationFindManyMock,
  notificationFindUniqueMock,
  notificationUpdateManyMock,
  notificationUpdateManyAndReturnMock,
  vendorGrantFindManyMock,
  coworkerWorkspaceAccessFindManyMock,
} = vi.hoisted(() => ({
  publishClearedNotificationsMock: vi.fn(),
  cancelNotificationEmailsMock: vi.fn(),
  waitUntilPromises: [] as Promise<unknown>[],
  notificationCountMock: vi.fn(),
  notificationFindManyMock: vi.fn(),
  notificationFindUniqueMock: vi.fn(),
  notificationUpdateManyMock: vi.fn(),
  notificationUpdateManyAndReturnMock: vi.fn(),
  vendorGrantFindManyMock: vi.fn(),
  coworkerWorkspaceAccessFindManyMock: vi.fn(),
}));

vi.mock("@vercel/functions", () => ({
  waitUntil: vi.fn((promise: Promise<unknown>) => {
    waitUntilPromises.push(promise);
  }),
}));

vi.mock("@/helpers/notifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/notifications")>()),
  publishClearedNotifications: (...args: unknown[]) =>
    publishClearedNotificationsMock(...args),
}));

vi.mock("@/helpers/notification-email-dispatch", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/helpers/notification-email-dispatch")
  >()),
  cancelNotificationEmails: (...args: unknown[]) =>
    cancelNotificationEmailsMock(...args),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    notification: {
      count: notificationCountMock,
      findMany: notificationFindManyMock,
      findUnique: notificationFindUniqueMock,
      updateMany: notificationUpdateManyMock,
      updateManyAndReturn: notificationUpdateManyAndReturnMock,
    },
    vendorGrant: {
      findMany: vendorGrantFindManyMock,
    },
    coworkerWorkspaceAccess: {
      findMany: coworkerWorkspaceAccessFindManyMock,
    },
  },
}));

const USER_AUTH_CONTEXT: AuthenticationContext = {
  actor: "user",
  userId: "user_123",
  organizationId: "org_123",
  role: "user",
};

function createNotificationRow(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: "notif_123",
    userId: "user_123",
    kind: NotificationKind.JOB,
    referenceId: "job_123",
    eventId: "event_123",
    messageKey: "Notifications.Job.completed",
    messageParams: JSON.stringify({
      agentName: "Research Agent",
      jobName: "Market Analysis",
    }),
    metadata: JSON.stringify({ agentId: "agent_123" }),
    isRead: false,
    readAt: null,
    createdAt: new Date("2026-06-16T14:00:00.000Z"),
    network: null,
    ...overrides,
  };
}

function createApp(
  mount: (app: OpenAPIHonoWithAuth) => void,
  authContext: AuthenticationContext = USER_AUTH_CONTEXT,
  options: { evlog?: boolean } = {},
) {
  const app = new OpenAPIHonoWithAuth();
  if (options.evlog) app.use("*", coreEvlogMiddleware());

  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", authContext);

    return await next();
  });

  mount(app);
  return app;
}

describe("PATCH /notifications/{id}/read", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    waitUntilPromises.length = 0;
    notificationUpdateManyMock.mockResolvedValue({ count: 1 });
  });

  /**
   * Reading a row in the Notification Center leaves its OS banner standing,
   * and the two then disagree about the same room. A tab learns a row went
   * read from the republished row, which is what the room-read route already
   * sends, so this route sends it too.
   */
  it("tells the reader's tabs the row went read", async () => {
    const existing = createNotificationRow({
      kind: NotificationKind.CHAT,
      referenceId: "room_123",
      messageKey: CHAT_ROOM_MESSAGE_MESSAGE_KEY,
    });
    notificationFindUniqueMock
      .mockResolvedValueOnce(existing)
      .mockResolvedValueOnce({
        ...existing,
        isRead: true,
        readAt: new Date("2026-06-16T15:00:00.000Z"),
      });

    const app = createApp(mountMarkNotificationRead);
    const response = await app.request("http://localhost/notif_123/read", {
      method: "PATCH",
    });
    await Promise.all(waitUntilPromises);

    expect(response.status).toBe(200);
    expect(publishClearedNotificationsMock).toHaveBeenCalledWith(["notif_123"]);
  });

  /**
   * The email is taken back by the row as written, not as first read: an
   * email handed over between the two is on the written row only, and a
   * cancel by the earlier row would find nothing to cancel.
   */
  it("publishes the read and takes back its email as background work, so a failure inside either is not put on the request's event", async () => {
    expectBackgroundProbe("publishClearedNotifications");
    expectBackgroundProbe("cancelNotificationEmails");
    publishClearedNotificationsMock.mockImplementationOnce(async () =>
      probeBackgroundFailure("publishClearedNotifications"),
    );
    cancelNotificationEmailsMock.mockImplementationOnce(async () =>
      probeBackgroundFailure("cancelNotificationEmails"),
    );
    const existing = createNotificationRow({
      kind: NotificationKind.CHAT,
      referenceId: "room_123",
      messageKey: CHAT_ROOM_MESSAGE_MESSAGE_KEY,
    });
    notificationFindUniqueMock
      .mockResolvedValueOnce(existing)
      .mockResolvedValueOnce({
        ...existing,
        isRead: true,
        readAt: new Date("2026-06-16T15:00:00.000Z"),
      });

    const app = createApp(mountMarkNotificationRead, USER_AUTH_CONTEXT, {
      evlog: true,
    });
    const response = await app.request("http://localhost/notif_123/read", {
      method: "PATCH",
    });
    await Promise.all(waitUntilPromises);

    expect(response.status).toBe(200);
  });

  it("takes back the email scheduled for the row it read", async () => {
    const existing = createNotificationRow({
      kind: NotificationKind.TASK,
      referenceId: "task_123",
    });
    const scheduled = {
      ...existing,
      isRead: true,
      readAt: new Date("2026-06-16T15:00:00.000Z"),
      emailId: "email_1",
      emailScheduledAt: new Date("2026-06-16T15:10:00.000Z"),
    };
    notificationFindUniqueMock
      .mockResolvedValueOnce(existing)
      .mockResolvedValueOnce(scheduled);

    const app = createApp(mountMarkNotificationRead);
    const response = await app.request("http://localhost/notif_123/read", {
      method: "PATCH",
    });
    await Promise.all(waitUntilPromises);

    expect(response.status).toBe(200);
    expect(cancelNotificationEmailsMock).toHaveBeenCalledWith([scheduled]);
  });

  it("cancels nothing for a row that was already read", async () => {
    notificationFindUniqueMock.mockResolvedValue(
      createNotificationRow({ isRead: true, emailId: "email_1" }),
    );

    const app = createApp(mountMarkNotificationRead);
    const response = await app.request("http://localhost/notif_123/read", {
      method: "PATCH",
    });
    await Promise.all(waitUntilPromises);

    expect(response.status).toBe(200);
    expect(notificationUpdateManyMock).not.toHaveBeenCalled();
    expect(cancelNotificationEmailsMock).not.toHaveBeenCalled();
  });

  /**
   * Two requests can read the same row at once: both see it unread, and both
   * would ask Resend to drop the one email. The second ask is refused and
   * reported for nothing, so only the request whose write moved the row
   * cancels.
   */
  it("cancels nothing when another request claimed the read first", async () => {
    const existing = createNotificationRow({
      kind: NotificationKind.TASK,
      referenceId: "task_123",
    });
    notificationFindUniqueMock
      .mockResolvedValueOnce(existing)
      .mockResolvedValueOnce({
        ...existing,
        isRead: true,
        readAt: new Date("2026-06-16T15:00:00.000Z"),
        emailId: "email_1",
        emailScheduledAt: new Date("2026-06-16T15:10:00.000Z"),
      });
    notificationUpdateManyMock.mockResolvedValue({ count: 0 });

    const app = createApp(mountMarkNotificationRead);
    const response = await app.request("http://localhost/notif_123/read", {
      method: "PATCH",
    });
    await Promise.all(waitUntilPromises);

    expect(response.status).toBe(200);
    expect(cancelNotificationEmailsMock).not.toHaveBeenCalled();
  });

  /**
   * A banner can outlive the row it stands for: a second device raised it, or
   * an earlier publish never arrived. The reader marking the row read again is
   * them saying so again, so this route says it again rather than treating the
   * stored read flag as proof that every banner is already down.
   */
  it("tells them again for a row that was already read", async () => {
    notificationFindUniqueMock.mockResolvedValue(
      createNotificationRow({
        kind: NotificationKind.CHAT,
        referenceId: "room_123",
        messageKey: CHAT_ROOM_MESSAGE_MESSAGE_KEY,
        isRead: true,
        readAt: new Date("2026-06-16T15:00:00.000Z"),
      }),
    );

    const app = createApp(mountMarkNotificationRead);
    await app.request("http://localhost/notif_123/read", { method: "PATCH" });
    await Promise.all(waitUntilPromises);

    expect(publishClearedNotificationsMock).toHaveBeenCalledWith(["notif_123"]);
  });

  /**
   * A mention shares the room's banner without standing for it: the counted
   * row can still be unread when the mention is read. Publishing here would
   * take the whole room's banner down while messages are still waiting.
   */
  it("publishes nothing for a mention in a room", async () => {
    const existing = createNotificationRow({
      kind: NotificationKind.CHAT,
      referenceId: "room_123",
      messageKey: CHAT_MENTION_MESSAGE_KEY,
    });
    notificationFindUniqueMock.mockResolvedValue(existing);

    const app = createApp(mountMarkNotificationRead);
    await app.request("http://localhost/notif_123/read", { method: "PATCH" });
    await Promise.all(waitUntilPromises);

    expect(publishClearedNotificationsMock).not.toHaveBeenCalled();
  });

  /**
   * Only a chat banner stands for more than the row that raised it, so only a
   * chat row needs its tabs told. A job banner keeps behaving as it did.
   */
  it("publishes nothing for a row outside chat", async () => {
    const existing = createNotificationRow();
    notificationFindUniqueMock.mockResolvedValue(existing);

    const app = createApp(mountMarkNotificationRead);
    await app.request("http://localhost/notif_123/read", { method: "PATCH" });
    await Promise.all(waitUntilPromises);

    expect(publishClearedNotificationsMock).not.toHaveBeenCalled();
  });

  /**
   * A room row, so ownership is what stops the publish rather than the kind
   * gate: someone else's room must not have its banner taken down.
   */
  it("publishes nothing when the row belongs to someone else", async () => {
    notificationFindUniqueMock.mockResolvedValue(
      createNotificationRow({
        userId: "user_other",
        kind: NotificationKind.CHAT,
        referenceId: "room_123",
        messageKey: CHAT_ROOM_MESSAGE_MESSAGE_KEY,
      }),
    );

    const app = createApp(mountMarkNotificationRead);
    await app.request("http://localhost/notif_123/read", { method: "PATCH" });
    await Promise.all(waitUntilPromises);

    expect(publishClearedNotificationsMock).not.toHaveBeenCalled();
  });

  /**
   * A request resolved between the write and the reread deletes the row.
   * The write already claimed the read, so the caller still gets a read
   * record rather than the unread first read.
   */
  it("returns a read record when the row is gone after the write", async () => {
    const existing = createNotificationRow({
      kind: NotificationKind.TASK,
      referenceId: "task_123",
      emailId: "email_1",
      emailScheduledAt: new Date("2026-06-16T15:10:00.000Z"),
    });
    notificationFindUniqueMock
      .mockResolvedValueOnce(existing)
      .mockResolvedValueOnce(null);

    const app = createApp(mountMarkNotificationRead);
    const response = await app.request("http://localhost/notif_123/read", {
      method: "PATCH",
    });
    await Promise.all(waitUntilPromises);

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { isRead: boolean; readAt: string | null };
    };
    expect(body.data.isRead).toBe(true);
    expect(body.data.readAt).not.toBeNull();
    expect(cancelNotificationEmailsMock).toHaveBeenCalledWith([
      expect.objectContaining({
        id: "notif_123",
        isRead: true,
        emailId: "email_1",
      }),
    ]);
  });

  it("marks an owned unread notification as read", async () => {
    const existing = createNotificationRow();
    const readAt = new Date("2026-06-16T15:00:00.000Z");
    notificationFindUniqueMock
      .mockResolvedValueOnce(existing)
      .mockResolvedValueOnce({ ...existing, isRead: true, readAt });

    const app = createApp(mountMarkNotificationRead);
    const response = await app.request("http://localhost/notif_123/read", {
      method: "PATCH",
    });

    expect(response.status).toBe(200);
    expect(notificationUpdateManyMock).toHaveBeenCalledWith({
      where: { id: "notif_123", isRead: false },
      data: {
        isRead: true,
        readAt: expect.any(Date),
      },
    });

    const body = (await response.json()) as {
      data: { isRead: boolean; readAt: string };
    };
    expect(body.data.isRead).toBe(true);
    expect(body.data.readAt).toBe(readAt.toISOString());
  });

  it("returns the existing row without updating when already read", async () => {
    const readAt = new Date("2026-06-16T15:00:00.000Z");
    const existing = createNotificationRow({
      isRead: true,
      readAt,
    });
    notificationFindUniqueMock.mockResolvedValue(existing);

    const app = createApp(mountMarkNotificationRead);
    const response = await app.request("http://localhost/notif_123/read", {
      method: "PATCH",
    });

    expect(response.status).toBe(200);
    expect(notificationUpdateManyMock).not.toHaveBeenCalled();
  });

  it("returns 403 when marking another user's notification", async () => {
    notificationFindUniqueMock.mockResolvedValue(
      createNotificationRow({ userId: "user_other" }),
    );

    const app = createApp(mountMarkNotificationRead);
    const response = await app.request("http://localhost/notif_123/read", {
      method: "PATCH",
    });

    expect(response.status).toBe(403);
    expect(notificationUpdateManyMock).not.toHaveBeenCalled();
  });

  describe("a Mailbox alert", () => {
    const PERSON: AuthenticationContext = {
      ...USER_AUTH_CONTEXT,
      authenticationMethod: "session",
    };
    const patchAs = (authContext: AuthenticationContext) => {
      notificationFindUniqueMock.mockResolvedValue(
        createNotificationRow({
          kind: NotificationKind.MAILBOX,
          referenceId: "mailbox_123:thread_123",
          messageKey: MAILBOX_ASSIGNED_MESSAGE_KEY,
        }),
      );
      return createApp(mountMarkNotificationRead, authContext).request(
        "http://localhost/notif_123/read",
        { method: "PATCH" },
      );
    };

    it("is marked read by the person's own session", async () => {
      expect((await patchAs(PERSON)).status).toBe(200);
      expect(notificationUpdateManyMock).toHaveBeenCalledOnce();
    });

    it.each<[string, AuthenticationContext]>([
      ["an API key", { ...PERSON, authenticationMethod: "api_key" }],
      ["an OAuth client", { ...PERSON, authenticationMethod: "oauth" }],
      ["an admin acting as them", { ...PERSON, impersonatedBy: "admin_1" }],
    ])("does not exist for %s", async (_caller, authContext) => {
      expect((await patchAs(authContext)).status).toBe(404);
      expect(notificationUpdateManyMock).not.toHaveBeenCalled();
    });
  });

  it("returns 404 when the notification does not exist", async () => {
    notificationFindUniqueMock.mockResolvedValue(null);

    const app = createApp(mountMarkNotificationRead);
    const response = await app.request("http://localhost/notif_missing/read", {
      method: "PATCH",
    });

    expect(response.status).toBe(404);
  });
});

describe("PATCH /notifications/read-all", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    waitUntilPromises.length = 0;
    notificationFindManyMock.mockResolvedValue([]);
    notificationUpdateManyMock.mockResolvedValue({ count: 3 });
    notificationUpdateManyAndReturnMock.mockResolvedValue(
      ["notif_1", "notif_2", "notif_3"].map((id) =>
        createNotificationRow({ id }),
      ),
    );
  });

  it("marks all unread notifications for the authenticated user", async () => {
    const app = createApp(mountMarkAllRead);
    const response = await app.request("http://localhost/read-all", {
      method: "PATCH",
    });

    expect(response.status).toBe(200);
    expect(notificationUpdateManyAndReturnMock).toHaveBeenCalledWith({
      where: {
        userId: "user_123",
        isRead: false,
        ...notificationFeedWhere(),
      },
      data: {
        isRead: true,
        readAt: expect.any(Date),
      },
      select: {
        id: true,
        emailId: true,
        emailScheduledAt: true,
        kind: true,
        messageKey: true,
      },
    });

    const body = (await response.json()) as { data: { count: number } };
    expect(body.data.count).toBe(3);
  });

  it("publishes every room row changed when a notification arrives before the update", async () => {
    const rows = [
      {
        id: "notif_existing",
        kind: NotificationKind.CHAT,
        messageKey: CHAT_ROOM_MESSAGE_MESSAGE_KEY,
        isRead: false,
      },
    ];
    notificationFindManyMock.mockImplementation(async () =>
      rows.filter((row) => !row.isRead).map((row) => ({ ...row })),
    );

    function markRowsRead() {
      rows.push({
        id: "notif_arriving",
        kind: NotificationKind.CHAT,
        messageKey: CHAT_ROOM_MESSAGE_MESSAGE_KEY,
        isRead: false,
      });
      const updatedRows = rows.filter((row) => !row.isRead);
      for (const row of updatedRows) {
        row.isRead = true;
      }
      return updatedRows;
    }

    notificationUpdateManyMock.mockImplementation(async () => ({
      count: markRowsRead().length,
    }));
    notificationUpdateManyAndReturnMock.mockImplementation(async () =>
      markRowsRead(),
    );

    const app = createApp(mountMarkAllRead);
    const response = await app.request("http://localhost/read-all", {
      method: "PATCH",
    });
    await Promise.all(waitUntilPromises);

    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { count: number } };
    expect(body.data.count).toBe(2);
    expect(publishClearedNotificationsMock).toHaveBeenCalledWith(
      rows.filter((row) => row.isRead).map((row) => row.id),
    );
  });

  it("publishes only room rows among the notifications it cleared", async () => {
    notificationUpdateManyAndReturnMock.mockResolvedValue([
      createNotificationRow({
        id: "notif_room",
        kind: NotificationKind.CHAT,
        messageKey: CHAT_ROOM_MESSAGE_MESSAGE_KEY,
      }),
      createNotificationRow({ id: "notif_job" }),
    ]);

    const app = createApp(mountMarkAllRead);
    const response = await app.request("http://localhost/read-all", {
      method: "PATCH",
    });
    await Promise.all(waitUntilPromises);

    expect(response.status).toBe(200);
    expect(publishClearedNotificationsMock).toHaveBeenCalledWith([
      "notif_room",
    ]);
    const body = (await response.json()) as { data: { count: number } };
    expect(body.data.count).toBe(2);
  });

  it("publishes the cleared rows as background work, so a failure inside it is not put on the request's event", async () => {
    expectBackgroundProbe("publishClearedNotifications");
    publishClearedNotificationsMock.mockImplementationOnce(async () =>
      probeBackgroundFailure("publishClearedNotifications"),
    );

    const app = createApp(mountMarkAllRead, USER_AUTH_CONTEXT, { evlog: true });
    const response = await app.request("http://localhost/read-all", {
      method: "PATCH",
    });
    await Promise.all(waitUntilPromises);

    expect(response.status).toBe(200);
  });

  it("returns zero when no notifications changed", async () => {
    notificationUpdateManyAndReturnMock.mockResolvedValue([]);

    const app = createApp(mountMarkAllRead);
    const response = await app.request("http://localhost/read-all", {
      method: "PATCH",
    });
    await Promise.all(waitUntilPromises);

    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { count: number } };
    expect(body.data.count).toBe(0);
    expect(publishClearedNotificationsMock).toHaveBeenCalledWith([]);
  });
});
