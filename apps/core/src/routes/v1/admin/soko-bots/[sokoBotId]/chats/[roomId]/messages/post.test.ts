import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler.js";
import { OpenAPIHonoWithAuth } from "@/lib/hono.js";
import type { AuthenticationContext } from "@/middleware/auth";
import { requireAdminAuthContext } from "@/middleware/auth";

const BOT_ID = "11111111-1111-4111-8111-111111111111";
const ROOM_ID = "22222222-2222-4222-8222-222222222222";
const FILE_ID = "33333333-3333-4333-8333-333333333333";
const MESSAGE_ID = "44444444-4444-4444-8444-444444444444";

const { authContextState, db, tx, resolveReference, publish, notify } =
  vi.hoisted(() => {
    const tx = {
      chatRoomMessage: { upsert: vi.fn() },
      chatRoom: { update: vi.fn() },
      sokoBotAdminAction: { create: vi.fn() },
    };
    return {
      authContextState: { current: {} as AuthenticationContext },
      tx,
      db: {
        sokoBot: { findFirst: vi.fn() },
        chatRoom: { findFirst: vi.fn() },
        chatRoomMessage: {
          findUnique: vi.fn(),
          findUniqueOrThrow: vi.fn(),
        },
        $transaction: vi.fn(async (run: (client: typeof tx) => unknown) =>
          run(tx),
        ),
      },
      resolveReference: vi.fn(),
      publish: vi.fn(),
      notify: vi.fn(),
    };
  });

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  return {
    ...actual,
    authMiddleware: async (
      c: { set: (key: string, value: unknown) => void },
      next: () => Promise<unknown>,
    ) => {
      c.set("isAuthenticated", true);
      c.set("authContext", authContextState.current);
      return await next();
    },
  };
});
vi.mock("@/lib/db/prisma", () => ({ default: db }));
vi.mock("@/services/chat-result-preview.service", () => ({
  resolveChatResultReference: resolveReference,
  collectTurnResultSnapshots: vi.fn(),
}));
vi.mock("@/helpers/chat-room-message-realtime", () => ({
  publishChatRoomMessageRealtimeById: publish,
}));
vi.mock("@/helpers/chat-room-message-created-effects", () => ({
  invalidateChatRoomMessageReaders: vi.fn(),
}));
vi.mock("@/helpers/chat-human-mentions", () => ({
  persistChatHumanMentions: vi.fn(),
  emitChatMessageNotifications: notify,
}));
vi.mock("../../../../../../chats/rooms/helpers", () => ({
  chatRoomMessageInclude: {},
  mapChatRoomMessage: ({ id, content }: { id: string; content: string }) => ({
    id,
    content,
  }),
  withChatRoomReplyCounts: async (_db: unknown, messages: object[]) =>
    messages.map((message) => ({ ...message, threadReplyCount: 0 })),
}));
vi.mock("@/schemas/chat-room.schema", async () => {
  const { z } = await import("@hono/zod-openapi");
  return {
    chatRoomMessageSchema: z.object({ id: z.string(), content: z.string() }),
  };
});

const { default: mount } = await import("./post.js");

function createApp(role: string) {
  authContextState.current = {
    actor: "user",
    userId: "user_admin",
    organizationId: null,
    role,
  };
  const app = new OpenAPIHonoWithAuth();
  app.use(
    "*",
    createMiddleware(async (c, next) => {
      requireAdminAuthContext(c.var.authContext);
      await next();
    }),
  );
  app.onError(errorHandler);
  mount(app);
  return app;
}

const BODY = {
  operationId: "op-1",
  content: "Here is the better video.",
  fileId: FILE_ID,
  reason: "Turn failed during the outage",
};

