import { CHANNEL_SLUG_MAX_LENGTH, CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthVariables } from "@/middleware/auth";

import mountPostChatRooms from "./post";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const {
  roomFindFirstMock,
  roomFindManyMock,
  roomCreateMock,
  roomUpdateMock,
  organizationFindUniqueMock,
  memberFindUniqueMock,
  memberFindManyMock,
  userFindManyMock,
  coworkerFindManyMock,
  sokoBotFindManyMock,
  workspaceFindUniqueMock,
  membershipFindManyMock,
  readStateFindManyMock,
  sokoBotMemberCreateManyMock,
  userMemberCreateManyMock,
  readStateUpsertMock,
  chatRoomPinnedMessageGroupByMock,
  responseUserFindManyMock,
  prismaTransactionMock,
} = vi.hoisted(() => ({
  roomFindFirstMock: vi.fn(),
  roomFindManyMock: vi.fn(),
  roomCreateMock: vi.fn(),
  roomUpdateMock: vi.fn(),
  organizationFindUniqueMock: vi.fn(),
  memberFindUniqueMock: vi.fn(),
  memberFindManyMock: vi.fn(),
  userFindManyMock: vi.fn(),
  coworkerFindManyMock: vi.fn(),
  sokoBotFindManyMock: vi.fn(),
  workspaceFindUniqueMock: vi.fn(),
  membershipFindManyMock: vi.fn(),
  readStateFindManyMock: vi.fn(),
  sokoBotMemberCreateManyMock: vi.fn(),
  userMemberCreateManyMock: vi.fn(),
  readStateUpsertMock: vi.fn(),
  chatRoomPinnedMessageGroupByMock: vi.fn(),
  responseUserFindManyMock: vi.fn(),
  prismaTransactionMock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    $transaction: prismaTransactionMock,
    chatRoom: {
      findFirst: roomFindFirstMock,
      update: roomUpdateMock,
    },
    chatRoomUserMember: {
      findMany: membershipFindManyMock,
    },
    chatRoomReadState: {
      findMany: readStateFindManyMock,
    },
    chatRoomPinnedMessage: {
      groupBy: chatRoomPinnedMessageGroupByMock,
    },
    member: {
      findMany: memberFindManyMock,
    },
    user: {
      findMany: responseUserFindManyMock,
    },
  },
}));

const ROOM_ID = "550e8400-e29b-41d4-a716-446655440000";
const USER_ID = "user_123";
const OTHER_USER_ID = "user_456";
const THIRD_USER_ID = "user_789";
const ORG_ID = "org_1";
const GROUP_DIRECT_KEY = "direct:v2:user:user_123:user:user_456:user:user_789";

const ORG_WORKSPACE_ID = "ws_org_1";
/** People who share an Organization or External channel with USER_ID. */
let reachableUserIds = new Set<string>();
const PERSONAL_WORKSPACE_ID = "ws_user_123";

const tx = {
  chatRoom: {
    findFirst: roomFindFirstMock,
    findMany: roomFindManyMock,
    create: roomCreateMock,
    update: roomUpdateMock,
  },
  organization: {
    findUnique: organizationFindUniqueMock,
  },
  member: {
    findUnique: memberFindUniqueMock,
    findMany: memberFindManyMock,
  },
  user: {
    findMany: userFindManyMock,
  },
  coworker: {
    findMany: coworkerFindManyMock,
  },
  sokoBot: {
    findMany: sokoBotFindManyMock,
  },
  workspace: {
    findUnique: workspaceFindUniqueMock,
  },
  chatRoomSokoBotMember: {
    createMany: sokoBotMemberCreateManyMock,
  },
  chatRoomUserMember: {
    createMany: userMemberCreateManyMock,
  },
  chatRoomReadState: {
    upsert: readStateUpsertMock,
  },
};

function createApp(authContext: AuthVariables["authContext"]) {
  const app = new OpenAPIHonoWithAuth();

  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", authContext);
    return await next();
  });

  mountPostChatRooms(app);
  return app;
}

function createAppWithErrorHandler(authContext: AuthVariables["authContext"]) {
  const app = new OpenAPIHonoWithAuth();

  app.use("*", async (c, next) => {
    c.set("requestId", "req_post_chat_room");
    c.set("isAuthenticated", true);
    c.set("authContext", authContext);
    return await next();
  });
  app.onError(errorHandler);
  mountPostChatRooms(app);
  return app;
}

const COWORKER_ID = "cow_123";
const COWORKER_DIRECT_KEY = `coworker:${OTHER_USER_ID}:${COWORKER_ID}`;
const SOKO_BOT_ID = "01960001-0001-7001-8001-000000000099";
const SOKO_BOT_DIRECT_KEY = `sokoBot:${USER_ID}:${SOKO_BOT_ID}`;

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

const DIRECT_KEY = `${USER_ID}:${OTHER_USER_ID}`;
const NOTHING_SHARED_MESSAGE =
  "You can only message people you share an organization or external channel with.";

