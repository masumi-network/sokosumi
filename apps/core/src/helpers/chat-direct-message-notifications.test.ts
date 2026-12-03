import { NotificationKind } from "@sokosumi/database";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  createNotificationMock,
  workspaceFindUniqueMock,
  organizationMemberFindManyMock,
  membershipFindManyMock,
  transactionMock,
  executeRawMock,
  queryRawMock,
  workspaceFindFirstAccessMock,
  captureExceptionMock,
} = vi.hoisted(() => ({
  createNotificationMock: vi.fn(),
  workspaceFindUniqueMock: vi.fn(),
  organizationMemberFindManyMock: vi.fn(),
  membershipFindManyMock: vi.fn(),
  transactionMock: vi.fn(),
  executeRawMock: vi.fn(),
  queryRawMock: vi.fn(),
  workspaceFindFirstAccessMock: vi.fn(),
  captureExceptionMock: vi.fn(),
}));

vi.mock("@/helpers/notifications", () => ({
  createNotification: (input: unknown) => createNotificationMock(input),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    $transaction: transactionMock,
    workspace: {
      findUnique: workspaceFindUniqueMock,
    },
    member: { findMany: organizationMemberFindManyMock },
    chatRoomUserMember: {
      findMany: membershipFindManyMock,
    },
    // The fan-out reads the message before it builds a preview, so a body
    // deleted while it ran is not written back onto the notifications.
    chatRoomMessage: {
      findUnique: chatRoomMessageFindUniqueMock,
    },
  },
}));

vi.mock("@sentry/node", () => ({
  captureException: (...args: unknown[]) => captureExceptionMock(...args),
}));

// The fan-out tells each recipient's sidebar over Ably; no Ably here.
vi.mock("@/lib/ably/publish", () => ({
  publishChatRoomsChanged: publishChatRoomsChangedMock,
}));

import {
  emitChatDirectMessageNotifications,
  shouldEmitChatDirectMessageNotifications,
} from "./chat-direct-message-notifications";

const chatRoomMessageFindUniqueMock = vi.hoisted(() => vi.fn());

const publishChatRoomsChangedMock = vi.hoisted(() => vi.fn());

const ROOM_ID = "550e8400-e29b-41d4-a716-446655440000";
const MESSAGE_ID = "550e8400-e29b-41d4-a716-446655440002";
const AUTHOR_ID = "user_author";
const PEER_ID = "user_alice";
const OTHER_ID = "user_bob";
const THIRD_ID = "user_carol";

beforeEach(() => {
  chatRoomMessageFindUniqueMock.mockResolvedValue({
    deletedAt: null,
    content: "ship it",
  });
  publishChatRoomsChangedMock.mockResolvedValue(undefined);
  vi.clearAllMocks();
  executeRawMock.mockResolvedValue(0);
  queryRawMock.mockResolvedValue([{ access: "member", mutedAt: null }]);
  transactionMock.mockImplementation(async (callback) =>
    callback({
      $executeRaw: executeRawMock,
      $queryRaw: queryRawMock,
      workspace: { findFirst: workspaceFindFirstAccessMock },
    }),
  );
  createNotificationMock.mockResolvedValue({ created: true });
  workspaceFindUniqueMock.mockResolvedValue({ id: "workspace_1" });
  workspaceFindFirstAccessMock.mockResolvedValue({ id: "workspace_1" });
  organizationMemberFindManyMock.mockImplementation(
    ({ where }: { where: { userId: { in: string[] } } }) =>
      Promise.resolve(
        where.userId.in.map((userId) => ({
          access: "member",
          mutedAt: null,
          userId,
        })),
      ),
  );
  membershipFindManyMock.mockImplementation(
    ({ where }: { where: { userId: { in: string[] } } }) =>
      Promise.resolve(
        where.userId.in.map((userId) => ({
          access: "member",
          mutedAt: null,
          userId,
        })),
      ),
  );
});

describe("shouldEmitChatDirectMessageNotifications", () => {
  it("returns false for channel rooms regardless of member count", () => {
    expect(
      shouldEmitChatDirectMessageNotifications({
        kind: "channel",
        memberUserIds: [AUTHOR_ID],
      }),
    ).toBe(false);
    expect(
      shouldEmitChatDirectMessageNotifications({
        kind: "channel",
        memberUserIds: [AUTHOR_ID, PEER_ID],
      }),
    ).toBe(false);
    expect(
      shouldEmitChatDirectMessageNotifications({
        kind: "channel",
        memberUserIds: [AUTHOR_ID, PEER_ID, OTHER_ID],
      }),
    ).toBe(false);
  });

  it("returns true for direct rooms with fewer than 3 human members", () => {
    expect(
      shouldEmitChatDirectMessageNotifications({
        kind: "direct",
        memberUserIds: [AUTHOR_ID],
      }),
    ).toBe(true);
    expect(
      shouldEmitChatDirectMessageNotifications({
        kind: "direct",
        memberUserIds: [AUTHOR_ID, PEER_ID],
      }),
    ).toBe(true);
  });

  it("returns false for direct rooms with 3 or more human members", () => {
    expect(
      shouldEmitChatDirectMessageNotifications({
        kind: "direct",
        memberUserIds: [AUTHOR_ID, PEER_ID, OTHER_ID],
      }),
    ).toBe(false);
    expect(
      shouldEmitChatDirectMessageNotifications({
        kind: "direct",
        memberUserIds: [AUTHOR_ID, PEER_ID, OTHER_ID, THIRD_ID],
      }),
    ).toBe(false);
  });
});

