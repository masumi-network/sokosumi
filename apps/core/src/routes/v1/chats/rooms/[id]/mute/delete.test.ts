import { MemberRole } from "@sokosumi/database";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthVariables } from "@/middleware/auth";

import mountUnmuteChatRoom from "./delete";

const chatRoomPinnedMessageGroupByMock = vi.hoisted(() => vi.fn());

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
  membershipUpdateMock,
  unreadQueryMock,
  mentionFindManyMock,
  membershipFindManyMock,
  readStateFindManyMock,
} = vi.hoisted(() => ({
  roomFindFirstMock: vi.fn(),
  organizationFindUniqueMock: vi.fn(),
  memberFindUniqueMock: vi.fn(),
  membershipUpdateMock: vi.fn(),
  unreadQueryMock: vi.fn(),
  mentionFindManyMock: vi.fn(),
  membershipFindManyMock: vi.fn(),
  readStateFindManyMock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    chatRoom: { findFirst: roomFindFirstMock },
    organization: { findUnique: organizationFindUniqueMock },
    member: { findUnique: memberFindUniqueMock },
    $queryRawUnsafe: unreadQueryMock,
    notification: { findMany: mentionFindManyMock },
    chatRoomUserMember: {
      update: membershipUpdateMock,
      findMany: membershipFindManyMock,
    },
    chatRoomReadState: { findMany: readStateFindManyMock },
    chatRoomPinnedMessage: { groupBy: chatRoomPinnedMessageGroupByMock },
  },
}));

const ROOM_ID = "550e8400-e29b-41d4-a716-446655440000";
const USER_ID = "user_123";
const ORG_ID = "org_1";

function createApp(authContext: AuthVariables["authContext"]) {
  const app = new OpenAPIHonoWithAuth();

  app.use("*", async (c, next) => {
    c.set("requestId", "req_unmute_chat_room");
    c.set("isAuthenticated", true);
    c.set("authContext", authContext);
    return await next();
  });

  app.onError(errorHandler);
  mountUnmuteChatRoom(app);
  return app;
}

const userAuthContext: AuthVariables["authContext"] = {
  actor: "user",
  userId: USER_ID,
  organizationId: ORG_ID,
  role: "user",
};

function room() {
  return {
    id: ROOM_ID,
    organizationId: ORG_ID,
    name: "Launch Room",
    slug: "launch-room",
    kind: "channel",
    directKey: null,
    groupName: null,
    topic: null,
    createdByUserId: USER_ID,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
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
  };
}

beforeEach(() => {
  chatRoomPinnedMessageGroupByMock.mockResolvedValue([]);
  vi.clearAllMocks();
  roomFindFirstMock.mockResolvedValue(room());
  organizationFindUniqueMock.mockResolvedValue({ id: ORG_ID });
  memberFindUniqueMock.mockResolvedValue({ role: MemberRole.MEMBER });
  membershipUpdateMock.mockResolvedValue({});
  unreadQueryMock.mockResolvedValue([]);
  mentionFindManyMock.mockResolvedValue([]);
  membershipFindManyMock.mockResolvedValue([
    { roomId: ROOM_ID, starredAt: null, mutedAt: null },
  ]);
  readStateFindManyMock.mockResolvedValue([]);
});

describe("DELETE /chats/rooms/{id}/mute", () => {
  it("clears membership mutedAt and returns unmuted room", async () => {
    const response = await createApp(userAuthContext).request(
      `/${ROOM_ID}/mute`,
      { method: "DELETE" },
    );

    expect(response.status).toBe(200);
    expect(membershipUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          roomId_userId: { roomId: ROOM_ID, userId: USER_ID },
        },
        data: { mutedAt: null },
      }),
    );

    const body = await response.json();
    expect(body.data).toMatchObject({
      id: ROOM_ID,
      mutedAt: null,
      markedUnread: false,
    });
  });
});
