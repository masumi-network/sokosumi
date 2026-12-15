import { beforeEach, describe, expect, it, vi } from "vitest";
import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthVariables } from "@/middleware/auth";

const {
  dispatchReclaimedChatRoomMentionsMock,
  listStaleSentChatRoomMentionIdsMock,
  publishChatRoomMessageRealtimeMock,
  scheduleChatRoomMessageUnfurlsMock,
} = vi.hoisted(() => ({
  dispatchReclaimedChatRoomMentionsMock: vi.fn(),
  listStaleSentChatRoomMentionIdsMock: vi.fn(),
  publishChatRoomMessageRealtimeMock: vi.fn(),
  scheduleChatRoomMessageUnfurlsMock: vi.fn(),
}));

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const {
  prismaTransactionMock,
  prismaDefaultMock,
  roomFindFirstMock,
  organizationFindUniqueMock,
  memberFindUniqueMock,
  messageFindManyMock,
  messageCountMock,
  queryRawUnsafeMock,
} = vi.hoisted(() => {
  const prismaTransactionMock = vi.fn();
  const roomFindFirstMock = vi.fn();
  const organizationFindUniqueMock = vi.fn();
  const memberFindUniqueMock = vi.fn();
  const messageFindManyMock = vi.fn();
  const messageCountMock = vi.fn();
  const queryRawUnsafeMock = vi.fn();
  return {
    prismaTransactionMock,
    roomFindFirstMock,
    organizationFindUniqueMock,
    memberFindUniqueMock,
    messageFindManyMock,
    messageCountMock,
    queryRawUnsafeMock,
    prismaDefaultMock: {
      $transaction: prismaTransactionMock,
      $queryRawUnsafe: queryRawUnsafeMock,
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
        findMany: messageFindManyMock,
        count: messageCountMock,
      },
      chatRoomUserMember: {
        findMany: vi.fn(),
      },
      chatRoomReadState: {
        findMany: vi.fn(),
      },
      chatRoomMention: {
        findMany: vi.fn(),
      },
      notification: {
        findMany: vi.fn(),
      },
      chatRoomPinnedMessage: {
        groupBy: vi.fn(),
      },
      workspace: {
        findFirst: vi.fn().mockResolvedValue(null),
      },
      coworkerGrant: {
        findUnique: vi.fn().mockResolvedValue(null),
      },
    },
  };
});

vi.mock("@/lib/db/prisma", () => ({
  default: prismaDefaultMock,
}));

vi.mock("@vercel/functions", () => ({
  waitUntil: vi.fn(),
}));

vi.mock("@/services/chat-room-coworker-dispatch.service", () => ({
  dispatchChatRoomMention: vi.fn(),
  dispatchReclaimedChatRoomMentions: dispatchReclaimedChatRoomMentionsMock,
}));
vi.mock("@/services/chat-room-mention-state", () => ({
  listStaleSentChatRoomMentionIds: listStaleSentChatRoomMentionIdsMock,
}));
// A posted message's after-commit effects: realtime publish, link unfurls,
// and reader invalidation. Not what an auth gate test is about.
vi.mock("@/helpers/chat-room-message-realtime", () => ({
  publishChatRoomMessageRealtime: publishChatRoomMessageRealtimeMock,
}));
vi.mock("@/services/chat-room-message-unfurl.service", () => ({
  scheduleChatRoomMessageUnfurls: scheduleChatRoomMessageUnfurlsMock,
}));

// Stream routes: auth/membership only — keep heavy stream deps inert.
vi.mock("ai", () => ({
  convertToModelMessages: vi.fn(),
  generateId: vi.fn(() => "generated-id-test"),
  streamText: vi.fn(),
  validateUIMessages: vi.fn(
    async ({ messages }: { messages: unknown[] }) => messages,
  ),
  UI_MESSAGE_STREAM_HEADERS: {},
}));

vi.mock("@/helpers/access-control", () => ({
  requireCoworkerChatCapabilityInWorkspace: vi.fn(),
}));