function post(role = "admin", body: object = BODY) {
  return createApp(role).request(`/${BOT_ID}/chats/${ROOM_ID}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const SNAPSHOT = {
  workspaceId: "ws-1",
  reference: { kind: "file", id: FILE_ID },
  data: {
    id: "55555555-5555-4555-8555-555555555555",
    state: "available",
    kind: "file",
    title: "better.mp4",
  },
};

describe("admin post as Soko Bot", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.sokoBot.findFirst.mockResolvedValue({
      id: BOT_ID,
      userId: null,
      workspaceId: "ws-1",
      workspace: { organizationId: "org-1" },
    });
    db.chatRoom.findFirst.mockResolvedValue({
      id: ROOM_ID,
      userMembers: [{ userId: "member-1" }],
    });
    db.chatRoomMessage.findUnique.mockResolvedValue(null);
    db.chatRoomMessage.findUniqueOrThrow.mockResolvedValue({
      id: MESSAGE_ID,
      content: BODY.content,
    });
    tx.chatRoomMessage.upsert.mockResolvedValue({ id: MESSAGE_ID });
    resolveReference.mockResolvedValue(SNAPSHOT);
  });

  it("refuses non-admins before reading anything", async () => {
    const response = await post("user");
    expect(response.status).toBe(403);
    expect(db.sokoBot.findFirst).not.toHaveBeenCalled();
  });

  it("answers 404 for a bot that does not exist", async () => {
    db.sokoBot.findFirst.mockResolvedValue(null);
    expect((await post()).status).toBe(404);
    expect(tx.chatRoomMessage.upsert).not.toHaveBeenCalled();
  });

  it("answers 404 for a room outside the bot's organization or without the bot", async () => {
    db.chatRoom.findFirst.mockResolvedValue(null);
    expect((await post()).status).toBe(404);
    expect(db.chatRoom.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: ROOM_ID,
          archivedAt: null,
          organizationId: "org-1",
          sokoBotMembers: { some: { sokoBotId: BOT_ID } },
        },
      }),
    );
    expect(tx.chatRoomMessage.upsert).not.toHaveBeenCalled();
  });

  it("answers 404 for a file outside the bot's Drive", async () => {
    resolveReference.mockRejectedValue(
      new HTTPException(404, { message: "Result unavailable" }),
    );
    expect((await post()).status).toBe(404);
    expect(tx.chatRoomMessage.upsert).not.toHaveBeenCalled();
  });

  it("posts as the bot with the file's card, audits it, and announces it", async () => {
    const response = await post();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: {
        message: { id: MESSAGE_ID, content: BODY.content },
        replayed: false,
      },
    });
    expect(resolveReference).toHaveBeenCalledWith(
      expect.objectContaining({
        reference: { kind: "file", id: FILE_ID },
        actor: { userId: "member-1", workspaceId: "ws-1", kind: "soko_bot" },
      }),
    );
    expect(tx.chatRoomMessage.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          roomId_clientMessageId: {
            roomId: ROOM_ID,
            clientMessageId: "soko-bot:admin:op-1",
          },
        },
        create: {
          roomId: ROOM_ID,
          clientMessageId: "soko-bot:admin:op-1",
          senderSokoBotId: BOT_ID,
          content: BODY.content,
          metadata: { result_preview_snapshots: [SNAPSHOT] },
        },
      }),
    );
    expect(tx.sokoBotAdminAction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        operationId: `post-message:${BOT_ID}:${ROOM_ID}:op-1`,
        status: "SUCCEEDED",
        action: "POST_MESSAGE",
        operatorId: "user_admin",
        userId: "user_admin",
        targetId: MESSAGE_ID,
        after: { roomId: ROOM_ID, fileId: FILE_ID },
      }),
    });
    expect(publish).toHaveBeenCalledWith(MESSAGE_ID, "create");
    expect(notify).toHaveBeenCalledWith({
      messageId: MESSAGE_ID,
      mentionedUserIds: [],
    });
  });

  it("posts text alone without a card", async () => {
    const { fileId: _fileId, ...textOnly } = BODY;
    expect((await post("admin", textOnly)).status).toBe(200);
    expect(resolveReference).not.toHaveBeenCalled();
    expect(
      tx.chatRoomMessage.upsert.mock.calls[0]?.[0].create,
    ).not.toHaveProperty("metadata");
  });

  it("replays an operationId without posting again", async () => {
    db.chatRoomMessage.findUnique.mockResolvedValue({
      id: MESSAGE_ID,
      content: BODY.content,
    });
    const response = await post();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: { replayed: true, message: { id: MESSAGE_ID } },
    });
    expect(tx.chatRoomMessage.upsert).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it("fails the post, not the audit, when the audit row already exists", async () => {
    tx.sokoBotAdminAction.create.mockRejectedValueOnce(
      Object.assign(new Error("Unique constraint failed"), { code: "P2002" }),
    );
    expect((await post()).status).toBeGreaterThanOrEqual(400);
    // Rolled back with the transaction: nothing announced.
    expect(publish).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it("refuses an operationId reused for different content", async () => {
    db.chatRoomMessage.findUnique.mockResolvedValue({
      id: MESSAGE_ID,
      content: "Something else",
    });
    expect((await post()).status).toBe(409);
    expect(tx.chatRoomMessage.upsert).not.toHaveBeenCalled();
  });
});
