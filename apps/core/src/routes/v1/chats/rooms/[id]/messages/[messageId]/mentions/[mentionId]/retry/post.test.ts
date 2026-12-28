import { beforeEach, describe, expect, it, vi } from "vitest";

import { publishChatRoomMessageRealtime } from "@/helpers/chat-room-message-realtime";
import { coreEvlogMiddleware, recordCoreError } from "@/lib/evlog";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthVariables } from "@/middleware/auth";
import { dispatchChatRoomMention } from "@/services/chat-room-coworker-dispatch.service";
import { expectCoreLog } from "@/test/core-log";

import mountRetryChatRoomMention from "./post";

const {
  chatRoomMessageGroupByMock,
  dispatchChatRoomMentionMock,
  publishChatRoomMessageRealtimeMock,
} = vi.hoisted(() => ({
  chatRoomMessageGroupByMock: vi.fn(),
  dispatchChatRoomMentionMock: vi.fn(),
  publishChatRoomMessageRealtimeMock: vi.fn(),
}));

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const {
  roomFindFirstMock,
  organizationFindUniqueMock,
  memberFindUniqueMock,
  messageFindFirstMock,
  messageFindUniqueOrThrowMock,
  mentionResetMock,
  mentionFindFirstMock,
  prismaTransactionMock,
  waitUntilMock,
  turnFindUniqueMock,
  turnUpdateManyMock,
} = vi.hoisted(() => ({
  turnFindUniqueMock: vi.fn(),
  turnUpdateManyMock: vi.fn(),
  roomFindFirstMock: vi.fn(),
  organizationFindUniqueMock: vi.fn(),
  memberFindUniqueMock: vi.fn(),
  messageFindFirstMock: vi.fn(),
  messageFindUniqueOrThrowMock: vi.fn(),
  mentionResetMock: vi.fn(),
  mentionFindFirstMock: vi.fn(),
  prismaTransactionMock: vi.fn(),
  waitUntilMock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    chatRoomMessage: { groupBy: chatRoomMessageGroupByMock },
    $transaction: prismaTransactionMock,
  },
}));

vi.mock("@vercel/functions", () => ({
  waitUntil: waitUntilMock,
}));

vi.mock("@/services/chat-room-coworker-dispatch.service", () => ({
  dispatchChatRoomMention: dispatchChatRoomMentionMock,
}));

vi.mock("@/helpers/chat-room-message-realtime", () => ({
  publishChatRoomMessageRealtime: publishChatRoomMessageRealtimeMock,
}));

const ROOM_ID = "550e8400-e29b-41d4-a716-446655440000";
const MESSAGE_ID = "550e8400-e29b-41d4-a716-446655440001";
const MENTION_ID = "550e8400-e29b-41d4-a716-446655440002";
const USER_ID = "user_123";
const OTHER_USER_ID = "user_456";
const COWORKER_ID = "cow_123";

const tx = {
  chatRoom: {
    findFirst: roomFindFirstMock,
  },
  organization: {
    findUnique: organizationFindUniqueMock,
  },
  member: {
    findUnique: memberFindUniqueMock,
  },
  chatRoomMessage: {
    groupBy: vi.fn(),
    findFirst: messageFindFirstMock,
    findUniqueOrThrow: messageFindUniqueOrThrowMock,
  },
  chatRoomMention: {
    updateManyAndReturn: mentionResetMock,
    findFirst: mentionFindFirstMock,
  },
  sokoBotTurn: {
    findUnique: turnFindUniqueMock,
    updateMany: turnUpdateManyMock,
  },
};

function createApp(
  authContext: AuthVariables["authContext"],
  options: { evlog?: boolean } = {},
) {
  const app = new OpenAPIHonoWithAuth();
  if (options.evlog) app.use("*", coreEvlogMiddleware());

  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", authContext);
    return await next();
  });

  mountRetryChatRoomMention(app);
  return app;
}

const userAuthContext: AuthVariables["authContext"] = {
  actor: "user",
  authenticationMethod: "session",
  userId: USER_ID,
  organizationId: "org_1",
  role: "user",
};

const otherUserAuthContext: AuthVariables["authContext"] = {
  actor: "user",
  userId: OTHER_USER_ID,
  organizationId: "org_1",
  role: "user",
};

const coworkerAuthContext: AuthVariables["authContext"] = {
  actor: "coworker",
  coworkerId: "coworker_1",
  vendorId: "vendor_1",
};

const pendingMention = {
  id: MENTION_ID,
  coworkerId: COWORKER_ID,
  sokoBotId: null,
  status: "pending",
  responseMessageId: null,
};

const mappedMessage = {
  id: MESSAGE_ID,
  roomId: ROOM_ID,
  parentMessageId: null,
  content: "hello @hannah",
  createdAt: new Date("2026-07-01T12:00:00.000Z"),
  deletedAt: null,
  editedAt: null,
  senderUserId: USER_ID,
  senderCoworkerId: null,
  metadata: null,
  senderUser: {
    id: USER_ID,
    name: "Ada",
    email: "ada@example.com",
    image: null,
  },
  senderCoworker: null,
  mentionsAsSource: [pendingMention],
  reactions: [],
  pins: [],
  replies: [],
};