vi.mock("@/helpers/active-ui-stream-room-metadata", () => ({
  setActiveUiStreamIdForRoom: vi.fn(),
  clearActiveUiStreamIdForRoom: vi.fn(),
  readActiveUiStreamIdForRoom: vi.fn(),
}));

vi.mock("@/helpers/coworker-stream-lock", () => ({
  acquireStreamLock: vi.fn(),
  releaseStreamLock: vi.fn(),
  startStreamLockHeartbeat: vi.fn(() => () => {}),
}));

vi.mock("@/helpers/persist-assistant-to-chat-room", () => ({
  persistAssistantToChatRoom: vi.fn(),
  persistUserMessageToChatRoom: vi.fn(),
}));

vi.mock("@/lib/resumable-ui-stream-context", () => ({
  isUiStreamResumptionConfigured: vi.fn(() => false),
  getResumableUiStreamContext: vi.fn(),
}));

const { default: mountGetChatRooms } = await import("./get");
const { default: mountPostChatRoom } = await import("./post");
const { default: mountGetChatRoom } = await import("./[id]/get");
const { default: mountPatchChatRoom } = await import("./[id]/patch");
const { default: mountPostChatRoomRead } = await import("./[id]/read/post");
const { default: mountGetChatRoomMessages } = await import(
  "./[id]/messages/get"
);
const { default: mountPostChatRoomMessage } = await import(
  "./[id]/messages/post"
);
const { default: mountGetChatRoomMessage } = await import(
  "./[id]/messages/[messageId]/get"
);
const { default: mountDeleteChatRoomMessage } = await import(
  "./[id]/messages/[messageId]/delete"
);
const { default: mountPutChatRoomMessageReaction } = await import(
  "./[id]/messages/[messageId]/reactions/[emoji]/put"
);
const { default: mountDeleteChatRoomMessageReaction } = await import(
  "./[id]/messages/[messageId]/reactions/[emoji]/delete"
);
const { default: mountRetryChatRoomMention } = await import(
  "./[id]/messages/[messageId]/mentions/[mentionId]/retry/post"
);
const { default: mountRemoveChatRoomMessageUnfurl } = await import(
  "./[id]/messages/[messageId]/unfurls/remove/post"
);
const { default: mountRoomStream } = await import("./[id]/stream/index");

const ROOM_ID = "550e8400-e29b-41d4-a716-446655440000";
const MESSAGE_ID = "550e8400-e29b-41d4-a716-446655440001";
const USER_ID = "user_123";
const ORG_ID = "org_1";
const COWORKER_ID = "cow_123";

const userAuthContext: AuthVariables["authContext"] = {
  actor: "user",
  userId: USER_ID,
  organizationId: ORG_ID,
  role: "user",
};

const coworkerAuthContext: AuthVariables["authContext"] = {
  actor: "coworker",
  coworkerId: COWORKER_ID,
  vendorId: "01960001-0001-7001-8001-000000000001",
  context: { userId: USER_ID, organizationId: ORG_ID },
};

function createApp(authContext: AuthVariables["authContext"]) {
  const app = new OpenAPIHonoWithAuth();

  app.use("*", async (c, next) => {
    c.set("requestId", "req_chat_rooms_auth");
    c.set("isAuthenticated", true);
    c.set("authContext", authContext);
    await next();
  });

  app.onError(errorHandler);
  const typed = app;
  mountGetChatRooms(typed);
  mountPostChatRoom(typed);
  mountGetChatRoom(typed);
  mountPatchChatRoom(typed);
  mountPostChatRoomRead(typed);
  mountGetChatRoomMessages(typed);
  mountGetChatRoomMessage(typed);
  mountPostChatRoomMessage(typed);
  mountDeleteChatRoomMessage(typed);
  mountPutChatRoomMessageReaction(typed);
  mountDeleteChatRoomMessageReaction(typed);
  mountRemoveChatRoomMessageUnfurl(typed);
  mountRetryChatRoomMention(typed);
  mountRoomStream(typed);
  return app;
}