function channelRoom(overrides: Record<string, unknown> = {}) {
  return {
    id: ROOM_ID,
    organizationId: ORG_ID,
    name: "Launch Room",
    slug: "launch-room",
    kind: "channel",
    directKey: null,
    groupName: null,
    topic: null,
    discoverability: "public",
    createdByUserId: USER_ID,
    createdAt: new Date("2025-01-01T00:00:00.000Z"),
    updatedAt: new Date("2025-01-01T00:00:00.000Z"),
    archivedAt: null,
    userMembers: [
      {
        userId: USER_ID,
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
    ...overrides,
  };
}

function directRoom(overrides: Record<string, unknown> = {}) {
  return channelRoom({
    name: "Bob",
    slug: null,
    kind: "direct",
    directKey: DIRECT_KEY,
    groupName: null,
    discoverability: null,
    userMembers: [
      {
        userId: USER_ID,
        user: {
          id: USER_ID,
          name: "Ada",
          email: "ada@example.com",
          image: null,
          sessions: [],
        },
      },
      {
        userId: OTHER_USER_ID,
        user: {
          id: OTHER_USER_ID,
          name: "Bob",
          email: "bob@example.com",
          image: null,
          sessions: [],
        },
      },
    ],
    ...overrides,
  });
}

function coworkerDirectRoom(overrides: Record<string, unknown> = {}) {
  return directRoom({
    name: "Elena",
    slug: null,
    directKey: COWORKER_DIRECT_KEY,
    groupName: null,
    createdByUserId: OTHER_USER_ID,
    userMembers: [
      {
        userId: OTHER_USER_ID,
        user: {
          id: OTHER_USER_ID,
          name: "Bob",
          email: "bob@example.com",
          image: null,
          sessions: [],
        },
      },
    ],
    coworkerMembers: [
      {
        coworker: {
          id: COWORKER_ID,
          name: "Elena",
          slug: "elena",
          caption: null,
          image: null,
        },
      },
    ],
    sokoBotMembers: [],
    readStates: [],
    ...overrides,
  });
}

beforeEach(() => {
  chatRoomPinnedMessageGroupByMock.mockResolvedValue([]);
  responseUserFindManyMock.mockResolvedValue([]);
  vi.clearAllMocks();
  roomFindFirstMock.mockReset();
  roomCreateMock.mockReset();
  prismaTransactionMock.mockImplementation(async (callback) => callback(tx));
  organizationFindUniqueMock.mockResolvedValue({ id: ORG_ID });
  memberFindUniqueMock.mockResolvedValue({ role: "member" });
  roomFindManyMock.mockResolvedValue([]);
  memberFindManyMock.mockImplementation(
    async ({ where }: { where: { userId: { in: string[] } } }) =>
      where.userId.in.map((userId) => ({ userId })),
  );
  coworkerFindManyMock.mockResolvedValue([]);
  sokoBotFindManyMock.mockResolvedValue([]);
  workspaceFindUniqueMock.mockImplementation(
    async ({
      where,
    }: {
      where: { organizationId?: string; userId?: string };
    }) => {
      if (where.organizationId) {
        return { id: ORG_WORKSPACE_ID };
      }
      if (where.userId) {
        return { id: PERSONAL_WORKSPACE_ID };
      }
      return null;
    },
  );
  reachableUserIds = new Set([OTHER_USER_ID, THIRD_USER_ID]);
  userFindManyMock.mockImplementation(
    async ({ where }: { where?: { id?: { in?: string[] }; OR?: unknown } }) =>
      where?.OR
        ? (where.id?.in ?? [])
            .filter((id) => reachableUserIds.has(id))
            .map((id) => ({ id }))
        : [{ id: OTHER_USER_ID, name: "Bob", email: "bob@example.com" }],
  );
  membershipFindManyMock.mockResolvedValue([]);
  readStateFindManyMock.mockResolvedValue([]);
});

describe("POST /chats/rooms", () => {
  it("creates a channel room with 201", async () => {
    roomCreateMock.mockResolvedValue(channelRoom());

    const app = createApp(userAuthContext);
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "channel",
        name: "Launch Room",
        slug: "launch-room",
      }),
    });

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.data.kind).toBe("channel");
    expect(body.data.name).toBe("Launch Room");
    expect(body.data.slug).toBe("launch-room");
    expect(body.data.discoverability).toBe("public");
    expect(roomCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          organizationId: ORG_ID,
          name: "Launch Room",
          slug: "launch-room",
          discoverability: "public",
        }),
      }),
    );
  });

  it("stores the submitted Channel slug instead of deriving one from the name", async () => {
    roomCreateMock.mockResolvedValue(
      channelRoom({ name: "Team Soko", slug: "soko" }),
    );

    const app = createApp(userAuthContext);
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "channel",
        name: "Team Soko",
        slug: "soko",
      }),
    });

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.data.slug).toBe("soko");
    expect(roomCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          name: "Team Soko",
          slug: "soko",
        }),
      }),
    );
  });

  it("sanitizes a submitted Channel slug with kebab rules", async () => {
    roomCreateMock.mockResolvedValue(
      channelRoom({ name: "Engineering", slug: "team-soko" }),
    );

    const app = createApp(userAuthContext);
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "channel",
        name: "Engineering",
        slug: " Team Soko ",
      }),
    });

    expect(response.status).toBe(201);
    expect(roomCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          slug: "team-soko",
        }),
      }),
    );
  });

  it("derives the Channel name from the slug when name is omitted", async () => {
    roomCreateMock.mockResolvedValue(
      channelRoom({ name: "Team Soko", slug: "team-soko" }),
    );

    const app = createApp(userAuthContext);
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "channel",
        slug: "team-soko",
      }),
    });

    expect(response.status).toBe(201);
    expect(roomCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          name: "Team Soko",
          slug: "team-soko",
        }),
      }),
    );
  });

  it("derives the Channel name from the slug when name is blank", async () => {
    roomCreateMock.mockResolvedValue(
      channelRoom({ name: "Welcome", slug: "welcome" }),
    );

    const app = createApp(userAuthContext);
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "channel",
        name: "   ",
        slug: "welcome",
      }),
    });

    expect(response.status).toBe(201);
    expect(roomCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          name: "Welcome",
          slug: "welcome",
        }),
      }),
    );
  });

  it("rejects channel create without a slug", async () => {
    const app = createApp(userAuthContext);
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "channel",
        name: "Team Soko",
      }),
    });

    expect(response.status).toBe(400);
    expect(await response.text()).toBe("Channel slug is required");
    expect(roomCreateMock).not.toHaveBeenCalled();
  });

  it("rejects a Channel slug longer than 80 after sanitize", async () => {
    const app = createApp(userAuthContext);
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "channel",
        name: "Team Soko",
        slug: "a".repeat(CHANNEL_SLUG_MAX_LENGTH + 1),
      }),
    });

    expect(response.status).toBe(400);
    expect(await response.text()).toBe("Channel slug is invalid");
    expect(roomCreateMock).not.toHaveBeenCalled();
  });

  it("accepts a Channel slug of exactly 80 characters", async () => {
    const slug = "a".repeat(CHANNEL_SLUG_MAX_LENGTH);
    roomCreateMock.mockResolvedValue(channelRoom({ slug }));

    const app = createApp(userAuthContext);
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "channel",
        name: "Team Soko",
        slug,
      }),
    });

    expect(response.status).toBe(201);
    expect(roomCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ slug }),
      }),
    );
  });

  it("rejects a Channel slug that is empty after sanitize", async () => {
    const app = createApp(userAuthContext);
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "channel",
        name: "Team Soko",
        slug: "---",
      }),
    });

    expect(response.status).toBe(400);
    expect(await response.text()).toBe("Channel slug is invalid");
    expect(roomCreateMock).not.toHaveBeenCalled();
  });

  it("returns 409 Channel slug taken when the unique index is occupied", async () => {
    roomCreateMock.mockRejectedValue({
      code: "P2002",
      meta: { target: ["organizationId", "slug"] },
    });

    const app = createAppWithErrorHandler(userAuthContext);
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "channel",
        name: "Team Soko",
        slug: "team-soko",
      }),
    });

    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.kind).toBe(CORE_API_ERROR_KINDS.CHANNEL_SLUG_TAKEN);
    expect(body.message).toBe("This Channel slug is taken.");
    expect(roomCreateMock).toHaveBeenCalledTimes(1);
  });

  it("does not suffix a Channel slug when another Channel already holds the base", async () => {
    roomCreateMock.mockRejectedValue({
      code: "P2002",
      meta: { target: ["organizationId", "slug"] },
    });

    const app = createAppWithErrorHandler(userAuthContext);
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "channel",
        name: "Team Soko",
        slug: "team-soko",
      }),
    });

    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.kind).toBe(CORE_API_ERROR_KINDS.CHANNEL_SLUG_TAKEN);
    expect(body.message).toBe("This Channel slug is taken.");
    expect(roomCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          slug: "team-soko",
        }),
      }),
    );
  });

  it("persists explicit private discoverability on channel create", async () => {
    roomCreateMock.mockResolvedValue(
      channelRoom({ discoverability: "private" }),
    );

    const app = createApp(userAuthContext);
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "channel",
        name: "Launch Room",
        slug: "launch-room",
        discoverability: "private",
      }),
    });

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.data.discoverability).toBe("private");
    expect(roomCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          discoverability: "private",
        }),
      }),
    );
  });

  it.each([
    ["public", 201],
    ["private", 400],
  ] as const)(
    "creates a %s channel with a shared Soko Bot: %s",
    async (discoverability, status) => {
      roomCreateMock.mockResolvedValue(channelRoom({ discoverability }));
      sokoBotFindManyMock.mockResolvedValue([
        {
          id: SOKO_BOT_ID,
          userId: null,
          workspace: { organizationId: "org_1" },
        },
      ]);

      const app = createApp(userAuthContext);
      const response = await app.request("/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "channel",
          name: "Launch Room",
          slug: "launch-room",
          discoverability,
          sokoBotIds: [SOKO_BOT_ID],
        }),
      });

      expect(response.status).toBe(status);
      if (status === 400) {
        expect(await response.text()).toContain("only join a public channel");
        expect(roomCreateMock).not.toHaveBeenCalled();
      }
    },
  );

  it("creates external channel for owner", async () => {
    memberFindUniqueMock.mockResolvedValue({ role: "owner" });
    roomCreateMock.mockResolvedValue(
      channelRoom({ discoverability: "external", name: "Client" }),
    );

    const app = createApp(userAuthContext);
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "channel",
        name: "Client",
        slug: "client",
        discoverability: "external",
      }),
    });

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.data.discoverability).toBe("external");
    expect(roomCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          discoverability: "external",
          userMembers: {
            create: [{ userId: USER_ID, access: "member" }],
          },
        }),
      }),
    );
  });

  it("creates external channel for admin", async () => {
    memberFindUniqueMock.mockResolvedValue({ role: "admin" });
    roomCreateMock.mockResolvedValue(
      channelRoom({ discoverability: "external", name: "Client" }),
    );

    const app = createApp(userAuthContext);
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "channel",
        name: "Client",
        slug: "client",
        discoverability: "external",
      }),
    });

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.data.discoverability).toBe("external");
  });

  it("rejects external channel create for plain member", async () => {
    memberFindUniqueMock.mockResolvedValue({ role: "member" });

    const app = createApp(userAuthContext);
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "channel",
        name: "Client",
        slug: "client",
        discoverability: "external",
      }),
    });

    expect(response.status).toBe(403);
    expect(await response.text()).toBe(
      "Only an organization owner or admin can create external channels.",
    );
    expect(roomCreateMock).not.toHaveBeenCalled();
  });

  it("seeds channel members with access member on public create", async () => {
    roomCreateMock.mockResolvedValue(channelRoom());

    const app = createApp(userAuthContext);
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "channel",
        name: "Launch Room",
        slug: "launch-room",
      }),
    });

    expect(response.status).toBe(201);
    expect(roomCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userMembers: {
            create: [{ userId: USER_ID, access: "member" }],
          },
        }),
      }),
    );
  });

  it("rejects a slug on direct create", async () => {
    const app = createApp(userAuthContext);
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "direct",
        memberUserIds: [OTHER_USER_ID],
        slug: "elena",
      }),
    });

    expect(response.status).toBe(422);
    expect(roomCreateMock).not.toHaveBeenCalled();
  });

  it("rejects discoverability on direct create", async () => {
    const app = createApp(userAuthContext);
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "direct",
        memberUserIds: [OTHER_USER_ID],
        discoverability: "public",
      }),
    });

    expect(response.status).toBe(422);
    expect(roomCreateMock).not.toHaveBeenCalled();
  });

  it("creates a Personal Direct from an Organization workspace with 201, then returns it with 200", async () => {
    const created = directRoom({ organizationId: null });
    roomFindFirstMock.mockResolvedValueOnce(null);
    roomCreateMock.mockResolvedValueOnce(created);

    const app = createApp(userAuthContext);
    const createResponse = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "direct",
        memberUserIds: [OTHER_USER_ID],
      }),
    });

    expect(createResponse.status).toBe(201);
    const createdBody = await createResponse.json();
    expect(createdBody.data.kind).toBe("direct");
    expect(createdBody.data.id).toBe(ROOM_ID);
    expect(createdBody.data.organizationId).toBeNull();
    expect(userFindManyMock).toHaveBeenCalled();
    expect(coworkerFindManyMock).not.toHaveBeenCalled();
    expect(sokoBotFindManyMock).not.toHaveBeenCalled();
    expect(roomCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          organizationId: null,
          kind: "direct",
          slug: null,
        }),
      }),
    );

    roomFindFirstMock.mockResolvedValueOnce(created);

    const getResponse = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "direct",
        memberUserIds: [OTHER_USER_ID],
      }),
    });

    expect(getResponse.status).toBe(200);
    const getBody = await getResponse.json();
    expect(getBody.data.id).toBe(ROOM_ID);
    expect(roomCreateMock).toHaveBeenCalledTimes(1);
  });

  it("creates a personal coworker direct without an active organization", async () => {
    const coworkerId = "cow_123";
    const created = directRoom({
      organizationId: null,
      name: "Elena",
      slug: null,
      directKey: `coworker:${USER_ID}:${coworkerId}`,
      groupName: null,
      userMembers: [
        {
          userId: USER_ID,
          user: {
            id: USER_ID,
            name: "Ada",
            email: "ada@example.com",
            image: null,
            sessions: [],
          },
        },
      ],
      coworkerMembers: [
        {
          coworker: {
            id: coworkerId,
            name: "Elena",
            slug: "elena",
            caption: null,
            image: null,
          },
        },
      ],
      sokoBotMembers: [],
    });
    roomFindFirstMock.mockResolvedValueOnce(null);
    roomCreateMock.mockResolvedValueOnce(created);
    coworkerFindManyMock.mockResolvedValue([
      { id: coworkerId, baseURL: "https://chat.example.com" },
    ]);

    const app = createApp({
      ...userAuthContext,
      organizationId: null,
    });
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "direct",
        coworkerIds: [coworkerId],
      }),
    });

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.data.organizationId).toBeNull();
    expect(body.data.kind).toBe("direct");
    expect(userFindManyMock).not.toHaveBeenCalled();
    expect(sokoBotFindManyMock).not.toHaveBeenCalled();
    expect(roomCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          organizationId: null,
          kind: "direct",
        }),
      }),
    );
  });

  it("scopes coworker direct to the active organization when set", async () => {
    const coworkerId = "cow_123";
    const created = directRoom({
      organizationId: ORG_ID,
      name: "Elena",
      slug: null,
      directKey: `coworker:${USER_ID}:${coworkerId}`,
      groupName: null,
      userMembers: [
        {
          userId: USER_ID,
          user: {
            id: USER_ID,
            name: "Ada",
            email: "ada@example.com",
            image: null,
            sessions: [],
          },
        },
      ],
      coworkerMembers: [
        {
          coworker: {
            id: coworkerId,
            name: "Elena",
            slug: "elena",
            caption: null,
            image: null,
          },
        },
      ],
      sokoBotMembers: [],
    });
    organizationFindUniqueMock.mockResolvedValue({ id: ORG_ID });
    memberFindUniqueMock.mockResolvedValue({ role: "member" });
    roomFindFirstMock.mockResolvedValueOnce(null);
    roomCreateMock.mockResolvedValueOnce(created);
    coworkerFindManyMock.mockResolvedValue([
      { id: coworkerId, baseURL: "https://chat.example.com" },
    ]);

    const app = createApp(userAuthContext);
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "direct",
        coworkerIds: [coworkerId],
      }),
    });

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.data.organizationId).toBe(ORG_ID);
    expect(roomCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          organizationId: ORG_ID,
          kind: "direct",
        }),
      }),
    );
  });

  it("refuses a 1:1 from the personal workspace with someone who shares nothing", async () => {
    roomFindFirstMock.mockResolvedValue(null);
    reachableUserIds = new Set();
    const app = createApp({
      ...userAuthContext,
      organizationId: null,
    });
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "direct",
        memberUserIds: [OTHER_USER_ID],
      }),
    });

    expect(response.status).toBe(400);
    expect(await response.text()).toBe(NOTHING_SHARED_MESSAGE);
    expect(roomCreateMock).not.toHaveBeenCalled();
  });

  it("creates a 1:1 from the personal workspace with someone who shares an Organization or External channel", async () => {
    const created = directRoom({
      organizationId: null,
    });
    roomFindFirstMock.mockResolvedValue(null);
    roomCreateMock.mockResolvedValueOnce(created);

    const app = createApp({
      ...userAuthContext,
      organizationId: null,
    });
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "direct",
        memberUserIds: [OTHER_USER_ID],
      }),
    });

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.data.organizationId).toBeNull();
    expect(body.data.kind).toBe("direct");
    expect(roomCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          organizationId: null,
          kind: "direct",
          directKey: DIRECT_KEY,
        }),
      }),
    );
    expect(workspaceFindUniqueMock).not.toHaveBeenCalled();
  });

  it("returns an existing personal 1:1 after the pair no longer share anything", async () => {
    reachableUserIds = new Set();
    const existingPersonal = directRoom({
      organizationId: null,
    });
    roomFindFirstMock.mockImplementation(
      async ({
        where,
      }: {
        where?: { discoverability?: string; organizationId?: string | null };
      }) => {
        if (where?.organizationId === null) {
          return existingPersonal;
        }
        return null;
      },
    );

    const app = createApp({
      ...userAuthContext,
      organizationId: null,
    });
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "direct",
        memberUserIds: [OTHER_USER_ID],
      }),
    });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data.id).toBe(ROOM_ID);
    expect(body.data.organizationId).toBeNull();
    expect(roomCreateMock).not.toHaveBeenCalled();
  });

  describe("Former members of an existing Direct", () => {
    const ada = {
      userId: USER_ID,
      user: {
        id: USER_ID,
        name: "Ada",
        email: "ada@example.com",
        image: null,
        sessions: [],
      },
    };
    const bob = {
      userId: OTHER_USER_ID,
      user: {
        id: OTHER_USER_ID,
        name: "Bob",
        email: "bob@example.com",
        image: null,
        sessions: [],
      },
    };

    async function openDirectWithBob(
      remaining: Array<typeof ada>,
    ): Promise<Response> {
      const existing = directRoom({
        organizationId: null,
        userMembers: remaining,
      });
      const restored = directRoom({
        organizationId: null,
        userMembers: [ada, bob],
      });
      roomFindFirstMock.mockImplementation(
        async ({ where }: { where?: { id?: string } }) =>
          where?.id ? restored : existing,
      );
      const app = createApp({
        actor: "user",
        userId: USER_ID,
        organizationId: null,
        role: "user",
      });
      return await app.request("/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "direct",
          memberUserIds: [OTHER_USER_ID],
        }),
      });
    }

    it("puts the requester back in a Direct they were taken out of, read up to now", async () => {
      reachableUserIds = new Set();

      const response = await openDirectWithBob([bob]);

      expect(response.status).toBe(200);
      expect(userMemberCreateManyMock).toHaveBeenCalledWith({
        data: [{ roomId: ROOM_ID, userId: USER_ID }],
        skipDuplicates: true,
      });
      expect(readStateUpsertMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { roomId_userId: { roomId: ROOM_ID, userId: USER_ID } },
          update: { lastReadAt: expect.any(Date), markedUnreadAt: null },
        }),
      );
      const body = await response.json();
      expect(body.data.isReadOnly).toBe(false);
      expect(roomCreateMock).not.toHaveBeenCalled();
    });

    it("puts a Former member the requester can still reach back in", async () => {
      const response = await openDirectWithBob([ada]);

      expect(response.status).toBe(200);
      expect(userMemberCreateManyMock).toHaveBeenCalledWith({
        data: [{ roomId: ROOM_ID, userId: OTHER_USER_ID }],
        skipDuplicates: true,
      });
      expect(readStateUpsertMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            roomId_userId: { roomId: ROOM_ID, userId: OTHER_USER_ID },
          },
        }),
      );
    });

    it("leaves a Former member the requester can no longer reach out", async () => {
      reachableUserIds = new Set();

      const response = await openDirectWithBob([ada]);

      expect(response.status).toBe(200);
      expect(userMemberCreateManyMock).not.toHaveBeenCalled();
      expect(readStateUpsertMock).not.toHaveBeenCalled();
    });
  });

  it("returns an existing personal 1:1 when org teammates message each other", async () => {
    const existingPersonal = directRoom({
      organizationId: null,
    });
    roomFindFirstMock.mockImplementation(
      async ({ where }: { where?: { organizationId?: string | null } }) => {
        if (where?.organizationId === null) {
          return existingPersonal;
        }
        return null;
      },
    );

    const app = createApp(userAuthContext);
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "direct",
        memberUserIds: [OTHER_USER_ID],
      }),
    });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data.id).toBe(ROOM_ID);
    expect(body.data.organizationId).toBeNull();
    expect(roomCreateMock).not.toHaveBeenCalled();
  });

  it("refuses a 1:1 from an Organization workspace with someone who shares nothing", async () => {
    roomFindFirstMock.mockResolvedValue(null);
    reachableUserIds = new Set();

    const app = createApp(userAuthContext);
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "direct",
        memberUserIds: [OTHER_USER_ID],
      }),
    });

    expect(response.status).toBe(400);
    expect(await response.text()).toBe(NOTHING_SHARED_MESSAGE);
    expect(roomCreateMock).not.toHaveBeenCalled();
  });

  it("rejects empty direct targets with 400", async () => {
    const app = createApp(userAuthContext);
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "direct",
        memberUserIds: [],
        coworkerIds: [],
      }),
    });

    expect(response.status).toBe(400);
    expect(await response.text()).toBe("Choose a direct message target");
    expect(roomCreateMock).not.toHaveBeenCalled();
  });

  it("creates a multi-human group direct with 201 and direct:v2 key", async () => {
    const created = directRoom({
      name: "Bob, Carol",
      directKey: GROUP_DIRECT_KEY,
      userMembers: [
        {
          userId: USER_ID,
          user: {
            id: USER_ID,
            name: "Ada",
            email: "ada@example.com",
            image: null,
            sessions: [],
          },
        },
        {
          userId: OTHER_USER_ID,
          user: {
            id: OTHER_USER_ID,
            name: "Bob",
            email: "bob@example.com",
            image: null,
            sessions: [],
          },
        },
        {
          userId: THIRD_USER_ID,
          user: {
            id: THIRD_USER_ID,
            name: "Carol",
            email: "carol@example.com",
            image: null,
            sessions: [],
          },
        },
      ],
    });
    roomFindFirstMock.mockResolvedValueOnce(null);
    roomCreateMock.mockResolvedValueOnce(created);
    userFindManyMock.mockResolvedValue([
      { id: OTHER_USER_ID, name: "Bob", email: "bob@example.com" },
      { id: THIRD_USER_ID, name: "Carol", email: "carol@example.com" },
    ]);

    const app = createApp(userAuthContext);
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "direct",
        memberUserIds: [OTHER_USER_ID, THIRD_USER_ID],
        coworkerIds: [],
      }),
    });

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.data.kind).toBe("direct");
    expect(body.data.directKey).toBe(GROUP_DIRECT_KEY);
    expect(body.data.directKey.startsWith("direct:v2:")).toBe(true);
    expect(
      body.data.userMembers.map((m: { id: string }) => m.id).sort(),
    ).toEqual([USER_ID, OTHER_USER_ID, THIRD_USER_ID].sort());
    expect(roomCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          organizationId: null,
          kind: "direct",
          slug: null,
          directKey: GROUP_DIRECT_KEY,
          userMembers: {
            create: expect.arrayContaining([
              { userId: USER_ID },
              { userId: OTHER_USER_ID },
              { userId: THIRD_USER_ID },
            ]),
          },
        }),
      }),
    );
  });

  it("returns the same group direct room for the same member set with 200", async () => {
    const existing = directRoom({
      name: "Bob, Carol",
      directKey: GROUP_DIRECT_KEY,
      userMembers: [
        {
          userId: USER_ID,
          user: {
            id: USER_ID,
            name: "Ada",
            email: "ada@example.com",
            image: null,
            sessions: [],
          },
        },
        {
          userId: OTHER_USER_ID,
          user: {
            id: OTHER_USER_ID,
            name: "Bob",
            email: "bob@example.com",
            image: null,
            sessions: [],
          },
        },
        {
          userId: THIRD_USER_ID,
          user: {
            id: THIRD_USER_ID,
            name: "Carol",
            email: "carol@example.com",
            image: null,
            sessions: [],
          },
        },
      ],
    });
    roomFindFirstMock.mockResolvedValueOnce(null);
    roomCreateMock.mockResolvedValueOnce(existing);

    userFindManyMock.mockResolvedValue([
      { id: OTHER_USER_ID, name: "Bob", email: "bob@example.com" },
      { id: THIRD_USER_ID, name: "Carol", email: "carol@example.com" },
    ]);

    const app = createApp(userAuthContext);
    const createResponse = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "direct",
        memberUserIds: [OTHER_USER_ID, THIRD_USER_ID],
      }),
    });
    expect(createResponse.status).toBe(201);

    roomFindFirstMock.mockResolvedValueOnce(existing);

    const getResponse = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "direct",
        memberUserIds: [THIRD_USER_ID, OTHER_USER_ID],
      }),
    });

    expect(getResponse.status).toBe(200);
    const getBody = await getResponse.json();
    expect(getBody.data.id).toBe(ROOM_ID);
    expect(getBody.data.directKey).toBe(GROUP_DIRECT_KEY);
    expect(roomCreateMock).toHaveBeenCalledTimes(1);
    expect(roomFindFirstMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          organizationId: null,
          directKey: GROUP_DIRECT_KEY,
        }),
      }),
    );
  });

  it("uses an order-independent directKey for multi-human group directs", async () => {
    const created = directRoom({
      name: "Bob, Carol",
      directKey: GROUP_DIRECT_KEY,
      userMembers: [
        {
          userId: USER_ID,
          user: {
            id: USER_ID,
            name: "Ada",
            email: "ada@example.com",
            image: null,
            sessions: [],
          },
        },
        {
          userId: OTHER_USER_ID,
          user: {
            id: OTHER_USER_ID,
            name: "Bob",
            email: "bob@example.com",
            image: null,
            sessions: [],
          },
        },
        {
          userId: THIRD_USER_ID,
          user: {
            id: THIRD_USER_ID,
            name: "Carol",
            email: "carol@example.com",
            image: null,
            sessions: [],
          },
        },
      ],
    });
    roomFindFirstMock.mockResolvedValueOnce(null);
    roomCreateMock.mockResolvedValueOnce(created);
    userFindManyMock.mockResolvedValue([
      { id: THIRD_USER_ID, name: "Carol", email: "carol@example.com" },
      { id: OTHER_USER_ID, name: "Bob", email: "bob@example.com" },
    ]);

    const app = createApp(userAuthContext);
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "direct",
        memberUserIds: [THIRD_USER_ID, OTHER_USER_ID],
      }),
    });

    expect(response.status).toBe(201);
    expect(roomCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          directKey: GROUP_DIRECT_KEY,
        }),
      }),
    );
  });

  it("creates a group Direct from the personal workspace with people from different Organizations", async () => {
    roomFindFirstMock.mockResolvedValue(null);
    roomCreateMock.mockResolvedValueOnce(
      directRoom({ organizationId: null, directKey: GROUP_DIRECT_KEY }),
    );
    memberFindManyMock.mockResolvedValue([]);

    const app = createApp({ ...userAuthContext, organizationId: null });
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "direct",
        memberUserIds: [OTHER_USER_ID, THIRD_USER_ID],
      }),
    });

    expect(response.status).toBe(201);
    expect(roomCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          organizationId: null,
          directKey: GROUP_DIRECT_KEY,
        }),
      }),
    );
  });

  it("refuses a group Direct when one person shares nothing with the requester", async () => {
    roomFindFirstMock.mockResolvedValue(null);
    reachableUserIds = new Set([OTHER_USER_ID]);

    const app = createApp(userAuthContext);
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "direct",
        memberUserIds: [OTHER_USER_ID, THIRD_USER_ID],
      }),
    });

    expect(response.status).toBe(400);
    expect(await response.text()).toBe(NOTHING_SHARED_MESSAGE);
    expect(roomCreateMock).not.toHaveBeenCalled();
  });

  it("rejects human plus coworker direct targets with 400", async () => {
    const app = createApp(userAuthContext);
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "direct",
        memberUserIds: [OTHER_USER_ID],
        coworkerIds: ["cow_123"],
      }),
    });

    expect(response.status).toBe(400);
    expect(await response.text()).toBe(
      "Direct messages cannot mix humans, coworkers, and personal assistants.",
    );
    expect(roomCreateMock).not.toHaveBeenCalled();
  });

  it("rejects multi-coworker direct targets with 400", async () => {
    const app = createApp(userAuthContext);
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "direct",
        coworkerIds: ["cow_123", "cow_456"],
      }),
    });

    expect(response.status).toBe(400);
    expect(await response.text()).toBe(
      "Direct messages support one coworker only.",
    );
    expect(roomCreateMock).not.toHaveBeenCalled();
  });

  it.each([ORG_ID, "org_other", null])(
    "creates a Self Direct without a personal workspace in context %s",
    async (organizationId) => {
      workspaceFindUniqueMock.mockResolvedValue(null);
      const self = channelRoom({
        kind: "direct",
        slug: null,
        organizationId: null,
        directKey: `direct:self:${USER_ID}`,
        groupName: null,
        discoverability: null,
      });
      roomCreateMock.mockResolvedValue(self);
      userFindManyMock.mockResolvedValue([
        { id: USER_ID, name: "Ada", email: "ada@example.com" },
      ]);
      const app = createApp({ ...userAuthContext, organizationId });
      const response = await app.request("/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "direct", memberUserIds: [USER_ID] }),
      });

      expect(response.status).toBe(201);
      expect((await response.json()).data).toMatchObject({
        id: ROOM_ID,
        organizationId: null,
        isSelfDirect: true,
        userMembers: [{ id: USER_ID }],
        coworkerMembers: [],
        sokoBotMembers: [],
      });
      expect(roomCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            organizationId: null,
            directKey: `direct:self:${USER_ID}`,
            userMembers: { create: [{ userId: USER_ID }] },
            readStates: { create: [{ userId: USER_ID }] },
          }),
        }),
      );
    },
  );

  it.each([
    { memberUserIds: [USER_ID, OTHER_USER_ID] },
    { memberUserIds: [USER_ID], coworkerIds: [COWORKER_ID] },
    { memberUserIds: [USER_ID], sokoBotIds: [SOKO_BOT_ID] },
    { memberUserIds: [USER_ID, USER_ID] },
  ])("rejects mixing self with other Direct targets: %j", async (targets) => {
    const response = await createApp(userAuthContext).request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "direct", ...targets }),
    });
    expect(response.status).toBe(400);
    expect(roomCreateMock).not.toHaveBeenCalled();
  });

  it("re-reads and returns 200 when a directKey unique race wins", async () => {
    const existing = directRoom({ organizationId: null });
    roomFindFirstMock
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(existing);
    roomCreateMock.mockRejectedValue({
      code: "P2002",
      meta: { target: ["directKey"] },
    });

    const app = createApp(userAuthContext);
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "direct",
        memberUserIds: [OTHER_USER_ID],
      }),
    });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data.id).toBe(ROOM_ID);
    expect(roomFindFirstMock).toHaveBeenCalledTimes(2);
    expect(roomFindFirstMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          organizationId: null,
          directKey: DIRECT_KEY,
        }),
      }),
    );
  });

  describe("coworker actor", () => {
    it("creates an org-scoped coworker 1:1 with the target as createdByUserId when context user differs", async () => {
      const created = coworkerDirectRoom();
      roomFindFirstMock.mockResolvedValueOnce(null);
      roomCreateMock.mockResolvedValueOnce(created);
      coworkerFindManyMock.mockResolvedValue([
        { id: COWORKER_ID, baseURL: "https://chat.example.com" },
      ]);
      userFindManyMock.mockResolvedValue([
        { id: OTHER_USER_ID, name: "Bob", email: "bob@example.com" },
      ]);

      const app = createApp(coworkerAuthContext);
      const response = await app.request("/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "direct",
          memberUserIds: [OTHER_USER_ID],
        }),
      });

      expect(response.status).toBe(201);
      const body = await response.json();
      expect(body.data.kind).toBe("direct");
      expect(body.data.directKey).toBe(COWORKER_DIRECT_KEY);
      expect(body.data.createdByUserId).toBe(OTHER_USER_ID);
      expect(roomCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            organizationId: ORG_ID,
            createdByUserId: OTHER_USER_ID,
            kind: "direct",
            directKey: COWORKER_DIRECT_KEY,
            userMembers: {
              create: [{ userId: OTHER_USER_ID }],
            },
            coworkerMembers: {
              create: [{ coworkerId: COWORKER_ID }],
            },
          }),
        }),
      );
    });

    it("does not return the target human's sidebar flags", async () => {
      const created = coworkerDirectRoom();
      roomFindFirstMock.mockResolvedValueOnce(null);
      roomCreateMock.mockResolvedValueOnce(created);
      coworkerFindManyMock.mockResolvedValue([
        { id: COWORKER_ID, baseURL: "https://chat.example.com" },
      ]);
      membershipFindManyMock.mockResolvedValue([
        {
          roomId: ROOM_ID,
          starredAt: new Date("2025-01-01T00:00:00.000Z"),
          mutedAt: new Date("2025-01-02T00:00:00.000Z"),
        },
      ]);

      const app = createApp(coworkerAuthContext);
      const response = await app.request("/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "direct",
          memberUserIds: [OTHER_USER_ID],
        }),
      });

      expect(response.status).toBe(201);
      const body = await response.json();
      expect(body.data.starredAt).toBeNull();
      expect(body.data.mutedAt).toBeNull();
      expect(body.data.markedUnread).toBe(false);
    });

    it("returns the existing coworker 1:1 for the same pair", async () => {
      const existing = coworkerDirectRoom();
      roomFindFirstMock.mockResolvedValueOnce(existing);
      coworkerFindManyMock.mockResolvedValue([
        { id: COWORKER_ID, baseURL: "https://chat.example.com" },
      ]);

      const app = createApp(coworkerAuthContext);
      const response = await app.request("/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "direct",
          memberUserIds: [OTHER_USER_ID],
        }),
      });

      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.data.id).toBe(ROOM_ID);
      expect(roomCreateMock).not.toHaveBeenCalled();
    });

    it("unarchives a stale coworker 1:1 with the same directKey", async () => {
      const archived = coworkerDirectRoom({
        archivedAt: new Date("2025-06-01T00:00:00.000Z"),
      });
      const restored = coworkerDirectRoom({ archivedAt: null });
      roomFindFirstMock.mockResolvedValueOnce(archived);
      roomUpdateMock.mockResolvedValueOnce(restored);
      coworkerFindManyMock.mockResolvedValue([
        { id: COWORKER_ID, baseURL: "https://chat.example.com" },
      ]);

      const app = createApp(coworkerAuthContext);
      const response = await app.request("/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "direct",
          memberUserIds: [OTHER_USER_ID],
        }),
      });

      expect(response.status).toBe(200);
      expect(roomUpdateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: ROOM_ID },
          data: { archivedAt: null },
        }),
      );
      expect(roomCreateMock).not.toHaveBeenCalled();
    });

    it("rejects channel create with 403", async () => {
      const app = createApp(coworkerAuthContext);
      const response = await app.request("/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "channel",
          name: "Launch Room",
          slug: "launch-room",
        }),
      });

      expect(response.status).toBe(403);
      expect(await response.text()).toBe(
        "Coworker API keys cannot create channels",
      );
      expect(roomCreateMock).not.toHaveBeenCalled();
    });

    it("rejects personal originate when no organization context with 400", async () => {
      const app = createApp({
        ...coworkerAuthContext,
        context: { userId: USER_ID, organizationId: null },
      });
      const response = await app.request("/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "direct",
          memberUserIds: [OTHER_USER_ID],
        }),
      });

      expect(response.status).toBe(400);
      expect(await response.text()).toBe(
        "Switch to an organization to message a teammate.",
      );
      expect(roomCreateMock).not.toHaveBeenCalled();
    });

    it("rejects coworkerIds in the body with 400", async () => {
      const app = createApp(coworkerAuthContext);
      const response = await app.request("/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "direct",
          memberUserIds: [OTHER_USER_ID],
          coworkerIds: [COWORKER_ID],
        }),
      });

      expect(response.status).toBe(400);
      expect(await response.text()).toBe(
        "Coworker API keys cannot include coworkerIds",
      );
      expect(roomCreateMock).not.toHaveBeenCalled();
    });

    it("rejects omitted memberUserIds with 400", async () => {
      const app = createApp(coworkerAuthContext);
      const response = await app.request("/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "direct",
        }),
      });

      expect(response.status).toBe(400);
      expect(await response.text()).toBe("Choose a direct message target");
      expect(roomCreateMock).not.toHaveBeenCalled();
    });

    it("rejects more than one memberUserId with 400", async () => {
      const app = createApp(coworkerAuthContext);
      const response = await app.request("/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "direct",
          memberUserIds: [OTHER_USER_ID, THIRD_USER_ID],
        }),
      });

      expect(response.status).toBe(400);
      expect(await response.text()).toBe("Choose a direct message target");
      expect(roomCreateMock).not.toHaveBeenCalled();
    });

    it("unarchives on directKey unique-retry when the winner is archived", async () => {
      const archived = coworkerDirectRoom({
        archivedAt: new Date("2025-06-01T00:00:00.000Z"),
      });
      const restored = coworkerDirectRoom({ archivedAt: null });
      roomFindFirstMock
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(archived);
      roomCreateMock.mockRejectedValue({
        code: "P2002",
        meta: { target: ["organizationId", "directKey"] },
      });
      roomUpdateMock.mockResolvedValueOnce(restored);
      coworkerFindManyMock.mockResolvedValue([
        { id: COWORKER_ID, baseURL: "https://chat.example.com" },
      ]);

      const app = createApp(coworkerAuthContext);
      const response = await app.request("/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "direct",
          memberUserIds: [OTHER_USER_ID],
        }),
      });

      expect(response.status).toBe(200);
      expect(roomUpdateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: ROOM_ID },
          data: { archivedAt: null },
        }),
      );
      expect(roomCreateMock).toHaveBeenCalled();
    });

    it("rejects a coworker that is not usable in the workspace with 400", async () => {
      coworkerFindManyMock.mockResolvedValue([]);

      const app = createApp(coworkerAuthContext);
      const response = await app.request("/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "direct",
          memberUserIds: [OTHER_USER_ID],
        }),
      });

      expect(response.status).toBe(400);
      expect(await response.text()).toBe(
        "Room AI coworkers must be active chat coworkers",
      );
      expect(roomCreateMock).not.toHaveBeenCalled();
    });

    it("rejects a target who is not an organization member with 400", async () => {
      coworkerFindManyMock.mockResolvedValue([
        { id: COWORKER_ID, baseURL: "https://chat.example.com" },
      ]);
      memberFindUniqueMock.mockResolvedValue(null);
      memberFindManyMock.mockResolvedValue([]);

      const app = createApp(coworkerAuthContext);
      const response = await app.request("/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "direct",
          memberUserIds: [OTHER_USER_ID],
        }),
      });

      expect(response.status).toBe(400);
      expect(await response.text()).toBe(
        "Room human members must belong to the organization",
      );
      expect(roomCreateMock).not.toHaveBeenCalled();
    });
  });

  it("creates a personal soko bot direct without an active organization", async () => {
    const created = channelRoom({
      organizationId: null,
      name: "Soko Bot",
      slug: null,
      kind: "direct",
      directKey: SOKO_BOT_DIRECT_KEY,
      groupName: null,
      discoverability: null,
      userMembers: [
        {
          userId: USER_ID,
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
      sokoBotMembers: [
        {
          sokoBot: {
            id: SOKO_BOT_ID,
            name: "Soko Bot",
            avatarImageUrl: null,
            avatarSeed: "orb:user_123",
            avatarCode: null,
            sharedRoomId: null,
            userId: USER_ID,
            user: { name: "Ada" },
          },
        },
      ],
    });
    roomFindFirstMock.mockResolvedValueOnce(null);
    roomCreateMock.mockResolvedValueOnce(created);
    sokoBotFindManyMock.mockResolvedValue([
      {
        id: SOKO_BOT_ID,
        userId: USER_ID,
        name: "Soko Bot",
        user: { name: "Ada" },
      },
    ]);

    const app = createApp({
      ...userAuthContext,
      organizationId: null,
    });
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "direct",
        sokoBotIds: [SOKO_BOT_ID],
      }),
    });

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.data.kind).toBe("direct");
    expect(body.data.sokoBotMembers).toEqual([
      expect.objectContaining({
        id: SOKO_BOT_ID,
        name: "Soko Bot",
      }),
    ]);
    expect(body.data.coworkerMembers).toEqual([]);
    expect(userFindManyMock).not.toHaveBeenCalled();
    expect(coworkerFindManyMock).not.toHaveBeenCalled();
    expect(roomCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          kind: "direct",
          directKey: SOKO_BOT_DIRECT_KEY,
          sokoBotMembers: {
            create: [{ sokoBotId: SOKO_BOT_ID }],
          },
        }),
      }),
    );
  });

  it("opens a direct chat with a colleague's assistant in an organization", async () => {
    sokoBotFindManyMock.mockResolvedValue([
      { id: SOKO_BOT_ID, userId: OTHER_USER_ID, name: "Soko Bot" },
    ]);
    roomFindFirstMock.mockResolvedValueOnce(null);
    roomCreateMock.mockResolvedValueOnce(
      channelRoom({
        name: "Soko Bot",
        slug: null,
        kind: "direct",
        groupName: null,
        discoverability: null,
        coworkerMembers: [],
        sokoBotMembers: [],
      }),
    );

    const response = await createApp(userAuthContext).request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "direct", sokoBotIds: [SOKO_BOT_ID] }),
    });

    expect(response.status).toBe(201);
    expect(roomCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          sokoBotMembers: { create: [{ sokoBotId: SOKO_BOT_ID }] },
        }),
      }),
    );
  });

  it.each([
    ["project", "project_1"],
    ["workspace", null],
  ] as const)(
    "refuses a direct chat with a shared %s Soko Bot",
    async (_scope, projectId) => {
      sokoBotFindManyMock.mockResolvedValue([
        {
          id: SOKO_BOT_ID,
          userId: null,
          projectId,
          name: "Team Bot",
          workspace: { organizationId: "org_1" },
        },
      ]);
      roomFindFirstMock.mockResolvedValueOnce(null);

      const response = await createApp(userAuthContext).request("/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "direct", sokoBotIds: [SOKO_BOT_ID] }),
      });

      expect(response.status).toBe(400);
      expect(await response.text()).toContain(
        "A shared Soko Bot has no direct messages",
      );
      expect(roomCreateMock).not.toHaveBeenCalled();
    },
  );

  it("rejects adding someone else's personal assistant with 403", async () => {
    sokoBotFindManyMock.mockResolvedValue([
      { id: SOKO_BOT_ID, userId: OTHER_USER_ID, name: "Soko Bot" },
    ]);

    const app = createApp({
      ...userAuthContext,
      organizationId: null,
    });
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "direct",
        sokoBotIds: [SOKO_BOT_ID],
      }),
    });

    expect(response.status).toBe(403);
    expect(await response.text()).toContain(
      "Only the owner can add this personal assistant",
    );
    expect(roomCreateMock).not.toHaveBeenCalled();
  });

  it("restores soko bot membership when reopening an existing owner direct", async () => {
    const existing = channelRoom({
      organizationId: null,
      name: "Soko Bot",
      slug: null,
      kind: "direct",
      directKey: SOKO_BOT_DIRECT_KEY,
      groupName: null,
      discoverability: null,
      userMembers: [
        {
          userId: USER_ID,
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
    });
    const restored = {
      ...existing,
      sokoBotMembers: [
        {
          sokoBot: {
            id: SOKO_BOT_ID,
            name: "Soko Bot",
            avatarImageUrl: null,
            avatarSeed: "orb:user_123",
            avatarCode: null,
            sharedRoomId: null,
            userId: USER_ID,
            user: { name: "Ada" },
          },
        },
      ],
    };
    roomFindFirstMock
      .mockResolvedValueOnce(existing)
      .mockResolvedValueOnce(restored);
    sokoBotFindManyMock.mockResolvedValue([
      {
        id: SOKO_BOT_ID,
        userId: USER_ID,
        name: "Soko Bot",
        user: { name: "Ada" },
      },
    ]);
    sokoBotMemberCreateManyMock.mockResolvedValue({ count: 1 });

    const app = createApp({
      ...userAuthContext,
      organizationId: null,
    });
    const response = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "direct",
        sokoBotIds: [SOKO_BOT_ID],
      }),
    });

    expect(response.status).toBe(200);
    expect(sokoBotMemberCreateManyMock).toHaveBeenCalledWith({
      data: [{ roomId: ROOM_ID, sokoBotId: SOKO_BOT_ID }],
      skipDuplicates: true,
    });
    expect(roomCreateMock).not.toHaveBeenCalled();
    const body = await response.json();
    expect(body.data.sokoBotMembers).toEqual([
      expect.objectContaining({
        id: SOKO_BOT_ID,
        name: "Soko Bot",
      }),
    ]);
  });
});