describe("emitChatDirectMessageNotifications", () => {
  it("creates one CHAT notification per human recipient in a direct room", async () => {
    await emitChatDirectMessageNotifications({
      roomId: ROOM_ID,
      roomName: "Alice",
      organizationId: "org_1",
      messageId: MESSAGE_ID,
      content: "ship it",
      authorUserId: AUTHOR_ID,
      authorName: "Patrick",
      recipientUserIds: [PEER_ID, OTHER_ID],
    });

    expect(membershipFindManyMock).toHaveBeenCalledWith({
      where: {
        roomId: ROOM_ID,
        userId: { in: [PEER_ID, OTHER_ID] },
      },
      select: { access: true, mutedAt: true, userId: true },
    });
    expect(createNotificationMock).toHaveBeenCalledTimes(2);
    expect(createNotificationMock).toHaveBeenCalledWith({
      userId: PEER_ID,
      kind: NotificationKind.CHAT,
      referenceId: ROOM_ID,
      eventId: MESSAGE_ID,
      messageKey: "Notifications.Chat.directMessage",
      messageParams: {
        authorName: "Patrick",
        roomName: "Alice",
        messagePreview: "ship it",
      },
      metadata: {
        messageId: MESSAGE_ID,
        workspaceId: "workspace_1",
      },
      workspaceId: "workspace_1",
    });
  });

  it("skips recipients who muted the room", async () => {
    membershipFindManyMock.mockResolvedValue([
      { access: "member", mutedAt: new Date(), userId: PEER_ID },
      { access: "member", mutedAt: null, userId: OTHER_ID },
    ]);

    await emitChatDirectMessageNotifications({
      roomId: ROOM_ID,
      roomName: "Alice",
      organizationId: "org_1",
      messageId: MESSAGE_ID,
      content: "ship it",
      authorUserId: AUTHOR_ID,
      authorName: "Patrick",
      recipientUserIds: [PEER_ID, OTHER_ID],
    });

    expect(createNotificationMock).toHaveBeenCalledTimes(1);
    expect(createNotificationMock).toHaveBeenCalledWith(
      expect.objectContaining({ userId: OTHER_ID }),
    );
  });

  it("notifies all humans when the author is a coworker", async () => {
    await emitChatDirectMessageNotifications({
      roomId: ROOM_ID,
      roomName: "Hannah",
      organizationId: "org_1",
      messageId: MESSAGE_ID,
      content: "ship it",
      authorUserId: null,
      authorName: "Hannah",
      recipientUserIds: [PEER_ID],
    });

    expect(createNotificationMock).toHaveBeenCalledTimes(1);
    expect(createNotificationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: PEER_ID,
        messageParams: {
          authorName: "Hannah",
          roomName: "Hannah",
          messagePreview: "ship it",
        },
      }),
    );
  });

  it("filters the author and no-ops when nobody remains", async () => {
    await emitChatDirectMessageNotifications({
      roomId: ROOM_ID,
      roomName: "Alice",
      organizationId: "org_1",
      messageId: MESSAGE_ID,
      content: "ship it",
      authorUserId: AUTHOR_ID,
      authorName: "Patrick",
      recipientUserIds: [AUTHOR_ID],
    });

    expect(createNotificationMock).not.toHaveBeenCalled();
    expect(membershipFindManyMock).not.toHaveBeenCalled();
  });

  it("continues when createNotification fails for one recipient", async () => {
    createNotificationMock.mockRejectedValueOnce(new Error("db down"));

    await expect(
      emitChatDirectMessageNotifications({
        roomId: ROOM_ID,
        roomName: "Alice",
        organizationId: "org_1",
        messageId: MESSAGE_ID,
        content: "ship it",
        authorUserId: AUTHOR_ID,
        authorName: "Patrick",
        recipientUserIds: [PEER_ID, OTHER_ID],
      }),
    ).resolves.toBeUndefined();

    expect(captureExceptionMock).toHaveBeenCalled();
    expect(createNotificationMock).toHaveBeenCalledTimes(2);
  });

  /**
   * A throw above the per-recipient loop leaves the loop's own reporting
   * behind. Every caller schedules this after the reader has been answered,
   * so such a throw arrives as an unhandled rejection that names nothing.
   */
  it("reports a failed fan-out instead of rejecting", async () => {
    const failure = new Error("fan-out failed");
    membershipFindManyMock.mockRejectedValueOnce(failure);

    await expect(
      emitChatDirectMessageNotifications({
        roomId: ROOM_ID,
        roomName: "Alice",
        organizationId: "org_1",
        messageId: MESSAGE_ID,
        content: "ship it",
        authorUserId: AUTHOR_ID,
        authorName: "Patrick",
        recipientUserIds: [PEER_ID, OTHER_ID],
      }),
    ).resolves.toBeUndefined();

    expect(captureExceptionMock).toHaveBeenCalledWith(failure, {
      tags: { context: "chat_direct_message_notifications" },
      extra: {
        roomId: ROOM_ID,
        messageId: MESSAGE_ID,
        recipientCount: 2,
      },
    });
    expect(createNotificationMock).not.toHaveBeenCalled();
  });
});

it("strict fan-out propagates recipient failure to the outbox", async () => {
  createNotificationMock.mockRejectedValueOnce(
    new Error("notification persistence failed"),
  );
  await expect(
    emitChatDirectMessageNotifications({
      roomId: ROOM_ID,
      roomName: "Room",
      organizationId: "org_1",
      messageId: MESSAGE_ID,
      content: "ship it",
      authorUserId: null,
      authorName: "Bot",
      recipientUserIds: [PEER_ID],
      throwOnError: true,
    }),
  ).rejects.toThrow("notification persistence failed");
  expect(createNotificationMock).toHaveBeenCalledOnce();
});
