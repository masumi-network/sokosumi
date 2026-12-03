import { MemberRole } from "@sokosumi/database";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthVariables } from "@/middleware/auth";

import mountGetChatRoomThreadMessages from "./get";

const chatRoomMessageGroupByMock = vi.hoisted(() => vi.fn());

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
  messageFindManyMock,
  messageCountMock,
} = vi.hoisted(() => ({
  roomFindFirstMock: vi.fn(),
  organizationFindUniqueMock: vi.fn(),
  memberFindUniqueMock: vi.fn(),
  messageFindFirstMock: vi.fn(),
  messageFindManyMock: vi.fn(),
  messageCountMock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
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
      groupBy: chatRoomMessageGroupByMock,
      findFirst: messageFindFirstMock,
      findMany: messageFindManyMock,
      count: messageCountMock,
    },
  },
}));

const ROOM_ID = "550e8400-e29b-41d4-a716-446655440000";
const PARENT_ID = "550e8400-e29b-41d4-a716-446655440001";
const REPLY_ID = "550e8400-e29b-41d4-a716-446655440002";
const OLDER_REPLY_ID = "550e8400-e29b-41d4-a716-446655440003";
const NEWER_REPLY_ID = "550e8400-e29b-41d4-a716-446655440004";
const USER_ID = "user_123";
const ORG_ID = "org_1";

function createApp(authContext: AuthVariables["authContext"]) {
  const app = new OpenAPIHonoWithAuth();

  app.use("*", async (c, next) => {
    c.set("requestId", "req_get_chat_room_thread_messages");
    c.set("isAuthenticated", true);
    c.set("authContext", authContext);
    return await next();
  });

  app.onError(errorHandler);
  mountGetChatRoomThreadMessages(app);
  return app;
}

const userAuthContext: AuthVariables["authContext"] = {
  actor: "user",
  userId: USER_ID,
  organizationId: ORG_ID,
  role: "user",
};

function replyMessage() {
  return {
    id: REPLY_ID,
    roomId: ROOM_ID,
    parentMessageId: PARENT_ID,
    content: "Thread reply",
    createdAt: new Date("2026-01-02T00:00:00.000Z"),
    editedAt: null,
    metadata: null,
    senderUser: {
      id: USER_ID,
      name: "Ada",
      email: "ada@example.com",
      image: null,
      sessions: [],
    },
    senderCoworker: null,
    mentionsAsSource: [],
    reactions: [],
    replies: [],
    pins: [],
  };
}

beforeEach(() => {
  chatRoomMessageGroupByMock.mockResolvedValue([]);
  vi.clearAllMocks();
  messageFindFirstMock.mockReset();
  messageFindManyMock.mockReset();
  messageCountMock.mockReset();
  roomFindFirstMock.mockResolvedValue({
    id: ROOM_ID,
    organizationId: ORG_ID,
    userMembers: [{ access: "member" }],
  });
  organizationFindUniqueMock.mockResolvedValue({ id: ORG_ID });
  memberFindUniqueMock.mockResolvedValue({ role: MemberRole.MEMBER });
  messageFindFirstMock.mockResolvedValue({ id: PARENT_ID });
  messageFindManyMock.mockResolvedValue([replyMessage()]);
  messageCountMock.mockResolvedValue(1);
});

describe("GET /chats/rooms/{id}/threads/{parentMessageId}/messages", () => {
  it("returns thread replies when the parent exists", async () => {
    const response = await createApp(userAuthContext).request(
      `/${ROOM_ID}/threads/${PARENT_ID}/messages`,
    );

    expect(response.status).toBe(200);
    expect(roomFindFirstMock).toHaveBeenCalledOnce();
    expect(messageFindFirstMock).toHaveBeenCalledWith({
      where: {
        id: PARENT_ID,
        roomId: ROOM_ID,
        parentMessageId: null,
      },
      select: { id: true },
    });
    expect(messageFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          roomId: ROOM_ID,
          parentMessageId: PARENT_ID,
        },
      }),
    );
    expect(messageCountMock).toHaveBeenCalledWith({
      where: {
        roomId: ROOM_ID,
        parentMessageId: PARENT_ID,
      },
    });

    const body = await response.json();
    expect(body.data).toEqual([
      expect.objectContaining({
        id: REPLY_ID,
        roomId: ROOM_ID,
        parentMessageId: PARENT_ID,
        content: "Thread reply",
        pinnedAt: null,
      }),
    ]);
  });

  it("returns 404 when the parent message is missing", async () => {
    messageFindFirstMock.mockResolvedValue(null);

    const response = await createApp(userAuthContext).request(
      `/${ROOM_ID}/threads/${PARENT_ID}/messages`,
    );

    expect(response.status).toBe(404);
    expect(messageFindManyMock).not.toHaveBeenCalled();
    expect(messageCountMock).not.toHaveBeenCalled();
  });

  it("rejects around combined with cursor", async () => {
    const response = await createApp(userAuthContext).request(
      `/${ROOM_ID}/threads/${PARENT_ID}/messages?around=${REPLY_ID}&cursor=${OLDER_REPLY_ID}`,
    );

    expect(response.status).toBe(422);
    expect(messageFindManyMock).not.toHaveBeenCalled();
  });

  it("returns 404 when the around reply is not in this thread", async () => {
    messageFindFirstMock
      .mockResolvedValueOnce({ id: PARENT_ID })
      .mockResolvedValueOnce(null);

    const response = await createApp(userAuthContext).request(
      `/${ROOM_ID}/threads/${PARENT_ID}/messages?around=${REPLY_ID}`,
    );

    expect(response.status).toBe(404);
    expect(messageFindManyMock).not.toHaveBeenCalled();
  });

  it("returns a reading-order window centred on around", async () => {
    const center = {
      ...replyMessage(),
      createdAt: new Date("2026-01-02T00:00:00.000Z"),
    };
    const older = {
      ...replyMessage(),
      id: OLDER_REPLY_ID,
      content: "Older reply",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    };
    const newer = {
      ...replyMessage(),
      id: NEWER_REPLY_ID,
      content: "Newer reply",
      createdAt: new Date("2026-01-03T00:00:00.000Z"),
    };
    messageFindFirstMock
      .mockResolvedValueOnce({ id: PARENT_ID })
      .mockResolvedValueOnce(center);
    messageFindManyMock.mockImplementation(
      async (args: { orderBy?: Array<{ createdAt?: string }> }) => {
        const createdAtOrder = args.orderBy?.[0]?.createdAt;
        if (createdAtOrder === "desc") {
          return [older];
        }
        return [newer];
      },
    );
    messageCountMock.mockResolvedValue(3);

    const response = await createApp(userAuthContext).request(
      `/${ROOM_ID}/threads/${PARENT_ID}/messages?around=${REPLY_ID}&limit=3`,
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data.map((row: { id: string }) => row.id)).toEqual([
      OLDER_REPLY_ID,
      REPLY_ID,
      NEWER_REPLY_ID,
    ]);
  });
});