beforeEach(() => {
  prismaDefaultMock.chatRoomMessage.groupBy.mockResolvedValue([]);
  prismaDefaultMock.chatRoomUserMember.findMany.mockResolvedValue([]);
  prismaDefaultMock.chatRoomReadState.findMany.mockResolvedValue([]);
  prismaDefaultMock.chatRoomMention.findMany.mockResolvedValue([]);
  prismaDefaultMock.notification.findMany.mockResolvedValue([]);
  prismaDefaultMock.chatRoomPinnedMessage.groupBy.mockResolvedValue([]);
  dispatchReclaimedChatRoomMentionsMock.mockReturnValue([]);
  listStaleSentChatRoomMentionIdsMock.mockResolvedValue([]);
  publishChatRoomMessageRealtimeMock.mockResolvedValue(undefined);
  scheduleChatRoomMessageUnfurlsMock.mockResolvedValue(undefined);
  vi.clearAllMocks();
  prismaDefaultMock.chatRoomMention.findMany.mockResolvedValue([]);
  roomFindFirstMock.mockReset();
  organizationFindUniqueMock.mockReset();
  memberFindUniqueMock.mockReset();
  messageFindManyMock.mockReset();
  messageCountMock.mockReset();
  queryRawUnsafeMock.mockReset();
});

const forbiddenActors = [["coworker", coworkerAuthContext]] as const;

interface AuthRequestCase {
  label: string;
  request: () => {
    method: string;
    path: string;
    headers?: Record<string, string>;
    body?: string;
  };
}

const userOnlyCases: AuthRequestCase[] = [
  {
    label: "GET /",
    request: () => ({ method: "GET", path: "/" }),
  },
  {
    label: "POST /",
    request: () => ({
      method: "POST",
      path: "/",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "channel",
        name: "general",
      }),
    }),
  },
  {
    label: "GET /{id}",
    request: () => ({ method: "GET", path: `/${ROOM_ID}` }),
  },
  {
    label: "PATCH /{id}",
    request: () => ({
      method: "PATCH",
      path: `/${ROOM_ID}`,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Renamed" }),
    }),
  },
  {
    label: "POST /{id}/read",
    request: () => ({ method: "POST", path: `/${ROOM_ID}/read` }),
  },
  {
    label: "GET /{id}/messages",
    request: () => ({ method: "GET", path: `/${ROOM_ID}/messages` }),
  },
  {
    label: "GET /{id}/messages/{messageId}",
    request: () => ({
      method: "GET",
      path: `/${ROOM_ID}/messages/${MESSAGE_ID}`,
    }),
  },
  {
    label: "PUT /{id}/messages/{messageId}/reactions/{emoji}",
    request: () => ({
      method: "PUT",
      path: `/${ROOM_ID}/messages/${MESSAGE_ID}/reactions/${encodeURIComponent("👍")}`,
    }),
  },
  {
    label: "DELETE /{id}/messages/{messageId}/reactions/{emoji}",
    request: () => ({
      method: "DELETE",
      path: `/${ROOM_ID}/messages/${MESSAGE_ID}/reactions/${encodeURIComponent("👍")}`,
    }),
  },
  {
    label: "POST /{id}/messages/{messageId}/unfurls/remove",
    request: () => ({
      method: "POST",
      path: `/${ROOM_ID}/messages/${MESSAGE_ID}/unfurls/remove`,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://example.com" }),
    }),
  },
  {
    label: "POST /{id}/messages/{messageId}/mentions/{mentionId}/retry",
    request: () => ({
      method: "POST",
      path: `/${ROOM_ID}/messages/${MESSAGE_ID}/mentions/${MESSAGE_ID}/retry`,
    }),
  },
  {
    label: "POST /{id}/stream",
    request: () => ({
      method: "POST",
      path: `/${ROOM_ID}/stream`,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        messages: [{ role: "user", parts: [{ type: "text", text: "Hi" }] }],
      }),
    }),
  },
  {
    label: "GET /{id}/stream/messages",
    request: () => ({ method: "GET", path: `/${ROOM_ID}/stream/messages` }),
  },
  {
    label: "GET /{id}/stream/active",
    request: () => ({ method: "GET", path: `/${ROOM_ID}/stream/active` }),
  },
];

