import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BUZZ_BRIDGE_REPLAY_HEADER,
  bridgeReplayToken,
} from "@/lib/buzz/bridge-replay";
import { coreEvlogMiddleware } from "@/lib/evlog";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthVariables } from "@/middleware/auth";
import {
  expectBackgroundProbe,
  probeBackgroundFailure,
} from "@/test/background-probe";

import mountPatchChatRoomMessage from "./patch";

vi.mock("@/config/env", async (importActual) => ({
  ...(await importActual<typeof import("@/config/env")>()),
  getEnv: () => ({ BUZZ_KEY_ENCRYPTION_SECRET: "s".repeat(32) }),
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
  messageUpdateMock,
  prismaTransactionMock,
  waitUntilMock,
  scheduleUnfurlsMock,
} = vi.hoisted(() => ({
  roomFindFirstMock: vi.fn(),
  organizationFindUniqueMock: vi.fn(),
  memberFindUniqueMock: vi.fn(),
  messageFindFirstMock: vi.fn(),
  messageUpdateMock: vi.fn(),
  prismaTransactionMock: vi.fn(),
  waitUntilMock: vi.fn(),
  scheduleUnfurlsMock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    chatRoomMessage: { groupBy: vi.fn().mockResolvedValue([]) },
    $transaction: prismaTransactionMock,
  },
}));

vi.mock("@vercel/functions", () => ({
  waitUntil: waitUntilMock,
}));

vi.mock("@/services/chat-room-message-unfurl.service", () => ({
  scheduleChatRoomMessageUnfurls: scheduleUnfurlsMock,
}));

const { requeueSignalMock } = vi.hoisted(() => ({
  requeueSignalMock: vi.fn(),
}));
vi.mock("@/services/chat-message-signals.service", () => ({
  // A promise, as waitUntil is handed one; resetting mocks keeps it so.
  requeueEditedChatMessageSignal: async (messageId: string) => {
    requeueSignalMock(messageId);
  },
}));

vi.mock("@/helpers/chat-room-message-realtime", () => ({
  publishChatRoomMessageRealtime: vi.fn().mockResolvedValue(undefined),
}));

const { rewriteChatNotificationPreviewsMock } = vi.hoisted(() => ({
  rewriteChatNotificationPreviewsMock: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/helpers/chat-notification-fanout", () => ({
  rewriteChatNotificationPreviews: rewriteChatNotificationPreviewsMock,
}));

const ROOM_ID = "550e8400-e29b-41d4-a716-446655440000";
const MESSAGE_ID = "550e8400-e29b-41d4-a716-446655440001";
const USER_ID = "user_123";
const OTHER_USER_ID = "user_456";

const buzzLinkCountMock = vi.fn().mockResolvedValue(0);
const tx = {
  buzzMessageLink: { count: buzzLinkCountMock },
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
    groupBy: vi.fn().mockResolvedValue([]),
    findFirst: messageFindFirstMock,
    update: messageUpdateMock,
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

  mountPatchChatRoomMessage(app);
  return app;
}

const userAuthContext: AuthVariables["authContext"] = {
  actor: "user",
  userId: USER_ID,
  organizationId: "org_1",
  role: "user",
};

const coworkerAuthContext: AuthVariables["authContext"] = {
  actor: "coworker",
  coworkerId: "coworker_1",
  vendorId: "vendor_1",
};

const mappedMessage = {
  id: MESSAGE_ID,
  roomId: ROOM_ID,
  parentMessageId: null,
  content: "hello",
  createdAt: new Date("2026-07-01T12:00:00.000Z"),
  editedAt: null,
  senderUserId: USER_ID,
  senderCoworkerId: null,
  metadata: null,
  clientMessageId: null,
  responsesApiResponseId: null,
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
  pins: [],
  replies: [],
};

async function patchMessage(
  body: unknown,
  auth = userAuthContext,
  headers: Record<string, string> = {},
) {
  const app = createApp(auth);
  return app.request(`/${ROOM_ID}/messages/${MESSAGE_ID}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

describe("PATCH /chats/rooms/:id/messages/:messageId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    buzzLinkCountMock.mockResolvedValue(0);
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
    messageFindFirstMock.mockResolvedValue(mappedMessage);
    messageUpdateMock.mockResolvedValue({
      ...mappedMessage,
      content: "hello fixed",
      editedAt: new Date("2026-07-01T12:05:00.000Z"),
    });
    scheduleUnfurlsMock.mockResolvedValue({
      messageId: MESSAGE_ID,
      attempted: 0,
      persisted: 0,
    });
    waitUntilMock.mockImplementation(() => {});
  });

  it.each([
    { target: "scheduleChatRoomMessageUnfurls", mock: scheduleUnfurlsMock },
    { target: "requeueEditedChatMessageSignal", mock: requeueSignalMock },
  ])(
    "runs an edit's $target as background work, off the request's event",
    async ({ target, mock }) => {
      expectBackgroundProbe(target);
      // Shared code behind it calls `recordCoreError`, which would otherwise
      // find this request still live.
      mock.mockImplementationOnce(async () => probeBackgroundFailure(target));

      const response = await createApp(userAuthContext, {
        evlog: true,
      }).request(`/${ROOM_ID}/messages/${MESSAGE_ID}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "hello fixed" }),
      });

      expect(response.status).toBe(200);
    },
  );

  it("updates content and sets editedAt when content changes", async () => {
    const response = await patchMessage({ content: "hello fixed" });

    expect(response.status).toBe(200);
    expect(messageUpdateMock).toHaveBeenCalledWith({
      where: { id: MESSAGE_ID },
      data: {
        content: "hello fixed",
        editedAt: expect.any(Date),
      },
      include: expect.any(Object),
    });

    const body = await response.json();
    expect(body.data.content).toBe("hello fixed");
    expect(body.data.editedAt).toBe("2026-07-01T12:05:00.000Z");
    // An edit does not compute the viewer's unread replies; claiming 0 would
    // untint the reply bar of the message being edited.
    expect(body.data).not.toHaveProperty("threadUnreadReplyCount");
    expect(scheduleUnfurlsMock).toHaveBeenCalledWith(MESSAGE_ID);
    // New words get a new read from Jev.
    expect(requeueSignalMock).toHaveBeenCalledWith(MESSAGE_ID);
    expect(waitUntilMock).toHaveBeenCalledTimes(2);
  });

  /**
   * The notifications for this message carry what it used to say, and the
   * reader can still read them. An edit brings that copy up to date.
   */
  it("puts what the message now says on its notifications", async () => {
    await patchMessage({ content: "hello fixed" });

    expect(rewriteChatNotificationPreviewsMock).toHaveBeenCalledWith({
      roomId: ROOM_ID,
      messageId: MESSAGE_ID,
    });
  });

  /**
   * A uuid is matched without case by the message's own column and with case
   * by the notification's, which stores it as text.
   */
  it("names the message by the ids on its row, not the ones in the path", async () => {
    const response = await createApp(userAuthContext).request(
      `/${ROOM_ID.toUpperCase()}/messages/${MESSAGE_ID.toUpperCase()}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "hello fixed" }),
      },
    );

    expect(response.status).toBe(200);
    expect(rewriteChatNotificationPreviewsMock).toHaveBeenCalledWith({
      roomId: ROOM_ID,
      messageId: MESSAGE_ID,
    });
  });

  /**
   * The reader is answered once the copy is up to date. Answering first would
   * send them back to a list that still carries what the message used to say.
   */
  it("answers only once the rewrite has run", async () => {
    const order: string[] = [];
    rewriteChatNotificationPreviewsMock.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      order.push("rewrite");
    });

    await patchMessage({ content: "hello fixed" });
    order.push("answer");

    expect(order).toEqual(["rewrite", "answer"]);
  });

  it("leaves the notifications alone when the content did not change", async () => {
    await patchMessage({ content: "hello" });

    expect(rewriteChatNotificationPreviewsMock).not.toHaveBeenCalled();
  });

  it("returns current DTO without bumping editedAt when content is unchanged", async () => {
    const response = await patchMessage({ content: "hello" });

    expect(response.status).toBe(200);
    expect(messageUpdateMock).not.toHaveBeenCalled();

    const body = await response.json();
    expect(body.data.content).toBe("hello");
    expect(body.data.editedAt).toBeNull();
    expect(scheduleUnfurlsMock).not.toHaveBeenCalled();
    expect(waitUntilMock).not.toHaveBeenCalled();
  });

  it("trims content before comparing and updating", async () => {
    const response = await patchMessage({ content: "  hello fixed  " });

    expect(response.status).toBe(200);
    expect(messageUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ content: "hello fixed" }),
      }),
    );
  });

  it("returns 422 for empty content", async () => {
    const response = await patchMessage({ content: "   " });

    expect(response.status).toBe(422);
    expect(messageFindFirstMock).not.toHaveBeenCalled();
  });

  it("lets a coworker edit only its own messages", async () => {
    const own = {
      ...mappedMessage,
      senderUserId: null,
      senderCoworkerId: "coworker_1",
      senderUser: null,
      senderCoworker: {
        id: "coworker_1",
        name: "Elena",
        slug: "elena",
        caption: null,
        image: null,
      },
    };
    messageFindFirstMock.mockResolvedValue(mappedMessage);
    const someoneElses = await patchMessage(
      { content: "hello fixed" },
      coworkerAuthContext,
    );
    expect(someoneElses.status).toBe(403);
    expect(messageUpdateMock).not.toHaveBeenCalled();
    expect(roomFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          coworkerMembers: { some: { coworkerId: "coworker_1" } },
        }),
      }),
    );

    messageFindFirstMock.mockResolvedValue(own);
    messageUpdateMock.mockResolvedValue({ ...own, content: "hello fixed" });
    const ownEdit = await patchMessage(
      { content: "hello fixed" },
      coworkerAuthContext,
    );
    expect(ownEdit.status).toBe(200);
    expect(messageUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ content: "hello fixed" }),
      }),
    );
  });

  it("returns 403 when the caller is not the message author", async () => {
    messageFindFirstMock.mockResolvedValue({
      ...mappedMessage,
      senderUserId: OTHER_USER_ID,
      senderUser: {
        id: OTHER_USER_ID,
        name: "Bob",
        email: "bob@example.com",
        image: null,
        sessions: [],
      },
    });

    const response = await patchMessage({ content: "hello fixed" });

    expect(response.status).toBe(403);
    expect(messageUpdateMock).not.toHaveBeenCalled();
  });

  it("returns 403 when the message was sent by a coworker", async () => {
    messageFindFirstMock.mockResolvedValue({
      ...mappedMessage,
      senderUserId: null,
      senderCoworkerId: "coworker_1",
      senderUser: null,
      senderCoworker: {
        id: "coworker_1",
        name: "Elena",
        slug: "elena",
        caption: null,
        image: null,
      },
    });

    const response = await patchMessage({ content: "hello fixed" });

    expect(response.status).toBe(403);
    expect(messageUpdateMock).not.toHaveBeenCalled();
  });

  it("refuses an edit from the app to a message written in the Buzz app, and lets the bridge replay one", async () => {
    buzzLinkCountMock.mockResolvedValue(1);
    const fromApp = await patchMessage({ content: "hello fixed" });
    expect(fromApp.status).toBe(403);
    expect(await fromApp.text()).toContain(
      "You wrote this message in the Buzz app. Edit it there.",
    );
    expect(messageUpdateMock).not.toHaveBeenCalled();

    // An ordinary API key is refused like the app.
    const fromKey = await patchMessage(
      { content: "hello fixed" },
      { ...userAuthContext, authenticationMethod: "api_key" },
    );
    expect(fromKey.status).toBe(403);
    const fromBridge = await patchMessage(
      { content: "hello fixed" },
      { ...userAuthContext, authenticationMethod: "api_key" },
      { [BUZZ_BRIDGE_REPLAY_HEADER]: bridgeReplayToken(USER_ID) ?? "" },
    );
    expect(fromBridge.status).toBe(200);
  });

  it("returns 403 when the message is soft-deleted", async () => {
    messageFindFirstMock.mockResolvedValue({
      ...mappedMessage,
      content: "",
      deletedAt: new Date("2026-08-02T00:00:00.000Z"),
      metadata: null,
    });

    const response = await patchMessage({ content: "hello resurrected" });

    expect(response.status).toBe(403);
    expect(messageUpdateMock).not.toHaveBeenCalled();
  });

  it("returns 404 when the message is missing from the room", async () => {
    messageFindFirstMock.mockResolvedValue(null);

    const response = await patchMessage({ content: "hello fixed" });

    expect(response.status).toBe(404);
    expect(messageUpdateMock).not.toHaveBeenCalled();
  });

  it("returns 404 when the caller lacks room write access", async () => {
    roomFindFirstMock.mockResolvedValue(null);

    const response = await patchMessage({ content: "hello fixed" });

    expect(response.status).toBe(404);
    expect(messageFindFirstMock).not.toHaveBeenCalled();
  });

  it("does not touch room.updatedAt on edit", async () => {
    const response = await patchMessage({ content: "hello fixed" });

    expect(response.status).toBe(200);
    expect(tx).not.toHaveProperty("chatRoom.update");
    expect(Object.keys(tx.chatRoom).every((key) => key === "findFirst")).toBe(
      true,
    );
  });
});