async function retryMention(auth = userAuthContext) {
  const app = createApp(auth);
  return app.request(
    `/${ROOM_ID}/messages/${MESSAGE_ID}/mentions/${MENTION_ID}/retry`,
    { method: "POST" },
  );
}

beforeEach(() => {
  tx.chatRoomMessage.groupBy.mockResolvedValue([]);
  chatRoomMessageGroupByMock.mockResolvedValue([]);
  dispatchChatRoomMentionMock.mockResolvedValue(undefined);
  publishChatRoomMessageRealtimeMock.mockResolvedValue(undefined);
});

describe("POST /chats/rooms/:id/messages/:messageId/mentions/:mentionId/retry", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaTransactionMock.mockImplementation(
      async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx),
    );
    roomFindFirstMock.mockResolvedValue({
      id: ROOM_ID,
      organizationId: "org_1",
      kind: "channel",
      name: "general",
      archivedAt: null,
      userMembers: [{ userId: USER_ID }],
      coworkerMembers: [],
      sokoBotMembers: [],
    });
    organizationFindUniqueMock.mockResolvedValue({ id: "org_1" });
    memberFindUniqueMock.mockResolvedValue({
      id: "member_1",
      userId: USER_ID,
      organizationId: "org_1",
      role: "member",
    });
    messageFindFirstMock.mockResolvedValue({
      id: MESSAGE_ID,
      deletedAt: null,
      senderUserId: USER_ID,
      metadata: null,
    });
    mentionResetMock.mockResolvedValue([
      { network: null, preprodGeneration: null },
    ]);
    mentionFindFirstMock.mockResolvedValue(null);
    messageFindUniqueOrThrowMock.mockResolvedValue(mappedMessage);
    waitUntilMock.mockImplementation(() => {});
    turnFindUniqueMock.mockResolvedValue(null);
    turnUpdateManyMock.mockResolvedValue({ count: 1 });
  });

  it("forbids an API key from retrying a local Coworker mention", async () => {
    mentionResetMock.mockResolvedValue([]);
    mentionFindFirstMock.mockResolvedValue({
      id: MENTION_ID,
      runtimeStartedAt: null,
      coworker: { chatRuntimeOwnerUserId: USER_ID },
    });
    const response = await retryMention({
      ...userAuthContext,
      authenticationMethod: "api_key",
    });
    expect(response.status).toBe(403);
    expect(mentionResetMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [
            { coworker: null },
            { coworker: { chatRuntimeOwnerUserId: null } },
          ],
        }),
      }),
    );
  });

  it("lets go of the failed Soko Bot turn so the retry starts its own", async () => {
    turnFindUniqueMock.mockResolvedValue({
      id: "turn_failed",
      status: "FAILED",
      deliveries: [],
    });

    const response = await retryMention();

    expect(response.status).toBe(200);
    expect(turnUpdateManyMock).toHaveBeenCalledWith({
      where: {
        id: "turn_failed",
        chatMentionId: MENTION_ID,
        status: "FAILED",
      },
      data: { chatMentionId: null },
    });
    expect(dispatchChatRoomMention).toHaveBeenCalledWith(MENTION_ID);
  });

  it("dispatches only after the pending snapshot is published, so it cannot overwrite sent or completed", async () => {
    // Held open until the request has reached the publish; released in finally
    // so a regression reports its own failure, not a hung cleanup.
    let release: () => void = () => {};
    let entered: () => void = () => {};
    const reachedPublish = new Promise<void>((resolve) => {
      entered = resolve;
    });
    publishChatRoomMessageRealtimeMock.mockImplementation(() => {
      entered();
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    });
    try {
      const response = await retryMention();

      expect(response.status).toBe(200);
      await reachedPublish;
      expect(publishChatRoomMessageRealtime).toHaveBeenCalledWith(
        expect.anything(),
        "mention_status",
      );
      await new Promise((r) => setImmediate(r));
      expect(dispatchChatRoomMention).not.toHaveBeenCalled();
    } finally {
      release();
    }
    await Promise.all(waitUntilMock.mock.calls.map(([promise]) => promise));
    expect(dispatchChatRoomMention).toHaveBeenCalledWith(MENTION_ID);
  });

  it.each([
    ["completed", { status: "COMPLETED", deliveries: [] }],
    ["still delivering", { status: "FAILED", deliveries: [{ id: "d1" }] }],
    ["still running", { status: "RUNNING", deliveries: [] }],
  ])("keeps a turn that is %s on the mention", async (_label, turn) => {
    turnFindUniqueMock.mockResolvedValue({ id: "turn_1", ...turn });

    const response = await retryMention();

    expect(response.status).toBe(200);
    expect(turnUpdateManyMock).not.toHaveBeenCalled();
  });

  it("runs the redispatch as background work, so a failure inside it is not put on the retry request's event", async () => {
    const errors = expectCoreLog("error", "Probe failure inside the dispatch");
    // Real dispatch reaches shared code (the calendar prune) whose
    // `recordCoreError` would otherwise find this request still live.
    vi.mocked(dispatchChatRoomMention).mockImplementationOnce(async () => {
      recordCoreError(
        { operation: "chat_room_mention_dispatch" },
        { message: "Probe failure inside the dispatch", why: "A probe" },
      );
    });

    const response = await createApp(userAuthContext, { evlog: true }).request(
      `/${ROOM_ID}/messages/${MESSAGE_ID}/mentions/${MENTION_ID}/retry`,
      { method: "POST" },
    );

    expect(response.status).toBe(200);
    expect(errors[0]?.event).toMatchObject({
      operation: "chat_room_mention_dispatch",
    });
    expect(errors[0]?.event.method).toBeUndefined();
  });

  it("resets a failed mention to pending, publishes status, and redispatches", async () => {
    const response = await retryMention();

    expect(response.status).toBe(200);
    expect(mentionResetMock).toHaveBeenCalledWith({
      where: {
        id: MENTION_ID,
        messageId: MESSAGE_ID,
        status: "failed",
        runtimeStartedAt: null,
      },
      data: {
        status: "pending",
        error: null,
        runtimeQueuedUntil: null,
        runtimeKeyId: null,
        runtimeRunnerId: null,
        runtimeLeaseExpiresAt: null,
      },
      select: { network: true, preprodGeneration: true },
    });
    expect(waitUntilMock).toHaveBeenCalled();
    expect(dispatchChatRoomMention).toHaveBeenCalledWith(MENTION_ID);
    expect(publishChatRoomMessageRealtime).toHaveBeenCalledWith(
      mappedMessage,
      "mention_status",
    );

    const body = await response.json();
    expect(body.data.mentions).toEqual([
      {
        id: MENTION_ID,
        coworkerId: COWORKER_ID,
        sokoBotId: null,
        status: "pending",
        responseMessageId: null,
      },
    ]);
  });

  it("returns 403 when a non-mentioner retries", async () => {
    const response = await retryMention(otherUserAuthContext);

    expect(response.status).toBe(403);
    expect(mentionResetMock).not.toHaveBeenCalled();
    expect(dispatchChatRoomMention).not.toHaveBeenCalled();
  });

  it("returns 403 for coworker actors", async () => {
    const response = await retryMention(coworkerAuthContext);

    expect(response.status).toBe(403);
    expect(mentionResetMock).not.toHaveBeenCalled();
  });

  it("returns 404 when the mention is missing", async () => {
    mentionResetMock.mockResolvedValue([]);
    mentionFindFirstMock.mockResolvedValue(null);

    const response = await retryMention();

    expect(response.status).toBe(404);
    expect(dispatchChatRoomMention).not.toHaveBeenCalled();
  });

  it("returns 409 when the mention is not failed", async () => {
    mentionResetMock.mockResolvedValue([]);
    mentionFindFirstMock.mockResolvedValue({
      id: MENTION_ID,
      status: "sent",
    });

    const response = await retryMention();

    expect(response.status).toBe(409);
    expect(dispatchChatRoomMention).not.toHaveBeenCalled();
  });

  it("returns 409 for a pull turn its runtime already started", async () => {
    mentionResetMock.mockResolvedValue([]);
    mentionFindFirstMock.mockResolvedValue({
      id: MENTION_ID,
      runtimeStartedAt: new Date("2026-07-01T12:01:00.000Z"),
    });

    const response = await retryMention();

    expect(response.status).toBe(409);
    expect(await response.text()).toMatch(/Ask again/);
    expect(dispatchChatRoomMention).not.toHaveBeenCalled();
  });

  it("returns 400 when the source message is deleted", async () => {
    messageFindFirstMock.mockResolvedValue({
      id: MESSAGE_ID,
      deletedAt: new Date("2026-07-01T12:01:00.000Z"),
      senderUserId: USER_ID,
      metadata: null,
    });

    const response = await retryMention();

    expect(response.status).toBe(400);
    expect(mentionResetMock).not.toHaveBeenCalled();
    expect(dispatchChatRoomMention).not.toHaveBeenCalled();
  });

  it("returns 400 for a membership status message", async () => {
    messageFindFirstMock.mockResolvedValue({
      id: MESSAGE_ID,
      deletedAt: null,
      senderUserId: USER_ID,
      metadata: {
        membership: {
          action: "joined",
          subject: { type: "user", id: USER_ID, name: "Ada" },
        },
      },
    });

    const response = await retryMention();

    expect(response.status).toBe(400);
    expect(mentionResetMock).not.toHaveBeenCalled();
  });

  it("returns 404 when the message is missing", async () => {
    messageFindFirstMock.mockResolvedValue(null);

    const response = await retryMention();

    expect(response.status).toBe(404);
    expect(mentionResetMock).not.toHaveBeenCalled();
  });
});