describe("chat room user auth guards", () => {
  describe.each(userOnlyCases)("$label", ({ request }) => {
    it.each(forbiddenActors)(
      "rejects %s actor with 403",
      async (_label, auth) => {
        const { method, path, headers, body } = request();
        const response = await createApp(auth).request(path, {
          method,
          headers,
          body,
        });

        expect(response.status).toBe(403);
        expect(prismaTransactionMock).not.toHaveBeenCalled();
      },
    );
  });

  it("allows coworker past the auth gate on POST /{id}/messages", async () => {
    prismaTransactionMock.mockImplementation(
      async (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          chatRoom: {
            findFirst: vi.fn().mockResolvedValue({
              id: ROOM_ID,
              name: "general",
              kind: "channel",
              organizationId: ORG_ID,
              userMembers: [],
            }),
            update: vi.fn(),
          },
          chatRoomMessage: {
            groupBy: vi.fn().mockResolvedValue([]),
            findFirst: vi.fn(),
            create: vi.fn().mockResolvedValue({
              id: MESSAGE_ID,
              roomId: ROOM_ID,
              parentMessageId: null,
              content: "hello from coworker",
              metadata: null,
              createdAt: new Date("2025-01-01T00:00:00.000Z"),
              editedAt: null,
              updatedAt: new Date("2025-01-01T00:00:00.000Z"),
              senderUserId: null,
              senderCoworkerId: COWORKER_ID,
              senderUser: null,
              senderCoworker: {
                id: COWORKER_ID,
                name: "Hannah",
                slug: "hannah",
                caption: null,
                image: null,
              },
              mentionsAsSource: [],
              reactions: [],
              replies: [],
              pins: [],
            }),
          },
          // The human mention rows are written in the same transaction.
          chatRoomUserMember: { findMany: vi.fn().mockResolvedValue([]) },
          workspace: { findFirst: vi.fn().mockResolvedValue(null) },
          coworkerGrant: { findUnique: vi.fn().mockResolvedValue(null) },
        }),
    );

    const response = await createApp(coworkerAuthContext).request(
      `/${ROOM_ID}/messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: "hello from coworker" }),
      },
    );

    expect(response.status).toBe(201);
    expect(prismaTransactionMock).toHaveBeenCalled();
  });

  it("allows user actor past the auth gate on GET /{id}", async () => {
    roomFindFirstMock.mockResolvedValue({
      id: ROOM_ID,
      organizationId: ORG_ID,
      name: "general",
      slug: "general",
      kind: "channel",
      directKey: null,
      groupName: null,
      topic: null,
      createdByUserId: USER_ID,
      createdAt: new Date("2025-01-01T00:00:00.000Z"),
      updatedAt: new Date("2025-01-01T00:00:00.000Z"),
      archivedAt: null,
      userMembers: [
        {
          user: {
            id: USER_ID,
            name: "Ada",
            email: "ada@example.com",
            image: null,
            sessions: [],
          },
        },
      ],
      coworkerMembers: [],
      sokoBotMembers: [],
      readStates: [],
    });
    organizationFindUniqueMock.mockResolvedValue({ id: ORG_ID });
    memberFindUniqueMock.mockResolvedValue({ role: "member" });
    queryRawUnsafeMock.mockResolvedValue([]);

    const response = await createApp(userAuthContext).request(`/${ROOM_ID}`);

    expect(response.status).toBe(200);
    expect(prismaTransactionMock).not.toHaveBeenCalled();
    expect(roomFindFirstMock).toHaveBeenCalled();
  });
});

const membershipScopedCases: AuthRequestCase[] = [
  {
    label: "GET /{id}",
    request: () => ({ method: "GET", path: `/${ROOM_ID}` }),
  },
  {
    label: "PATCH /{id}",
    request: () => ({
      method: "PATCH",
      path: `/${ROOM_ID}`,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Renamed" }),
    }),
  },
  {
    label: "POST /{id}/read",
    request: () => ({ method: "POST", path: `/${ROOM_ID}/read` }),
  },
  {
    label: "GET /{id}/messages",
    request: () => ({ method: "GET", path: `/${ROOM_ID}/messages` }),
  },
  {
    label: "GET /{id}/messages/{messageId}",
    request: () => ({
      method: "GET",
      path: `/${ROOM_ID}/messages/${MESSAGE_ID}`,
    }),
  },
  {
    label: "POST /{id}/messages",
    request: () => ({
      method: "POST",
      path: `/${ROOM_ID}/messages`,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "hello" }),
    }),
  },
  {
    label: "PUT /{id}/messages/{messageId}/reactions/{emoji}",
    request: () => ({
      method: "PUT",
      path: `/${ROOM_ID}/messages/${MESSAGE_ID}/reactions/${encodeURIComponent("👍")}`,
    }),
  },
  {
    label: "DELETE /{id}/messages/{messageId}/reactions/{emoji}",
    request: () => ({
      method: "DELETE",
      path: `/${ROOM_ID}/messages/${MESSAGE_ID}/reactions/${encodeURIComponent("👍")}`,
    }),
  },
  {
    label: "POST /{id}/messages/{messageId}/unfurls/remove",
    request: () => ({
      method: "POST",
      path: `/${ROOM_ID}/messages/${MESSAGE_ID}/unfurls/remove`,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://example.com" }),
    }),
  },
  {
    label: "POST /{id}/messages/{messageId}/mentions/{mentionId}/retry",
    request: () => ({
      method: "POST",
      path: `/${ROOM_ID}/messages/${MESSAGE_ID}/mentions/${MESSAGE_ID}/retry`,
    }),
  },
  {
    label: "POST /{id}/stream",
    request: () => ({
      method: "POST",
      path: `/${ROOM_ID}/stream`,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        messages: [{ role: "user", parts: [{ type: "text", text: "Hi" }] }],
      }),
    }),
  },
  {
    label: "GET /{id}/stream/messages",
    request: () => ({ method: "GET", path: `/${ROOM_ID}/stream/messages` }),
  },
  {
    label: "GET /{id}/stream/active",
    request: () => ({ method: "GET", path: `/${ROOM_ID}/stream/active` }),
  },
];

// Room-scoped membership checks that must not open interactive txs.
// Stream POST runs write-access on the default client; the later write tx
// only runs after membership succeeds. List GET / is not room-scoped (no
// single-room 404 path) — covered in get.test.ts.
const membershipCasesWithoutInteractiveTx = new Set([
  "GET /{id}",
  "GET /{id}/messages",
  "GET /{id}/messages/{messageId}",
  "GET /{id}/stream/messages",
  "GET /{id}/stream/active",
  "POST /{id}/read",
  "POST /{id}/stream",
]);

describe("chat room membership isolation", () => {
  it.each(membershipScopedCases)(
    "$label returns 404 when caller is not a room member",
    async ({ label, request }) => {
      // Membership miss is on the default client for read GETs and stream
      // POST access. Other write paths still go through $transaction.
      roomFindFirstMock.mockResolvedValue(null);
      prismaTransactionMock.mockImplementation(
        async (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            chatRoom: {
              findFirst: vi.fn().mockResolvedValue(null),
            },
          }),
      );

      const { method, path, headers, body } = request();
      const response = await createApp(userAuthContext).request(path, {
        method,
        headers,
        body,
      });

      expect(response.status).toBe(404);
      if (membershipCasesWithoutInteractiveTx.has(label)) {
        expect(prismaTransactionMock).not.toHaveBeenCalled();
        expect(roomFindFirstMock).toHaveBeenCalled();
      } else {
        expect(prismaTransactionMock).toHaveBeenCalled();
      }
    },
  );
});
