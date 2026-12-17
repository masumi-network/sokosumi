import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { coreEvlogMiddleware } from "@/lib/evlog";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthVariables } from "@/middleware/auth";
import {
  expectBackgroundProbe,
  probeBackgroundFailure,
} from "@/test/background-probe";
import { expectCoreLogWhys } from "@/test/core-log";

import mountPostRoomMessage from "./post";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const {
  roomFindFirstMock,
  roomUpdateMock,
  messageFindFirstMock,
  messageFindUniqueMock,
  messageFindManyMock,
  messageCreateMock,
  membershipFindManyMock,
  readStateUpsertMock,
  threadReadUpsertMock,
  organizationFindUniqueMock,
  memberFindUniqueMock,
  memberFindManyMock,
  prismaTransactionMock,
  dispatchMock,
  emitChatMentionNotificationsMock,
  emitChatDirectMessageNotificationsMock,
  emitChatRoomMessageCreatedEffectsMock,
  waitUntilMock,
  scheduleUnfurlsMock,
  publishChatRoomsChangedMock,
  userFindManyMock,
} = vi.hoisted(() => ({
  roomFindFirstMock: vi.fn(),
  roomUpdateMock: vi.fn(),
  messageFindFirstMock: vi.fn(),
  messageFindUniqueMock: vi.fn(),
  messageFindManyMock: vi.fn(),
  messageCreateMock: vi.fn(),
  membershipFindManyMock: vi.fn(),
  readStateUpsertMock: vi.fn(),
  threadReadUpsertMock: vi.fn(),
  organizationFindUniqueMock: vi.fn(),
  memberFindUniqueMock: vi.fn(),
  memberFindManyMock: vi.fn(),
  prismaTransactionMock: vi.fn(),
  dispatchMock: vi.fn(),
  emitChatMentionNotificationsMock: vi.fn(),
  emitChatDirectMessageNotificationsMock: vi.fn(),
  emitChatRoomMessageCreatedEffectsMock: vi.fn(),
  waitUntilMock: vi.fn(),
  scheduleUnfurlsMock: vi.fn(),
  publishChatRoomsChangedMock: vi.fn(),
  userFindManyMock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    user: { findMany: userFindManyMock },
    $transaction: prismaTransactionMock,
    chatRoom: {
      findFirst: roomFindFirstMock,
    },
    chatRoomMessage: {
      groupBy: chatRoomMessageGroupByMock,
      findUnique: messageFindUniqueMock,
    },
    chatRoomUserMember: {
      findMany: membershipFindManyMock,
    },
  },
}));

vi.mock("@vercel/functions", () => ({
  waitUntil: waitUntilMock,
}));

const { resolveMessageSkillsMock } = vi.hoisted(() => ({
  resolveMessageSkillsMock: vi.fn(),
}));
vi.mock("@/services/skill-catalog.service", () => ({
  resolveMessageSkills: resolveMessageSkillsMock,
}));

vi.mock("@/services/chat-room-coworker-dispatch.service", () => ({
  dispatchChatRoomMention: dispatchMock,
}));

vi.mock("@/services/chat-room-message-unfurl.service", () => ({
  scheduleChatRoomMessageUnfurls: scheduleUnfurlsMock,
}));

const { enqueueChatMessageSignalMock } = vi.hoisted(() => ({
  enqueueChatMessageSignalMock: vi.fn(),
}));
vi.mock("@/services/chat-message-signals.service", () => ({
  // A promise, as waitUntil is handed one; resetting mocks keeps it so.
  enqueueChatMessageSignal: async (messageId: string) => {
    enqueueChatMessageSignalMock(messageId);
  },
}));

vi.mock("@/helpers/chat-mention-notifications", () => ({
  emitChatMentionNotifications: (...args: unknown[]) =>
    emitChatMentionNotificationsMock(...args),
}));

const { persistChatHumanMentionsMock, emitChatHumanMentionNotificationsMock } =
  vi.hoisted(() => ({
    persistChatHumanMentionsMock: vi.fn(),
    emitChatHumanMentionNotificationsMock: vi.fn(),
  }));

// The human route keeps the real room-shape rule; only the assistant seams
// are stubbed, and they have tests of their own.
vi.mock("@/helpers/chat-human-mentions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/helpers/chat-human-mentions")>()),
  persistChatHumanMentions: (...args: unknown[]) =>
    persistChatHumanMentionsMock(...args),
  emitChatHumanMentionNotifications: (...args: unknown[]) =>
    emitChatHumanMentionNotificationsMock(...args),
}));

vi.mock(
  "@/helpers/chat-direct-message-notifications",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/helpers/chat-direct-message-notifications")
      >();
    return {
      ...actual,
      emitChatDirectMessageNotifications: (...args: unknown[]) =>
        emitChatDirectMessageNotificationsMock(...args),
    };
  },
);

vi.mock(
  "@/helpers/chat-room-message-created-effects",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/helpers/chat-room-message-created-effects")
      >();
    return {
      ...actual,
      emitChatRoomMessageCreatedEffects: (
        ...args: Parameters<typeof actual.emitChatRoomMessageCreatedEffects>
      ) => {
        emitChatRoomMessageCreatedEffectsMock(...args);
        return actual.emitChatRoomMessageCreatedEffects(...args);
      },
    };
  },
);

vi.mock("@/lib/ably/publish", () => ({
  publishChatRoomsChanged: publishChatRoomsChangedMock,
}));

vi.mock("@/helpers/chat-room-message-realtime", () => ({
  publishChatRoomMessageRealtime: publishChatRoomMessageRealtimeMock,
}));

import { expectConsole } from "@sokosumi/utils/test-console";
import { publishChatRoomMessageRealtime } from "@/helpers/chat-room-message-realtime";

const { chatRoomMessageGroupByMock, publishChatRoomMessageRealtimeMock } =
  vi.hoisted(() => ({
    chatRoomMessageGroupByMock: vi.fn(),
    publishChatRoomMessageRealtimeMock: vi.fn(),
  }));

const ROOM_ID = "550e8400-e29b-41d4-a716-446655440000";
const PARENT_MESSAGE_ID = "550e8400-e29b-41d4-a716-446655440001";
const MESSAGE_ID = "550e8400-e29b-41d4-a716-446655440002";
const MENTION_ID = "550e8400-e29b-41d4-a716-446655440003";
const QUOTE_MESSAGE_ID = "550e8400-e29b-41d4-a716-446655440004";
const SOURCE_ROOM_ID = "550e8400-e29b-41d4-a716-446655440005";
const COWORKER_ID = "coworker_1";
const SOKO_BOT_ID = "01960001-0001-7001-8001-000000000099";
const USER_ID = "user_123";
const ALICE_ID = "user_alice";
const BOB_ID = "user_bob";

const quoteSnapshot = {
  messageId: QUOTE_MESSAGE_ID,
  authorName: "Alice",
  snippet: "Earlier point about launch risk",
  attachment: null,
  attachments: [],
};

const launchAttachment = {
  fileName: "launch.png",
  url: "https://blob.example/launch.png",
  mediaKind: "image" as const,
};
const imageQuoteContent =
  "see this [launch.png](https://blob.example/launch.png) [risk.png](https://blob.example/risk.png)";
const imageQuoteSnapshot = {
  messageId: QUOTE_MESSAGE_ID,
  authorName: "Alice",
  snippet: "see this",
  attachment: launchAttachment,
  attachments: [
    launchAttachment,
    {
      fileName: "risk.png",
      url: "https://blob.example/risk.png",
      mediaKind: "image" as const,
    },
  ],
};

const tx = {
  chatRoom: {
    findFirst: roomFindFirstMock,
    update: roomUpdateMock,
  },
  chatRoomMessage: {
    groupBy: vi.fn(),
    findFirst: messageFindFirstMock,
    findUnique: messageFindUniqueMock,
    findMany: messageFindManyMock,
    create: messageCreateMock,
  },
  chatRoomReadState: {
    upsert: readStateUpsertMock,
  },
  chatRoomThreadReadState: {
    upsert: threadReadUpsertMock,
  },
  chatRoomUserMember: {
    findMany: membershipFindManyMock,
  },
  organization: {
    findUnique: organizationFindUniqueMock,
  },
  workspace: {
    findFirst: vi.fn().mockResolvedValue(null),
  },
  coworkerGrant: {
    findUnique: vi.fn().mockResolvedValue(null),
  },
  member: {
    findUnique: memberFindUniqueMock,
    findMany: memberFindManyMock,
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

  mountPostRoomMessage(app);
  return app;
}

const userAuthContext: AuthVariables["authContext"] = {
  actor: "user",
  authenticationMethod: "session",
  userId: USER_ID,
  organizationId: "org_1",
  role: "user",
};

const coworkerAuthContext: AuthVariables["authContext"] = {
  actor: "coworker",
  coworkerId: COWORKER_ID,
  vendorId: "vendor_1",
};

const sokoBotAuthContext: AuthVariables["authContext"] = {
  actor: "sokoBot",
  scope: "personal",
  sokoBotId: SOKO_BOT_ID,
  userId: USER_ID,
  workspaceId: "01960001-0001-7001-8001-000000000088",
  organizationId: "org_1",
};

function roomWithMembers(
  overrides: {
    kind?: "channel" | "direct";
    directKey?: string | null;
    name?: string;
    userMembers?: Array<{
      userId: string;
      user: { name: string };
    }>;
    coworkerMembers?: Array<{
      coworker: {
        id: string;
        name: string;
        slug: string;
        caption: string | null;
        image: string | null;
      };
    }>;
    sokoBotMembers?: Array<{
      sokoBot: {
        id: string;
        name: string | null;
        avatarImageUrl: string | null;
        avatarSeed: string | null;
        sharedRoomId: string | null;
        userId: string;
        user: { name: string } | null;
      };
    }>;
  } = {},
) {
  return {
    id: ROOM_ID,
    organizationId: "org_1",
    name: overrides.name ?? "general",
    slug: "general",
    kind: overrides.kind ?? "channel",
    directKey: overrides.directKey ?? null,
    topic: null,
    createdByUserId: USER_ID,
    createdAt: new Date("2025-01-01T00:00:00.000Z"),
    updatedAt: new Date("2025-01-01T00:00:00.000Z"),
    archivedAt: null,
    userMembers: overrides.userMembers ?? [],
    coworkerMembers: overrides.coworkerMembers ?? [
      {
        coworker: {
          id: COWORKER_ID,
          name: "Hannah",
          slug: "hannah",
          caption: null,
          image: null,
        },
      },
    ],
    sokoBotMembers: overrides.sokoBotMembers ?? [],
  };
}

function coworkerOnlyDirectRoom() {
  return {
    id: ROOM_ID,
    organizationId: null,
    name: "Hannah",
    slug: "hannah",
    kind: "direct",
    providerConversationId: "conv_remote_1",
    userMembers: [
      {
        userId: USER_ID,
        user: { name: "Patrick" },
      },
    ],
    coworkerMembers: [
      {
        coworker: {
          id: COWORKER_ID,
          name: "Hannah",
          slug: "hannah",
        },
      },
    ],
    sokoBotMembers: [],
  };
}

function createdMessage(
  overrides: Partial<{
    content: string;
    senderUserId: string | null;
    senderCoworkerId: string | null;
    senderSokoBotId: string | null;
    parentMessageId: string | null;
    metadata: Record<string, unknown> | null;
    mentionsAsSource: Array<{
      id: string;
      coworkerId: string | null;
      sokoBotId: string | null;
      status: string;
      responseMessageId: string | null;
    }>;
  }> = {},
) {
  return {
    id: MESSAGE_ID,
    roomId: ROOM_ID,
    parentMessageId: overrides.parentMessageId ?? null,
    senderUserId: overrides.senderUserId ?? null,
    senderCoworkerId: overrides.senderCoworkerId ?? null,
    senderSokoBotId: overrides.senderSokoBotId ?? null,
    content: overrides.content ?? "hello",
    metadata: overrides.metadata ?? null,
    createdAt: new Date("2025-01-02T00:00:00.000Z"),
    editedAt: null,
    senderUser: overrides.senderUserId
      ? {
          id: overrides.senderUserId,
          name: "Patrick",
          email: "patrick@example.com",
          image: null,
          sessions: [],
        }
      : null,
    senderCoworker: overrides.senderCoworkerId
      ? {
          id: overrides.senderCoworkerId,
          name: "Hannah",
          slug: "hannah",
          caption: null,
          image: null,
        }
      : null,
    senderSokoBot: overrides.senderSokoBotId
      ? {
          id: overrides.senderSokoBotId,
          name: "Nora",
          avatarImageUrl: null,
          avatarSeed: null,
          avatarCode: null,
          sharedRoomId: null,
          userId: USER_ID,
          user: { name: "Patrick" },
        }
      : null,
    mentionsAsSource: overrides.mentionsAsSource ?? [],
    reactions: [],
    replies: [],
    pins: [],
  };
}

function quotedSourceMessage(
  overrides: Partial<{
    id: string;
    content: string;
    senderUserName: string | null;
    senderCoworkerName: string | null;
  }> = {},
) {
  return {
    id: overrides.id ?? QUOTE_MESSAGE_ID,
    content: overrides.content ?? "Earlier point about launch risk",
    senderUser:
      overrides.senderUserName === null
        ? null
        : {
            name: overrides.senderUserName ?? "Alice",
          },
    senderCoworker:
      overrides.senderCoworkerName != null
        ? { name: overrides.senderCoworkerName }
        : null,
  };
}

beforeEach(() => {
  tx.chatRoomMessage.groupBy.mockResolvedValue([]);
  chatRoomMessageGroupByMock.mockResolvedValue([]);
  persistChatHumanMentionsMock.mockResolvedValue([]);
  emitChatHumanMentionNotificationsMock.mockResolvedValue(undefined);
  publishChatRoomMessageRealtimeMock.mockResolvedValue(undefined);
  vi.clearAllMocks();
  membershipFindManyMock.mockResolvedValue([]);
  userFindManyMock.mockImplementation(
    async ({ where }: { where: { id: { in: string[] } } }) =>
      where.id.in.map((id) => ({
        id,
        pushOptIn: false,
        notificationPreferences: [
          { category: "CHAT_ROOM_MESSAGE", channel: "IN_APP", enabled: false },
          { category: "CHAT_MENTION", channel: "IN_APP", enabled: false },
          {
            category: "CHAT_DIRECT_MESSAGE",
            channel: "IN_APP",
            enabled: false,
          },
        ],
      })),
  );
  publishChatRoomsChangedMock.mockResolvedValue(undefined);
  prismaTransactionMock.mockImplementation(async (callback) => callback(tx));
  organizationFindUniqueMock.mockResolvedValue({ id: "org_1" });
  memberFindUniqueMock.mockResolvedValue({ role: "member" });
  memberFindManyMock.mockResolvedValue([]);
  roomUpdateMock.mockResolvedValue({});
  readStateUpsertMock.mockResolvedValue({});
  threadReadUpsertMock.mockResolvedValue({
    parentMessageId: PARENT_MESSAGE_ID,
    lastReadAt: new Date("2026-07-02T12:00:00.000Z"),
  });
  messageFindUniqueMock.mockResolvedValue(null);
  emitChatMentionNotificationsMock.mockResolvedValue(undefined);
  emitChatDirectMessageNotificationsMock.mockResolvedValue(undefined);
  dispatchMock.mockResolvedValue(undefined);
  scheduleUnfurlsMock.mockResolvedValue({
    messageId: MESSAGE_ID,
    attempted: 0,
    persisted: 0,
  });
  waitUntilMock.mockImplementation((promise: Promise<unknown>) => {
    void promise.catch(() => {});
  });
});

afterEach(async () => {
  await Promise.allSettled(
    waitUntilMock.mock.calls.map(([promise]) => promise),
  );
});

describe("POST /chats/rooms/{id}/messages", () => {
  it.each([
    { authenticationMethod: "api_key" as const, delegated: true },
    { authenticationMethod: "oauth" as const, delegated: true },
    {
      authenticationMethod: "oauth" as const,
      firstPartyClient: true,
      delegated: false,
    },
    {
      authenticationMethod: "session" as const,
      impersonatedBy: "admin",
      delegated: true,
    },
    { authenticationMethod: "session" as const, delegated: false },
  ])(
    "stamps delegated posts from $authenticationMethod ($delegated)",
    async ({ delegated, ...auth }) => {
      roomFindFirstMock.mockResolvedValue(
        roomWithMembers({
          kind: "channel",
          userMembers: [{ userId: USER_ID, user: { name: USER_ID } }],
        }),
      );
      messageCreateMock.mockResolvedValue(
        createdMessage({ senderUserId: USER_ID }),
      );
      const response = await createApp({ ...userAuthContext, ...auth }).request(
        `/${ROOM_ID}/messages`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: "Hello" }),
        },
      );
      expect(response.status).toBe(201);
      expect(messageCreateMock.mock.calls[0]?.[0].data.metadata?.source).toBe(
        delegated ? "delegated_user" : undefined,
      );
    },
  );

  it.each([
    { kind: "channel" as const, recipients: [ALICE_ID, BOB_ID] },
    { kind: "direct" as const, recipients: [ALICE_ID] },
    { kind: "direct" as const, recipients: [ALICE_ID, BOB_ID] },
  ])(
    "invalidates $kind members with notifications disabled after a committed message",
    async ({ kind, recipients }) => {
      roomFindFirstMock.mockResolvedValue(
        roomWithMembers({
          kind,
          userMembers: [USER_ID, ...recipients, ALICE_ID].map((userId) => ({
            userId,
            user: { name: userId },
          })),
        }),
      );
      messageCreateMock.mockResolvedValue(
        createdMessage({ senderUserId: USER_ID }),
      );
      const response = await createApp(userAuthContext).request(
        `/${ROOM_ID}/messages`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: "Hello" }),
        },
      );
      await Promise.all(waitUntilMock.mock.calls.map(([promise]) => promise));
      expect(response.status).toBe(201);
      expect(publishChatRoomsChangedMock).toHaveBeenCalledExactlyOnceWith({
        userIds: [USER_ID, ...recipients],
        collections: ["active"],
        roomId: ROOM_ID,
      });
    },
  );

  it.each([coworkerAuthContext, sokoBotAuthContext])(
    "invalidates all human members for a non-human sender ($actor)",
    async (auth) => {
      roomFindFirstMock.mockResolvedValue(roomWithMembers());
      membershipFindManyMock.mockResolvedValue([
        { userId: ALICE_ID },
        { userId: BOB_ID },
        { userId: ALICE_ID },
      ]);
      messageCreateMock.mockResolvedValue(
        createdMessage(
          auth.actor === "coworker"
            ? { senderCoworkerId: COWORKER_ID }
            : { senderSokoBotId: SOKO_BOT_ID },
        ),
      );
      const response = await createApp(auth).request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "Hello" }),
      });
      await Promise.all(waitUntilMock.mock.calls.map(([promise]) => promise));
      expect(response.status).toBe(201);
      expect(publishChatRoomsChangedMock).toHaveBeenCalledExactlyOnceWith({
        userIds: [ALICE_ID, BOB_ID],
        collections: ["active"],
        roomId: ROOM_ID,
      });
    },
  );

  it("keeps invalidation independent of failed notification discovery", async () => {
    expectCoreLogWhys(
      "error",
      "A chat message's notifications or reader refresh failed",
      [
        "Notifying the room's members of a new message failed after it was saved",
      ],
    );
    const publishing = Promise.withResolvers<void>();
    publishChatRoomsChangedMock.mockReturnValueOnce(publishing.promise);
    userFindManyMock.mockRejectedValueOnce(
      new Error("notification lookup failed"),
    );
    roomFindFirstMock.mockResolvedValue(
      roomWithMembers({
        userMembers: [USER_ID, ALICE_ID].map((userId) => ({
          userId,
          user: { name: userId },
        })),
      }),
    );
    messageCreateMock.mockResolvedValue(
      createdMessage({ senderUserId: USER_ID }),
    );
    const response = await createApp(userAuthContext).request(
      `/${ROOM_ID}/messages`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "Hello" }),
      },
    );
    let effectsSettled = false;
    const effects = Promise.allSettled(
      waitUntilMock.mock.calls.map(([promise]) => promise),
    ).then(() => {
      effectsSettled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(effectsSettled).toBe(false);
    publishing.resolve();
    await effects;
    expect(response.status).toBe(201);
    expect(publishChatRoomsChangedMock).toHaveBeenCalledExactlyOnceWith({
      userIds: [USER_ID, ALICE_ID],
      collections: ["active"],
      roomId: ROOM_ID,
    });
    expect(publishChatRoomMessageRealtime).toHaveBeenCalled();
  });

  it("answers 201 while the Ably publish is stalled (SOKOSUMI-CORE-60)", async () => {
    roomFindFirstMock.mockResolvedValue(roomWithMembers());
    messageCreateMock.mockResolvedValue(
      createdMessage({ senderUserId: USER_ID }),
    );
    let release: () => void = () => {};
    publishChatRoomMessageRealtimeMock.mockReturnValue(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    const response = await createApp(userAuthContext).request(
      `/${ROOM_ID}/messages`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "Hello" }),
      },
    );
    // Reached only if the route did not await the stalled publish.
    expect(response.status).toBe(201);
    expect(publishChatRoomMessageRealtime).toHaveBeenCalledWith(
      expect.anything(),
      "create",
    );
    release();
    await Promise.all(waitUntilMock.mock.calls.map(([promise]) => promise));
  });

  it.each([undefined, "11111111-1111-4111-8111-111111111111"])(
    "refuses a room or thread message to a Direct whose peer has left (parent %s)",
    async (parentMessageId) => {
      roomFindFirstMock.mockResolvedValue(
        roomWithMembers({
          kind: "direct",
          directKey: `${USER_ID}:${ALICE_ID}`,
          userMembers: [{ userId: USER_ID, user: { name: USER_ID } }],
          coworkerMembers: [],
          sokoBotMembers: [],
        }),
      );
      const response = await createApp(userAuthContext).request(
        `/${ROOM_ID}/messages`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: "Hello?", parentMessageId }),
        },
      );
      expect(response.status).toBe(403);
      expect(messageCreateMock).not.toHaveBeenCalled();
      expect(publishChatRoomMessageRealtime).not.toHaveBeenCalled();
    },
  );

  it("publishes no invalidation when message creation rolls back", async () => {
    expectConsole("error", "Error: transaction rolled back");
    prismaTransactionMock.mockRejectedValueOnce(
      new Error("transaction rolled back"),
    );
    const response = await createApp(userAuthContext).request(
      `/${ROOM_ID}/messages`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "Hello" }),
      },
    );
    expect(response.status).toBe(500);
    expect(publishChatRoomsChangedMock).not.toHaveBeenCalled();
    expect(publishChatRoomMessageRealtime).not.toHaveBeenCalled();
  });

  describe("coworker actor", () => {
    it("lets a member coworker post as itself without mention rows", async () => {
      roomFindFirstMock.mockResolvedValue({
        id: ROOM_ID,
        name: "general",
        kind: "channel",
        organizationId: "org_1",
        userMembers: [],
      });
      messageCreateMock.mockResolvedValue(
        createdMessage({ senderCoworkerId: COWORKER_ID }),
      );

      const app = createApp(coworkerAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: "hello" }),
      });

      expect(response.status).toBe(201);
      const body = await response.json();
      expect(body.data.sender.type).toBe("coworker");
      expect(body.data.sender.coworker.id).toBe(COWORKER_ID);
      expect(body.data.mentions).toEqual([]);

      expect(messageCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            senderCoworkerId: COWORKER_ID,
            content: "hello",
          }),
        }),
      );
      const createData = messageCreateMock.mock.calls[0]?.[0]?.data;
      expect(createData?.mentionsAsSource).toBeUndefined();
      expect(createData?.senderUserId).toBeUndefined();
      expect(dispatchMock).not.toHaveBeenCalled();
      expect(readStateUpsertMock).not.toHaveBeenCalled();
      expect(scheduleUnfurlsMock).toHaveBeenCalledWith(MESSAGE_ID);
      // Jev reads people, not coworkers.
      expect(enqueueChatMessageSignalMock).not.toHaveBeenCalled();
      // The unfurl, and the room message the subscribed members asked for.
      expect(waitUntilMock).toHaveBeenCalledTimes(3);

      // Membership is enforced in the room lookup itself.
      expect(roomFindFirstMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            coworkerMembers: { some: { coworkerId: COWORKER_ID } },
          }),
          select: expect.not.objectContaining({
            userMembers: expect.anything(),
          }),
        }),
      );
      expect(membershipFindManyMock).toHaveBeenCalledTimes(1);
    });

    it("emits a CHAT Direct notification to the human in a coworker 1:1", async () => {
      roomFindFirstMock.mockResolvedValue({
        id: ROOM_ID,
        name: "Hannah",
        kind: "direct",
        organizationId: "org_1",
      });
      membershipFindManyMock.mockResolvedValue([{ userId: ALICE_ID }]);
      messageCreateMock.mockResolvedValue(
        createdMessage({
          content: "you were assigned a task",
          senderCoworkerId: COWORKER_ID,
        }),
      );

      const app = createApp(coworkerAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: "you were assigned a task" }),
      });

      expect(response.status).toBe(201);
      expect(membershipFindManyMock).toHaveBeenCalledWith({
        where: { roomId: ROOM_ID },
        select: { userId: true },
      });
      expect(emitChatDirectMessageNotificationsMock).toHaveBeenCalledWith({
        roomId: ROOM_ID,
        roomName: "Hannah",
        organizationId: "org_1",
        messageId: MESSAGE_ID,
        content: "you were assigned a task",
        authorUserId: null,
        authorName: "Hannah",
        parentMessageId: null,
        recipientUserIds: [ALICE_ID],
        mentionedUserIds: [],
      });
      // Scheduled for every room. The emitter leaves a direct room of two to
      // the direct-message row, which is the only place that decision can see
      // how many humans are in it. The roster this route already read goes
      // with it, so the emitter does not ask for it again.
      expect(emitChatRoomMessageCreatedEffectsMock).toHaveBeenCalledWith(
        expect.objectContaining({
          roomKind: "direct",
          memberUserIds: [ALICE_ID],
        }),
      );
      expect(membershipFindManyMock).toHaveBeenCalledTimes(1);
      expect(waitUntilMock).toHaveBeenCalledTimes(4);
    });

    it("sends a named human a mention and the other human the direct row", async () => {
      roomFindFirstMock.mockResolvedValue({
        id: ROOM_ID,
        name: "Hannah",
        kind: "direct",
        organizationId: "org_1",
      });
      membershipFindManyMock.mockResolvedValue([
        { userId: ALICE_ID },
        { userId: BOB_ID },
      ]);
      persistChatHumanMentionsMock.mockResolvedValueOnce([ALICE_ID]);
      messageCreateMock.mockResolvedValue(
        createdMessage({
          content: `@${ALICE_ID} please check`,
          senderCoworkerId: COWORKER_ID,
        }),
      );

      const app = createApp(coworkerAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: `@${ALICE_ID} please check` }),
      });

      expect(response.status).toBe(201);
      expect(persistChatHumanMentionsMock).toHaveBeenCalledWith(tx, {
        messageId: MESSAGE_ID,
        roomId: ROOM_ID,
        content: `@${ALICE_ID} please check`,
        expandAll: true,
      });
      expect(emitChatHumanMentionNotificationsMock).toHaveBeenCalledWith({
        messageId: MESSAGE_ID,
        mentionedUserIds: [ALICE_ID],
      });
      expect(emitChatDirectMessageNotificationsMock).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientUserIds: [ALICE_ID, BOB_ID],
          mentionedUserIds: [ALICE_ID],
        }),
      );
      expect(emitChatRoomMessageCreatedEffectsMock).toHaveBeenCalledWith(
        expect.objectContaining({ mentionedUserIds: [ALICE_ID] }),
      );
    });

    it("notifies nobody of a mention when a coworker post names no member", async () => {
      roomFindFirstMock.mockResolvedValue({
        id: ROOM_ID,
        name: "general",
        kind: "channel",
        organizationId: "org_1",
      });
      messageCreateMock.mockResolvedValue(
        createdMessage({ senderCoworkerId: COWORKER_ID }),
      );

      const app = createApp(coworkerAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: "hello" }),
      });

      expect(response.status).toBe(201);
      expect(persistChatHumanMentionsMock).toHaveBeenCalledOnce();
      expect(emitChatHumanMentionNotificationsMock).not.toHaveBeenCalled();
    });

    /**
     * The direct-message row stops at two humans, so a direct room of three
     * belongs to the room-message emitter alone. Both decisions read the same
     * roster, and only the count tells them apart.
     */
    it("leaves a direct room of three humans to the room message", async () => {
      roomFindFirstMock.mockResolvedValue({
        id: ROOM_ID,
        name: "Hannah",
        kind: "direct",
        organizationId: "org_1",
      });
      membershipFindManyMock.mockResolvedValue([
        { userId: ALICE_ID },
        { userId: BOB_ID },
        { userId: USER_ID },
      ]);
      messageCreateMock.mockResolvedValue(
        createdMessage({ senderCoworkerId: COWORKER_ID }),
      );

      const app = createApp(coworkerAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: "you were assigned a task" }),
      });

      expect(response.status).toBe(201);
      expect(emitChatDirectMessageNotificationsMock).not.toHaveBeenCalled();
      expect(emitChatRoomMessageCreatedEffectsMock).toHaveBeenCalledWith(
        expect.objectContaining({
          roomKind: "direct",
          memberUserIds: [ALICE_ID, BOB_ID, USER_ID],
        }),
      );
    });

    it("emits a room message for coworker posts in a channel", async () => {
      roomFindFirstMock.mockResolvedValue({
        id: ROOM_ID,
        name: "general",
        kind: "channel",
        organizationId: "org_1",
      });
      messageCreateMock.mockResolvedValue(
        createdMessage({
          content: "hello channel",
          senderCoworkerId: COWORKER_ID,
        }),
      );

      const app = createApp(coworkerAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: "hello channel" }),
      });

      expect(response.status).toBe(201);
      expect(membershipFindManyMock).toHaveBeenCalledTimes(1);
      expect(emitChatDirectMessageNotificationsMock).not.toHaveBeenCalled();
      expect(emitChatRoomMessageCreatedEffectsMock).toHaveBeenCalledWith({
        roomId: ROOM_ID,
        roomName: "general",
        roomKind: "channel",
        organizationId: "org_1",
        messageId: MESSAGE_ID,
        content: "hello channel",
        authorUserId: null,
        authorName: "Hannah",
        parentMessageId: null,
        memberUserIds: undefined,
        mentionedUserIds: [],
      });
      expect(waitUntilMock).toHaveBeenCalledTimes(3);
    });

    it("rejects a coworker that is not a room member", async () => {
      roomFindFirstMock.mockResolvedValue(null);

      const app = createApp(coworkerAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: "hello" }),
      });

      expect(response.status).toBe(404);
      expect(messageCreateMock).not.toHaveBeenCalled();
      expect(publishChatRoomsChangedMock).not.toHaveBeenCalled();
    });
  });

  describe("soko bot actor", () => {
    const sharedSokoBotAuthContext: AuthVariables["authContext"] = {
      actor: "sokoBot",
      scope: "workspace",
      sokoBotId: SOKO_BOT_ID,
      userId: null,
      workspaceId: "01960001-0001-7001-8001-000000000088",
      organizationId: "org_1",
      projectId: null,
    };

    it("keeps a shared Soko Bot key to rooms it is a participant in", async () => {
      roomFindFirstMock.mockResolvedValue(null);

      const response = await createApp(sharedSokoBotAuthContext).request(
        `/${ROOM_ID}/messages`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ content: "hello" }),
        },
      );

      expect(response.status).toBe(404);
      expect(roomFindFirstMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            sokoBotMembers: { some: { sokoBotId: SOKO_BOT_ID } },
          }),
        }),
      );
      expect(messageCreateMock).not.toHaveBeenCalled();
    });

    it.each([
      ["personal", sokoBotAuthContext, true],
      ["shared", sharedSokoBotAuthContext, false],
    ])(
      "posts with the %s soko bot sender after membership authorization",
      async (_kind, auth, expandAll) => {
        roomFindFirstMock.mockResolvedValue({
          id: ROOM_ID,
          name: "general",
          kind: "channel",
          organizationId: "org_1",
        });
        messageCreateMock.mockResolvedValue(
          createdMessage({ senderSokoBotId: SOKO_BOT_ID }),
        );

        const app = createApp(auth);
        const response = await app.request(`/${ROOM_ID}/messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ content: "hello" }),
        });

        expect(response.status).toBe(201);
        expect((await response.json()).data.sender.type).toBe("sokoBot");
        // Only a shared bot's "@all" stays unexpanded: its room is the org.
        expect(persistChatHumanMentionsMock).toHaveBeenCalledWith(
          tx,
          expect.objectContaining({ expandAll }),
        );
        expect(messageCreateMock).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              senderCoworkerId: null,
              senderSokoBotId: SOKO_BOT_ID,
            }),
          }),
        );
        expect(roomFindFirstMock).toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({
              sokoBotMembers: {
                some: { sokoBotId: SOKO_BOT_ID },
              },
            }),
          }),
        );
      },
    );
  });

  describe("coworker-only directs", () => {
    it("creates a message without mention rows or dispatch", async () => {
      roomFindFirstMock.mockResolvedValue(coworkerOnlyDirectRoom());
      messageCreateMock.mockResolvedValue(
        createdMessage({ senderUserId: USER_ID }),
      );

      const app = createApp(userAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: "hello coworker" }),
      });

      expect(response.status).toBe(201);
      const body = await response.json();
      expect(body.data.mentions).toEqual([]);

      expect(messageCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            mentionsAsSource: { create: [] },
          }),
        }),
      );
      expect(dispatchMock).not.toHaveBeenCalled();
      expect(scheduleUnfurlsMock).toHaveBeenCalledWith(MESSAGE_ID);
      expect(enqueueChatMessageSignalMock).toHaveBeenCalledWith(MESSAGE_ID);
      // The unfurl, the room message the subscribed members asked for, and
      // Jev's read of it, none of them in front of the answer.
      expect(waitUntilMock).toHaveBeenCalledTimes(4);
    });
  });

  describe("room message notifications", () => {
    /**
     * The human path hands the emitter what it read inside the write
     * transaction: the roster the message was posted against, and the members
     * it named. Without the names, a mentioned reader is notified twice.
     */
    it("tells the emitter who was posted to and who was named", async () => {
      roomFindFirstMock.mockResolvedValue(
        roomWithMembers({
          userMembers: [
            { userId: USER_ID, user: { name: "Patrick" } },
            { userId: ALICE_ID, user: { name: "Alice" } },
            { userId: BOB_ID, user: { name: "Bob" } },
          ],
          coworkerMembers: [],
        }),
      );
      messageCreateMock.mockResolvedValue(
        createdMessage({ senderUserId: USER_ID, content: "hello @alice" }),
      );

      const app = createApp(userAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: "hello @alice" }),
      });

      expect(response.status).toBe(201);
      expect(emitChatRoomMessageCreatedEffectsMock).toHaveBeenCalledWith(
        expect.objectContaining({
          roomId: ROOM_ID,
          roomKind: "channel",
          authorUserId: USER_ID,
          // The body itself, because the preview is built from it downstream.
          content: "hello @alice",
          memberUserIds: [USER_ID, ALICE_ID, BOB_ID],
          mentionedUserIds: [ALICE_ID],
        }),
      );
    });
  });

  describe("soko bot mentions", () => {
    it("creates a soko bot mention and dispatches a Soko Bot turn", async () => {
      roomFindFirstMock.mockResolvedValue(
        roomWithMembers({
          userMembers: [
            {
              userId: USER_ID,
              user: { name: "Patrick" },
            },
          ],
          coworkerMembers: [],
          sokoBotMembers: [
            {
              sokoBot: {
                id: SOKO_BOT_ID,
                name: "Soko Bot",
                avatarImageUrl: null,
                avatarSeed: "orb:user_123",
                sharedRoomId: null,
                userId: USER_ID,
                user: { name: "Patrick" },
              },
            },
          ],
        }),
      );
      messageCreateMock.mockResolvedValue(
        createdMessage({
          senderUserId: USER_ID,
          mentionsAsSource: [
            {
              id: MENTION_ID,
              coworkerId: null,
              sokoBotId: SOKO_BOT_ID,
              status: "pending",
              responseMessageId: null,
            },
          ],
        }),
      );

      const app = createApp(userAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          content: `@sokoBot:${SOKO_BOT_ID} check the board`,
          mentionedSokoBotIds: [SOKO_BOT_ID],
        }),
      });

      expect(response.status).toBe(201);
      const body = await response.json();
      expect(body.data.mentions).toEqual([
        {
          id: MENTION_ID,
          coworkerId: null,
          sokoBotId: SOKO_BOT_ID,
          status: "pending",
          responseMessageId: null,
        },
      ]);
      expect(messageCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            mentionsAsSource: {
              create: [
                {
                  network: "mainnet",
                  coworkerId: null,
                  sokoBotId: SOKO_BOT_ID,
                },
              ],
            },
          }),
        }),
      );
      expect(dispatchMock).toHaveBeenCalledWith(MENTION_ID);
    });
  });

  describe("thread replies", () => {
    it("does not wake coworkers already in the thread without a mention", async () => {
      roomFindFirstMock.mockResolvedValue(
        roomWithMembers({
          userMembers: [
            { userId: USER_ID, user: { name: "Author" } },
            { userId: ALICE_ID, user: { name: "Alice" } },
          ],
        }),
      );
      messageFindFirstMock.mockResolvedValue({
        id: PARENT_MESSAGE_ID,
        parentMessageId: null,
      });
      messageCreateMock.mockResolvedValue(
        createdMessage({
          senderUserId: USER_ID,
          parentMessageId: PARENT_MESSAGE_ID,
        }),
      );

      const app = createApp(userAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          content: "no mention here",
          parentMessageId: PARENT_MESSAGE_ID,
        }),
      });

      expect(response.status).toBe(201);
      expect(threadReadUpsertMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            userId_parentMessageId: {
              userId: USER_ID,
              parentMessageId: PARENT_MESSAGE_ID,
            },
          },
          update: { lastReadAt: new Date("2025-01-02T00:00:00.000Z") },
          create: {
            userId: USER_ID,
            parentMessageId: PARENT_MESSAGE_ID,
            lastReadAt: new Date("2025-01-02T00:00:00.000Z"),
          },
        }),
      );

      // A coworker that wrote in the thread is not a mention target: it
      // answers only a reply that names it.
      expect(messageFindManyMock).not.toHaveBeenCalled();
      expect(messageCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            mentionsAsSource: { create: [] },
          }),
        }),
      );
      expect(dispatchMock).not.toHaveBeenCalled();
      await Promise.all(waitUntilMock.mock.calls.map(([promise]) => promise));
      expect(publishChatRoomsChangedMock).toHaveBeenCalledExactlyOnceWith({
        userIds: [USER_ID, ALICE_ID],
        roomId: ROOM_ID,
        collections: ["active"],
      });
    });

    it("does not add coworkers for a top-level message without mentions", async () => {
      roomFindFirstMock.mockResolvedValue(roomWithMembers());
      messageCreateMock.mockResolvedValue(
        createdMessage({ senderUserId: USER_ID }),
      );

      const app = createApp(userAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: "no mention here" }),
      });

      expect(response.status).toBe(201);
      expect(messageFindManyMock).not.toHaveBeenCalled();
      expect(messageCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            mentionsAsSource: { create: [] },
          }),
        }),
      );
      expect(dispatchMock).not.toHaveBeenCalled();
    });

    it("accepts mentionedUserIds without creating ChatRoomMention rows", async () => {
      roomFindFirstMock.mockResolvedValue(
        roomWithMembers({
          userMembers: [
            {
              userId: USER_ID,
              user: { name: "Patrick" },
            },
            {
              userId: ALICE_ID,
              user: { name: "Alice" },
            },
          ],
        }),
      );
      messageCreateMock.mockResolvedValue(
        createdMessage({
          content: `@${COWORKER_ID}:hannah hey @user_alice:alice`,
          senderUserId: USER_ID,
          mentionsAsSource: [
            {
              id: MENTION_ID,
              coworkerId: COWORKER_ID,
              sokoBotId: null,
              status: "pending",
              responseMessageId: null,
            },
          ],
        }),
      );

      const app = createApp(userAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          content: `@${COWORKER_ID}:hannah hey @user_alice:alice`,
          mentionedCoworkerIds: [COWORKER_ID],
          mentionedUserIds: [ALICE_ID, "user_outside"],
        }),
      });

      expect(response.status).toBe(201);
      expect(messageCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            mentionsAsSource: {
              create: [
                {
                  network: "mainnet",
                  coworkerId: COWORKER_ID,
                  sokoBotId: null,
                },
              ],
            },
            userMentionsAsSource: {
              create: [{ userId: ALICE_ID }],
            },
          }),
        }),
      );
      expect(dispatchMock).toHaveBeenCalledWith(MENTION_ID);
      expect(emitChatMentionNotificationsMock).toHaveBeenCalledWith({
        roomId: ROOM_ID,
        roomName: "general",
        roomShape: "channel",
        organizationId: "org_1",
        messageId: MESSAGE_ID,
        content: `@${COWORKER_ID}:hannah hey @user_alice:alice`,
        authorUserId: USER_ID,
        authorName: "Patrick",
        mentionedUserIds: [ALICE_ID],
      });
      expect(waitUntilMock).toHaveBeenCalledWith(expect.any(Promise));
      // coworker dispatch + human mention emit + unfurl scrape
      expect(waitUntilMock.mock.calls.length).toBeGreaterThanOrEqual(3);
      expect(scheduleUnfurlsMock).toHaveBeenCalledWith(MESSAGE_ID);
    });

    /**
     * A direct room of three or more is named after who is in it, and that
     * list differs by reader, so the emitter is told to build it per reader.
     */
    it("calls a bigger direct room a group when it emits a mention", async () => {
      roomFindFirstMock.mockResolvedValue(
        roomWithMembers({
          kind: "direct",
          name: "Alice, Bob",
          userMembers: [
            { userId: USER_ID, user: { name: "Patrick" } },
            { userId: ALICE_ID, user: { name: "Alice" } },
            { userId: BOB_ID, user: { name: "Bob" } },
          ],
        }),
      );
      messageCreateMock.mockResolvedValue(
        createdMessage({
          content: "hey @user_alice:alice",
          senderUserId: USER_ID,
        }),
      );

      const app = createApp(userAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          content: "hey @user_alice:alice",
          mentionedUserIds: [ALICE_ID],
        }),
      });

      expect(response.status).toBe(201);
      expect(emitChatMentionNotificationsMock).toHaveBeenCalledWith(
        expect.objectContaining({ roomShape: "group" }),
      );
    });

    /**
     * Two humans and a bot. The direct-message row counts humans and gives up
     * on neither, but the reader's screen names the room after the bot too, so
     * it has a name worth saying and is a group here.
     */
    it("calls a direct room of two plus a bot a group", async () => {
      roomFindFirstMock.mockResolvedValue(
        roomWithMembers({
          kind: "direct",
          name: "Alice",
          userMembers: [
            { userId: USER_ID, user: { name: "Patrick" } },
            { userId: ALICE_ID, user: { name: "Alice" } },
          ],
          coworkerMembers: [],
          sokoBotMembers: [
            {
              sokoBot: {
                id: "bot_1",
                name: "Scout",
                avatarImageUrl: null,
                avatarSeed: null,
                sharedRoomId: null,
                userId: USER_ID,
                user: { name: "Patrick" },
              },
            },
          ],
        }),
      );
      messageCreateMock.mockResolvedValue(
        createdMessage({
          content: "hey @user_alice:alice",
          senderUserId: USER_ID,
        }),
      );

      const app = createApp(userAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          content: "hey @user_alice:alice",
          mentionedUserIds: [ALICE_ID],
        }),
      });

      expect(response.status).toBe(201);
      expect(emitChatMentionNotificationsMock).toHaveBeenCalledWith(
        expect.objectContaining({ roomShape: "group" }),
      );
    });

    /**
     * A direct room of two is named after the other person, who in a mention
     * is whoever wrote it. The emitter is told so, and the reader reads that
     * they were named in a direct message instead of in a name.
     */
    it("calls a direct room of two a pair when it emits a mention", async () => {
      roomFindFirstMock.mockResolvedValue(
        roomWithMembers({
          kind: "direct",
          name: "Alice",
          userMembers: [
            { userId: USER_ID, user: { name: "Patrick" } },
            { userId: ALICE_ID, user: { name: "Alice" } },
          ],
          coworkerMembers: [],
          sokoBotMembers: [],
        }),
      );
      messageCreateMock.mockResolvedValue(
        createdMessage({
          content: "hey @user_alice:alice",
          senderUserId: USER_ID,
        }),
      );

      const app = createApp(userAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          content: "hey @user_alice:alice",
          mentionedUserIds: [ALICE_ID],
        }),
      });

      expect(response.status).toBe(201);
      expect(emitChatMentionNotificationsMock).toHaveBeenCalledWith(
        expect.objectContaining({ roomShape: "pair" }),
      );
    });

    it("does not emit human mention notifications when nobody is mentioned", async () => {
      roomFindFirstMock.mockResolvedValue(roomWithMembers());
      messageCreateMock.mockResolvedValue(
        createdMessage({ senderUserId: USER_ID }),
      );

      const app = createApp(userAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: "no mention here" }),
      });

      expect(response.status).toBe(201);
      expect(emitChatMentionNotificationsMock).not.toHaveBeenCalled();
      expect(emitChatDirectMessageNotificationsMock).not.toHaveBeenCalled();
      expect(scheduleUnfurlsMock).toHaveBeenCalledWith(MESSAGE_ID);
    });

    it("emits direct-message notifications to other humans in a direct room", async () => {
      roomFindFirstMock.mockResolvedValue(
        roomWithMembers({
          kind: "direct",
          name: "Alice",
          userMembers: [
            {
              userId: USER_ID,
              user: { name: "Patrick" },
            },
            {
              userId: ALICE_ID,
              user: { name: "Alice" },
            },
          ],
          coworkerMembers: [],
          sokoBotMembers: [],
        }),
      );
      messageCreateMock.mockResolvedValue(
        createdMessage({
          content: "hey, are you free?",
          senderUserId: USER_ID,
        }),
      );

      const app = createApp(userAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: "hey, are you free?" }),
      });

      expect(response.status).toBe(201);
      expect(emitChatMentionNotificationsMock).not.toHaveBeenCalled();
      expect(emitChatDirectMessageNotificationsMock).toHaveBeenCalledWith({
        roomId: ROOM_ID,
        roomName: "Alice",
        organizationId: "org_1",
        messageId: MESSAGE_ID,
        content: "hey, are you free?",
        authorUserId: USER_ID,
        authorName: "Patrick",
        parentMessageId: null,
        recipientUserIds: [ALICE_ID],
        mentionedUserIds: [],
      });
    });

    it("passes mentioned humans to Direct delivery so their enabled channels survive", async () => {
      roomFindFirstMock.mockResolvedValue(
        roomWithMembers({
          kind: "direct",
          name: "Alice",
          userMembers: [
            {
              userId: USER_ID,
              user: { name: "Patrick" },
            },
            {
              userId: ALICE_ID,
              user: { name: "Alice" },
            },
          ],
          coworkerMembers: [],
          sokoBotMembers: [],
        }),
      );
      messageCreateMock.mockResolvedValue(
        createdMessage({ senderUserId: USER_ID }),
      );

      const app = createApp(userAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          content: "ping",
          mentionedUserIds: [ALICE_ID],
        }),
      });

      expect(response.status).toBe(201);
      expect(emitChatMentionNotificationsMock).toHaveBeenCalledWith(
        expect.objectContaining({
          mentionedUserIds: [ALICE_ID],
        }),
      );
      expect(emitChatDirectMessageNotificationsMock).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientUserIds: [ALICE_ID],
          mentionedUserIds: [ALICE_ID],
        }),
      );
      await Promise.all(waitUntilMock.mock.calls.map(([promise]) => promise));
      expect(publishChatRoomsChangedMock).toHaveBeenCalledExactlyOnceWith({
        userIds: [USER_ID, ALICE_ID],
        roomId: ROOM_ID,
        collections: ["active"],
      });
    });

    it("does not emit direct-message notifications for group directs", async () => {
      roomFindFirstMock.mockResolvedValue(
        roomWithMembers({
          kind: "direct",
          name: "Group",
          userMembers: [
            {
              userId: USER_ID,
              user: { name: "Patrick" },
            },
            {
              userId: ALICE_ID,
              user: { name: "Alice" },
            },
            {
              userId: BOB_ID,
              user: { name: "Bob" },
            },
          ],
          coworkerMembers: [],
          sokoBotMembers: [],
        }),
      );
      messageCreateMock.mockResolvedValue(
        createdMessage({ senderUserId: USER_ID }),
      );

      const app = createApp(userAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: "hey everyone" }),
      });

      expect(response.status).toBe(201);
      expect(emitChatMentionNotificationsMock).not.toHaveBeenCalled();
      expect(emitChatDirectMessageNotificationsMock).not.toHaveBeenCalled();
    });

    it("emits mention notifications but not direct-message notifications in group directs", async () => {
      roomFindFirstMock.mockResolvedValue(
        roomWithMembers({
          kind: "direct",
          name: "Group",
          userMembers: [
            {
              userId: USER_ID,
              user: { name: "Patrick" },
            },
            {
              userId: ALICE_ID,
              user: { name: "Alice" },
            },
            {
              userId: BOB_ID,
              user: { name: "Bob" },
            },
          ],
          coworkerMembers: [],
          sokoBotMembers: [],
        }),
      );
      messageCreateMock.mockResolvedValue(
        createdMessage({ senderUserId: USER_ID }),
      );

      const app = createApp(userAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          content: "ping alice",
          mentionedUserIds: [ALICE_ID],
        }),
      });

      expect(response.status).toBe(201);
      expect(emitChatMentionNotificationsMock).toHaveBeenCalledWith(
        expect.objectContaining({
          mentionedUserIds: [ALICE_ID],
        }),
      );
      expect(emitChatDirectMessageNotificationsMock).not.toHaveBeenCalled();
    });

    it("expands @all:all from content to notify other humans without ChatRoomMention rows", async () => {
      roomFindFirstMock.mockResolvedValue(
        roomWithMembers({
          userMembers: [
            {
              userId: USER_ID,
              user: { name: "Patrick" },
            },
            {
              userId: ALICE_ID,
              user: { name: "Alice" },
            },
            {
              userId: BOB_ID,
              user: { name: "Bob" },
            },
          ],
        }),
      );
      messageCreateMock.mockResolvedValue(
        createdMessage({
          content: "**@all:all** please look",
          senderUserId: USER_ID,
        }),
      );

      const app = createApp(userAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          content: "**@all:all** please look",
        }),
      });

      expect(response.status).toBe(201);
      expect(messageCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            mentionsAsSource: { create: [] },
          }),
        }),
      );
      expect(dispatchMock).not.toHaveBeenCalled();
      expect(emitChatMentionNotificationsMock).toHaveBeenCalledWith({
        roomId: ROOM_ID,
        roomName: "general",
        roomShape: "channel",
        organizationId: "org_1",
        messageId: MESSAGE_ID,
        content: "**@all:all** please look",
        authorUserId: USER_ID,
        authorName: "Patrick",
        mentionedUserIds: expect.arrayContaining([ALICE_ID, BOB_ID]),
      });
      const emitArgs = emitChatMentionNotificationsMock.mock.calls[0]?.[0] as {
        mentionedUserIds: string[];
      };
      expect(emitArgs.mentionedUserIds).toHaveLength(2);
      expect(emitArgs.mentionedUserIds).not.toContain(USER_ID);
      expect(emitArgs.mentionedUserIds).not.toContain(COWORKER_ID);
    });
  });

  describe("clientMessageId idempotency", () => {
    const CLIENT_MESSAGE_ID = "client-msg-dedup-1";

    it("includes clientMessageId on create when provided", async () => {
      roomFindFirstMock.mockResolvedValue(roomWithMembers());
      messageFindUniqueMock.mockResolvedValue(null);
      messageCreateMock.mockResolvedValue(
        createdMessage({
          senderUserId: USER_ID,
          metadata: { client_message_id: CLIENT_MESSAGE_ID },
        }),
      );

      const app = createApp(userAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          content: "hello once",
          clientMessageId: CLIENT_MESSAGE_ID,
        }),
      });

      expect(response.status).toBe(201);
      expect(messageCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            clientMessageId: CLIENT_MESSAGE_ID,
            metadata: expect.objectContaining({
              client_message_id: CLIENT_MESSAGE_ID,
            }),
          }),
        }),
      );
      expect(publishChatRoomMessageRealtime).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({
            client_message_id: CLIENT_MESSAGE_ID,
          }),
        }),
        "create",
      );
    });

    it("returns the existing message for the same clientMessageId without recreating or re-dispatching", async () => {
      const existing = createdMessage({
        senderUserId: USER_ID,
        mentionsAsSource: [
          {
            id: MENTION_ID,
            coworkerId: COWORKER_ID,
            sokoBotId: null,
            status: "pending",
            responseMessageId: null,
          },
        ],
      });

      roomFindFirstMock.mockResolvedValue(
        roomWithMembers({
          userMembers: [{ userId: ALICE_ID, user: { name: "Alice" } }],
        }),
      );
      messageFindUniqueMock
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(existing);
      messageCreateMock.mockResolvedValue(existing);

      const app = createApp(userAuthContext);
      const first = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          content: `@${COWORKER_ID}:hannah hello`,
          mentionedCoworkerIds: [COWORKER_ID],
          clientMessageId: CLIENT_MESSAGE_ID,
        }),
      });
      expect(first.status).toBe(201);
      expect(messageCreateMock).toHaveBeenCalledTimes(1);
      expect(dispatchMock).toHaveBeenCalledTimes(1);

      const second = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          content: `@${COWORKER_ID}:hannah hello`,
          mentionedCoworkerIds: [COWORKER_ID],
          clientMessageId: CLIENT_MESSAGE_ID,
        }),
      });
      expect(second.status).toBe(201);
      const secondBody = await second.json();
      expect(secondBody.data.id).toBe(MESSAGE_ID);
      expect(messageCreateMock).toHaveBeenCalledTimes(1);
      expect(dispatchMock).toHaveBeenCalledTimes(1);
      await Promise.all(waitUntilMock.mock.calls.map(([promise]) => promise));
      expect(publishChatRoomsChangedMock).toHaveBeenCalledTimes(1);
      // Idempotent hit must not re-schedule unfurls
      expect(scheduleUnfurlsMock).toHaveBeenCalledTimes(1);
    });

    it("returns the raced message when create hits clientMessageId unique (P2002)", async () => {
      const existing = createdMessage({ senderUserId: USER_ID });

      roomFindFirstMock.mockResolvedValue(roomWithMembers());
      // Soft-find miss in the aborted tx, then root re-read after P2002.
      messageFindUniqueMock
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(existing);
      messageCreateMock.mockRejectedValue({
        code: "P2002",
        meta: { target: ["roomId", "clientMessageId"] },
      });

      const app = createApp(userAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          content: "hello once",
          clientMessageId: CLIENT_MESSAGE_ID,
        }),
      });

      expect(response.status).toBe(201);
      const body = await response.json();
      expect(body.data.id).toBe(MESSAGE_ID);
      expect(messageCreateMock).toHaveBeenCalledTimes(1);
      expect(dispatchMock).not.toHaveBeenCalled();
      expect(publishChatRoomsChangedMock).not.toHaveBeenCalled();
      expect(messageFindUniqueMock).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: {
            roomId_clientMessageId: {
              roomId: ROOM_ID,
              clientMessageId: CLIENT_MESSAGE_ID,
            },
          },
        }),
      );
    });
  });

  describe("skills", () => {
    const skill = {
      id: "mattpocock/skills/grill-me",
      name: "grill-me",
      description: "Interview",
      url: "https://skills.sh/mattpocock/skills/grill-me",
      content: "Ask.",
    };
    const chip = {
      id: skill.id,
      name: skill.name,
      description: skill.description,
      url: skill.url,
    };

    it("snapshots attached skills and shows readers only the chip", async () => {
      roomFindFirstMock.mockResolvedValue(roomWithMembers());
      resolveMessageSkillsMock.mockResolvedValue([skill]);
      messageCreateMock.mockResolvedValue(
        createdMessage({
          senderUserId: USER_ID,
          metadata: { skills: [chip] },
        }),
      );

      const app = createApp(userAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          content: "sharpen this plan",
          skillIds: [skill.id],
        }),
      });

      expect(response.status).toBe(201);
      const body = await response.json();
      expect(body.data.skills).toEqual([chip]);
      expect(JSON.stringify(body.data)).not.toContain("Ask.");
      expect(resolveMessageSkillsMock).toHaveBeenCalledWith([skill.id]);
      expect(messageCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            metadata: { skills: [chip] },
            attachedSkills: {
              create: [
                {
                  position: 0,
                  skillId: skill.id,
                  name: skill.name,
                  content: "Ask.",
                },
              ],
            },
          }),
        }),
      );
    });

    it("refuses a skill that cannot be resolved before writing anything", async () => {
      const { SokoBotSkillError } = await import(
        "@/services/soko-bot-skills.service"
      );
      resolveMessageSkillsMock.mockRejectedValue(
        new SokoBotSkillError('Skill "nope" not found'),
      );

      const app = createApp(userAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          content: "use this",
          skillIds: ["a/b/nope"],
        }),
      });

      expect(response.status).toBe(400);
      expect(prismaTransactionMock).not.toHaveBeenCalled();
    });

    it("keeps the sender's page for AI readers and out of the reply", async () => {
      const page = {
        title: "Calendar",
        path: "/calendar",
        summary: "The month's posts by day.",
      };
      roomFindFirstMock.mockResolvedValue(roomWithMembers());
      messageCreateMock.mockResolvedValue(
        createdMessage({
          senderUserId: USER_ID,
          metadata: { page_context: page },
        }),
      );

      const app = createApp(userAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          content: "move the second post",
          pageContext: page,
        }),
      });

      expect(response.status).toBe(201);
      const body = await response.json();
      expect(body.data.metadata).toBeNull();
      expect(messageCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            metadata: { page_context: page },
          }),
        }),
      );
    });

    it("refuses more than three skills", async () => {
      const app = createApp(userAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          content: "use these",
          skillIds: ["a/b/1", "a/b/2", "a/b/3", "a/b/4"],
        }),
      });

      expect(response.status).toBe(422);
      expect(resolveMessageSkillsMock).not.toHaveBeenCalled();
    });
  });

  describe("quote", () => {
    it("persists quote snapshot in metadata and returns typed quote", async () => {
      roomFindFirstMock.mockResolvedValue(roomWithMembers());
      messageFindFirstMock.mockResolvedValue(quotedSourceMessage());
      messageCreateMock.mockResolvedValue(
        createdMessage({
          senderUserId: USER_ID,
          metadata: { quote: quoteSnapshot },
        }),
      );

      const app = createApp(userAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          content: "agreeing with that",
          quote: { messageId: QUOTE_MESSAGE_ID },
        }),
      });

      expect(response.status).toBe(201);
      const body = await response.json();
      expect(body.data.quote).toEqual(quoteSnapshot);
      expect(body.data.parentMessageId).toBeNull();
      expect(body.data.metadata).toEqual({ quote: quoteSnapshot });

      expect(messageFindFirstMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: QUOTE_MESSAGE_ID, roomId: ROOM_ID, deletedAt: null },
        }),
      );
      expect(messageCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            parentMessageId: null,
            metadata: { quote: quoteSnapshot },
          }),
        }),
      );
    });

    it("accepts an empty body when the message is a quote", async () => {
      roomFindFirstMock.mockResolvedValue(roomWithMembers());
      messageFindFirstMock.mockResolvedValue(quotedSourceMessage());
      messageCreateMock.mockResolvedValue(
        createdMessage({
          senderUserId: USER_ID,
          content: "",
          metadata: { quote: quoteSnapshot },
        }),
      );

      const response = await createApp(userAuthContext).request(
        `/${ROOM_ID}/messages`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            content: "  ",
            quote: { messageId: QUOTE_MESSAGE_ID },
          }),
        },
      );

      expect(response.status).toBe(201);
      expect(messageCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            content: "",
            metadata: { quote: quoteSnapshot },
          }),
        }),
      );
    });

    it("still refuses an empty body without a quote", async () => {
      roomFindFirstMock.mockResolvedValue(roomWithMembers());

      const response = await createApp(userAuthContext).request(
        `/${ROOM_ID}/messages`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ content: "  " }),
        },
      );

      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
      expect(messageCreateMock).not.toHaveBeenCalled();
    });

    it("returns 400 when quoted message is missing or in another room", async () => {
      roomFindFirstMock.mockResolvedValue(roomWithMembers());
      messageFindFirstMock.mockResolvedValue(null);

      const app = createApp(userAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          content: "quoting ghost",
          quote: { messageId: QUOTE_MESSAGE_ID },
        }),
      });

      expect(response.status).toBe(400);
      expect(messageCreateMock).not.toHaveBeenCalled();
      expect(publishChatRoomsChangedMock).not.toHaveBeenCalled();
    });

    describe("from another room", () => {
      const crossRoomSnapshot = { ...quoteSnapshot, roomId: SOURCE_ROOM_ID };

      function roomMembers(userIds: string[]) {
        return userIds.map((userId) => ({ userId, user: { name: userId } }));
      }

      /** The sender reads the source room; `userIds` is its roster. */
      function sourceRoom(
        userIds: string[],
        discoverability: string | null = "private",
      ) {
        membershipFindManyMock.mockResolvedValue(
          userIds.map((userId) => ({ userId })),
        );
        return {
          id: SOURCE_ROOM_ID,
          organizationId: "org_1",
          kind: "channel",
          discoverability,
          userMembers: [{ access: "member" }],
        };
      }

      async function postCrossRoomQuote(
        authContext: AuthVariables["authContext"] = userAuthContext,
      ) {
        return await createApp(authContext).request(`/${ROOM_ID}/messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            content: "see this",
            quote: { messageId: QUOTE_MESSAGE_ID, roomId: SOURCE_ROOM_ID },
          }),
        });
      }

      it("stores the quote with its source room when every reader can follow", async () => {
        roomFindFirstMock
          .mockResolvedValueOnce(
            roomWithMembers({ userMembers: roomMembers([USER_ID, ALICE_ID]) }),
          )
          .mockResolvedValueOnce(sourceRoom([USER_ID, ALICE_ID, BOB_ID]));
        messageFindFirstMock.mockResolvedValue(quotedSourceMessage());
        messageCreateMock.mockResolvedValue(
          createdMessage({
            senderUserId: USER_ID,
            metadata: { quote: crossRoomSnapshot },
          }),
        );

        const response = await postCrossRoomQuote();

        expect(response.status).toBe(201);
        const body = await response.json();
        expect(body.data.quote).toEqual(crossRoomSnapshot);
        expect(messageFindFirstMock).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              id: QUOTE_MESSAGE_ID,
              roomId: SOURCE_ROOM_ID,
              deletedAt: null,
            },
          }),
        );
        expect(messageCreateMock).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              roomId: ROOM_ID,
              metadata: { quote: crossRoomSnapshot },
            }),
          }),
        );
      });

      it("returns 400 when a target reader cannot read the source room", async () => {
        roomFindFirstMock
          .mockResolvedValueOnce(
            roomWithMembers({ userMembers: roomMembers([USER_ID, ALICE_ID]) }),
          )
          .mockResolvedValueOnce(sourceRoom([USER_ID, BOB_ID]));
        messageFindFirstMock.mockResolvedValue(quotedSourceMessage());

        const response = await postCrossRoomQuote();

        expect(response.status).toBe(400);
        expect(messageCreateMock).not.toHaveBeenCalled();
      });

      it.each(["public", "external"])(
        "accepts a %s source channel when every other reader is in its organization",
        async (discoverability) => {
          roomFindFirstMock
            .mockResolvedValueOnce(
              roomWithMembers({
                userMembers: roomMembers([USER_ID, ALICE_ID, BOB_ID]),
              }),
            )
            .mockResolvedValueOnce(sourceRoom([USER_ID], discoverability));
          memberFindManyMock.mockResolvedValue([
            { userId: ALICE_ID },
            { userId: BOB_ID },
          ]);
          messageFindFirstMock.mockResolvedValue(quotedSourceMessage());
          messageCreateMock.mockResolvedValue(
            createdMessage({
              senderUserId: USER_ID,
              metadata: { quote: crossRoomSnapshot },
            }),
          );

          const response = await postCrossRoomQuote();

          expect(response.status).toBe(201);
          expect(memberFindManyMock).toHaveBeenCalledWith({
            where: {
              organizationId: "org_1",
              userId: { in: [ALICE_ID, BOB_ID] },
            },
            select: { userId: true },
          });
        },
      );

      it("returns 400 when a reader outside the public source channel's organization cannot join it", async () => {
        roomFindFirstMock
          .mockResolvedValueOnce(
            roomWithMembers({
              userMembers: roomMembers([USER_ID, ALICE_ID, BOB_ID]),
            }),
          )
          .mockResolvedValueOnce(sourceRoom([USER_ID], "public"));
        memberFindManyMock.mockResolvedValue([{ userId: ALICE_ID }]);
        messageFindFirstMock.mockResolvedValue(quotedSourceMessage());

        const response = await postCrossRoomQuote();

        expect(response.status).toBe(400);
        expect(messageCreateMock).not.toHaveBeenCalled();
      });

      it("does not open a private source channel to its organization", async () => {
        roomFindFirstMock
          .mockResolvedValueOnce(
            roomWithMembers({ userMembers: roomMembers([USER_ID, ALICE_ID]) }),
          )
          .mockResolvedValueOnce(sourceRoom([USER_ID], "private"));
        memberFindManyMock.mockResolvedValue([{ userId: ALICE_ID }]);
        messageFindFirstMock.mockResolvedValue(quotedSourceMessage());

        const response = await postCrossRoomQuote();

        expect(response.status).toBe(400);
        expect(messageCreateMock).not.toHaveBeenCalled();
      });

      it("returns 400 when the sender cannot read the source room", async () => {
        roomFindFirstMock
          .mockResolvedValueOnce(
            roomWithMembers({ userMembers: roomMembers([USER_ID]) }),
          )
          .mockResolvedValueOnce(null);
        messageFindFirstMock.mockResolvedValue(quotedSourceMessage());

        const response = await postCrossRoomQuote();

        expect(response.status).toBe(400);
        expect(messageCreateMock).not.toHaveBeenCalled();
      });

      it("returns 400 when the sender left the source room's organization", async () => {
        roomFindFirstMock
          .mockResolvedValueOnce(
            roomWithMembers({ userMembers: roomMembers([USER_ID]) }),
          )
          .mockResolvedValueOnce({
            ...sourceRoom([USER_ID]),
            organizationId: "org_2",
          });
        memberFindUniqueMock
          .mockResolvedValueOnce({ role: "member" })
          .mockResolvedValueOnce(null);
        messageFindFirstMock.mockResolvedValue(quotedSourceMessage());

        const response = await postCrossRoomQuote();

        expect(response.status).toBe(400);
        expect(messageCreateMock).not.toHaveBeenCalled();
      });

      it("returns 400 when the quoted message is deleted or missing", async () => {
        roomFindFirstMock
          .mockResolvedValueOnce(
            roomWithMembers({ userMembers: roomMembers([USER_ID]) }),
          )
          .mockResolvedValueOnce(sourceRoom([USER_ID]));
        messageFindFirstMock.mockResolvedValue(null);

        const response = await postCrossRoomQuote();

        expect(response.status).toBe(400);
        expect(messageCreateMock).not.toHaveBeenCalled();
      });

      it("returns 400 when the quoted message is a membership status message", async () => {
        roomFindFirstMock
          .mockResolvedValueOnce(
            roomWithMembers({ userMembers: roomMembers([USER_ID]) }),
          )
          .mockResolvedValueOnce(sourceRoom([USER_ID]));
        messageFindFirstMock.mockResolvedValue({
          ...quotedSourceMessage(),
          metadata: {
            membership: {
              action: "joined",
              subject: { type: "user", id: ALICE_ID, name: "Alice" },
            },
          },
        });

        const response = await postCrossRoomQuote();

        expect(response.status).toBe(400);
        expect(await response.text()).toContain("Quoted message not found");
        expect(messageCreateMock).not.toHaveBeenCalled();
      });

      it("accepts a quote into the sender's Self Direct", async () => {
        roomFindFirstMock
          .mockResolvedValueOnce({
            ...roomWithMembers({
              kind: "direct",
              userMembers: roomMembers([USER_ID]),
              coworkerMembers: [],
            }),
            organizationId: null,
            directKey: `direct:self:${USER_ID}`,
          })
          .mockResolvedValueOnce(sourceRoom([USER_ID, ALICE_ID, BOB_ID]));
        messageFindFirstMock.mockResolvedValue(quotedSourceMessage());
        messageCreateMock.mockResolvedValue(
          createdMessage({
            senderUserId: USER_ID,
            metadata: { quote: crossRoomSnapshot },
          }),
        );

        const response = await postCrossRoomQuote();

        expect(response.status).toBe(201);
        expect((await response.json()).data.quote).toEqual(crossRoomSnapshot);
      });

      it("treats a source room equal to the target as a same-room quote", async () => {
        roomFindFirstMock.mockResolvedValue(roomWithMembers());
        messageFindFirstMock.mockResolvedValue(quotedSourceMessage());
        messageCreateMock.mockResolvedValue(
          createdMessage({
            senderUserId: USER_ID,
            metadata: { quote: quoteSnapshot },
          }),
        );

        const response = await createApp(userAuthContext).request(
          `/${ROOM_ID}/messages`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              content: "same room",
              quote: { messageId: QUOTE_MESSAGE_ID, roomId: ROOM_ID },
            }),
          },
        );

        expect(response.status).toBe(201);
        expect(roomFindFirstMock).toHaveBeenCalledTimes(1);
        expect(messageCreateMock).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              metadata: { quote: quoteSnapshot },
            }),
          }),
        );
      });

      it("refuses a cross-room quote from a Soko Bot", async () => {
        roomFindFirstMock.mockResolvedValue({
          id: ROOM_ID,
          name: "general",
          kind: "channel",
          organizationId: "org_1",
          userMembers: [],
        });
        messageFindFirstMock.mockResolvedValue(quotedSourceMessage());

        const response = await postCrossRoomQuote(sokoBotAuthContext);

        expect(response.status).toBe(400);
        expect(messageCreateMock).not.toHaveBeenCalled();
      });

      it("refuses a cross-room quote from a coworker", async () => {
        roomFindFirstMock.mockResolvedValue({
          id: ROOM_ID,
          name: "general",
          kind: "channel",
          organizationId: "org_1",
          userMembers: [],
        });
        messageFindFirstMock.mockResolvedValue(quotedSourceMessage());

        const response = await postCrossRoomQuote(coworkerAuthContext);

        expect(response.status).toBe(400);
        expect(messageCreateMock).not.toHaveBeenCalled();
      });
    });

    it("keeps quote independent of parentMessageId", async () => {
      roomFindFirstMock.mockResolvedValue(roomWithMembers());
      messageFindFirstMock
        .mockResolvedValueOnce({
          id: PARENT_MESSAGE_ID,
          parentMessageId: null,
        })
        .mockResolvedValueOnce(quotedSourceMessage())
        .mockResolvedValueOnce({
          id: PARENT_MESSAGE_ID,
          parentMessageId: null,
        });
      messageFindManyMock.mockResolvedValue([
        { senderCoworkerId: COWORKER_ID, mentionsAsSource: [] },
      ]);
      messageCreateMock.mockResolvedValue(
        createdMessage({
          senderUserId: USER_ID,
          parentMessageId: PARENT_MESSAGE_ID,
          metadata: { quote: quoteSnapshot },
          mentionsAsSource: [
            {
              id: MENTION_ID,
              coworkerId: COWORKER_ID,
              sokoBotId: null,
              status: "pending",
              responseMessageId: null,
            },
          ],
        }),
      );

      const app = createApp(userAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          content: "thread reply that also quotes",
          parentMessageId: PARENT_MESSAGE_ID,
          quote: { messageId: QUOTE_MESSAGE_ID },
        }),
      });

      expect(response.status).toBe(201);
      const body = await response.json();
      expect(body.data.parentMessageId).toBe(PARENT_MESSAGE_ID);
      expect(body.data.quote).toEqual(quoteSnapshot);

      expect(messageCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            parentMessageId: PARENT_MESSAGE_ID,
            metadata: { quote: quoteSnapshot },
          }),
        }),
      );
    });

    it("lets a coworker post with a quote snapshot", async () => {
      roomFindFirstMock.mockResolvedValue({
        id: ROOM_ID,
        name: "general",
        kind: "channel",
        organizationId: "org_1",
        userMembers: [],
      });
      messageFindFirstMock.mockResolvedValue(quotedSourceMessage());
      messageCreateMock.mockResolvedValue(
        createdMessage({
          senderCoworkerId: COWORKER_ID,
          metadata: { quote: quoteSnapshot },
        }),
      );

      const app = createApp(coworkerAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          content: "coworker quoting",
          quote: { messageId: QUOTE_MESSAGE_ID },
        }),
      });

      expect(response.status).toBe(201);
      const body = await response.json();
      expect(body.data.quote).toEqual(quoteSnapshot);
      expect(messageCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            parentMessageId: null,
            metadata: { quote: quoteSnapshot },
          }),
        }),
      );
    });

    it("persists every attachment when quoting a message with image links", async () => {
      roomFindFirstMock.mockResolvedValue(roomWithMembers());
      messageFindFirstMock.mockResolvedValue(
        quotedSourceMessage({ content: imageQuoteContent }),
      );
      messageCreateMock.mockResolvedValue(
        createdMessage({
          senderUserId: USER_ID,
          metadata: { quote: imageQuoteSnapshot },
        }),
      );

      const app = createApp(userAuthContext);
      const response = await app.request(`/${ROOM_ID}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          content: "nice shot",
          quote: { messageId: QUOTE_MESSAGE_ID },
        }),
      });

      expect(response.status).toBe(201);
      const body = await response.json();
      expect(body.data.quote).toEqual(imageQuoteSnapshot);
      expect(messageCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            metadata: { quote: imageQuoteSnapshot },
          }),
        }),
      );
    });
  });

  describe("background work", () => {
    // Each start below reaches shared code whose `recordCoreError` would
    // otherwise find this request still live and write on its event.
    it.each([
      {
        target: "emitChatHumanMentionNotifications",
        mock: emitChatHumanMentionNotificationsMock,
      },
      { target: "scheduleChatRoomMessageUnfurls", mock: scheduleUnfurlsMock },
      {
        target: "emitChatDirectMessageNotifications",
        mock: emitChatDirectMessageNotificationsMock,
      },
      {
        target: "emitChatRoomMessageCreatedEffects",
        mock: emitChatRoomMessageCreatedEffectsMock,
      },
    ])(
      "runs a coworker post's $target as background work, off the request's event",
      async ({ target, mock }) => {
        expectBackgroundProbe(target);
        mock.mockImplementationOnce(async () => probeBackgroundFailure(target));
        roomFindFirstMock.mockResolvedValue({
          id: ROOM_ID,
          name: "Hannah",
          kind: "direct",
          organizationId: "org_1",
        });
        membershipFindManyMock.mockResolvedValue([
          { userId: ALICE_ID },
          { userId: BOB_ID },
        ]);
        persistChatHumanMentionsMock.mockResolvedValueOnce([ALICE_ID]);
        messageCreateMock.mockResolvedValue(
          createdMessage({
            content: `@${ALICE_ID} please check`,
            senderCoworkerId: COWORKER_ID,
          }),
        );

        const response = await createApp(coworkerAuthContext, {
          evlog: true,
        }).request(`/${ROOM_ID}/messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ content: `@${ALICE_ID} please check` }),
        });

        expect(response.status).toBe(201);
      },
    );

    it.each([
      {
        target: "emitChatMentionNotifications",
        mock: emitChatMentionNotificationsMock,
      },
      {
        target: "emitChatDirectMessageNotifications",
        mock: emitChatDirectMessageNotificationsMock,
      },
      {
        target: "emitChatRoomMessageCreatedEffects",
        mock: emitChatRoomMessageCreatedEffectsMock,
      },
      { target: "scheduleChatRoomMessageUnfurls", mock: scheduleUnfurlsMock },
      {
        target: "enqueueChatMessageSignal",
        mock: enqueueChatMessageSignalMock,
      },
    ])(
      "runs a person's post's $target as background work, off the request's event",
      async ({ target, mock }) => {
        expectBackgroundProbe(target);
        mock.mockImplementationOnce(async () => probeBackgroundFailure(target));
        roomFindFirstMock.mockResolvedValue(
          roomWithMembers({
            kind: "direct",
            name: "Alice",
            userMembers: [
              { userId: USER_ID, user: { name: "Patrick" } },
              { userId: ALICE_ID, user: { name: "Alice" } },
            ],
            coworkerMembers: [],
            sokoBotMembers: [],
          }),
        );
        messageCreateMock.mockResolvedValue(
          createdMessage({ senderUserId: USER_ID }),
        );

        const response = await createApp(userAuthContext, {
          evlog: true,
        }).request(`/${ROOM_ID}/messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            content: "ping",
            mentionedUserIds: [ALICE_ID],
          }),
        });

        expect(response.status).toBe(201);
      },
    );
  });
});
