import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  turnFindUnique,
  mentionUpdateMany,
  messageUpdate,
  messageDelete,
  messageCreate,
  messageFindFirst,
  roomFindFirst,
  memberFindUnique,
  sokoBotFindFirst,
  roomUpdate,
  publish,
  messageUpsert,
  previewCalls,
} = vi.hoisted(() => ({
  messageUpsert: vi.fn(),
  previewCalls: vi.fn(),
  turnFindUnique: vi.fn(),
  mentionUpdateMany: vi.fn(),
  messageUpdate: vi.fn(),
  messageDelete: vi.fn(),
  messageCreate: vi.fn(),
  messageFindFirst: vi.fn(),
  roomFindFirst: vi.fn(),
  memberFindUnique: vi.fn(),
  sokoBotFindFirst: vi.fn(),
  roomUpdate: vi.fn(),
  publish: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    chatRoomUserMember: {
      findMany: chatRoomUserMemberFindManyMock,
      findUnique: memberFindUnique,
    },
    sokoBot: {
      findFirst: sokoBotFindFirst,
      findUnique: sokoBotFindUniqueMock,
    },
    sokoBotTurn: { findUnique: turnFindUnique },
    chatRoom: { findFirst: roomFindFirst },
    chatRoomMessage: {
      update: messageUpdate,
      updateMany: messageUpdate,
      findFirst: messageFindFirst,
      findUnique: chatRoomMessageFindUniqueMock,
      create: messageCreate,
    },
    $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) =>
      callback({
        $queryRaw: async () => [{ now: new Date("2026-09-07T10:01:00Z") }],
        sokoBotToolCall: { findMany: previewCalls },
        sokoBotTurn: { findUnique: turnFindUnique },
        chatRoomMention: { updateMany: mentionUpdateMany },
        chatRoomMessage: {
          findUnique: vi.fn().mockResolvedValue(null),
          update: messageUpdate,
          updateMany: messageUpdate,
          delete: messageDelete,
          create: messageCreate,
          upsert: messageUpsert,
        },
        chatRoom: { update: roomUpdate },
      }),
    ),
  },
}));
const { createOrGetDirectRoomMock } = vi.hoisted(() => ({
  createOrGetDirectRoomMock: vi.fn(),
}));
vi.mock("@/routes/v1/chats/rooms/helpers", () => ({
  createOrGetDirectRoom: createOrGetDirectRoomMock,
}));

const { holdsMention } = vi.hoisted(() => ({
  holdsMention: vi.fn(async () => true),
}));
vi.mock("@/services/chat-room-mention-state", () => ({
  holdsSokoBotMention: holdsMention,
}));

vi.mock("@/helpers/chat-room-message-realtime", () => ({
  publishChatRoomMessageRealtimeById: publish,
}));

vi.mock("@/lib/ably/publish", () => ({
  publishChatRoomsChanged: publishChatRoomsChangedMock,
}));

const { persistChatHumanMentionsMock, emitChatMessageNotificationsMock } =
  vi.hoisted(() => ({
    persistChatHumanMentionsMock: vi.fn(),
    emitChatMessageNotificationsMock: vi.fn(),
  }));
vi.mock("@/helpers/chat-human-mentions", () => ({
  persistChatHumanMentions: persistChatHumanMentionsMock,
  emitChatMessageNotifications: emitChatMessageNotificationsMock,
}));

import { publishChatRoomsChanged } from "@/lib/ably/publish";
import prisma from "@/lib/db/prisma";
import { guestContextPacket } from "@/lib/soko-bot/context-packet";

import {
  ANSWERED_DIRECTLY,
  failUndeliveredSokoBotChatReply,
  introduceSokoBot,
  persistSokoBotChatTurn,
  postSokoBotOwnerNotice,
  publishSokoBotChatProgress,
} from "./soko-bot-chat.service";

const {
  chatRoomUserMemberFindManyMock,
  sokoBotFindUniqueMock,
  chatRoomMessageFindUniqueMock,
  publishChatRoomsChangedMock,
} = vi.hoisted(() => ({
  chatRoomUserMemberFindManyMock: vi.fn(),
  sokoBotFindUniqueMock: vi.fn(),
  chatRoomMessageFindUniqueMock: vi.fn(),
  publishChatRoomsChangedMock: vi.fn(),
}));

function completedTurn(overrides: Record<string, unknown> = {}) {
  return {
    id: "turn-a",
    sokoBot: { userId: "owner-a" },
    contextSnapshot: { packet: { trigger: { askedBy: { kind: "OWNER" } } } },
    status: "COMPLETED",
    finalAnswer: "The answer is ready.",
    errorKind: null,
    errorDetail: null,
    startedAt: new Date("2026-09-07T10:00:00Z"),
    createdAt: new Date("2026-09-07T10:00:00Z"),
    completedAt: new Date("2026-09-07T10:01:00Z"),
    chatMentionId: "mention-a",
    chatResponseMessageId: "response-a",
    chainDepth: 0,
    requestedByUserId: "owner-a",
    askedByUserId: null,
    chatMention: {
      id: "mention-a",
      messageId: "source-a",
      message: { roomId: "room-a" },
    },
    events: [],
    pendingDecisions: [],
    delegations: [],
    ...overrides,
  };
}

beforeEach(() => {
  chatRoomUserMemberFindManyMock.mockResolvedValue([{ userId: "reader" }]);
  sokoBotFindUniqueMock.mockResolvedValue({ versionId: "v19" });
  chatRoomMessageFindUniqueMock.mockResolvedValue(null);
  publishChatRoomsChangedMock.mockResolvedValue(undefined);
  persistChatHumanMentionsMock.mockResolvedValue([]);
  emitChatMessageNotificationsMock.mockResolvedValue(undefined);
  vi.clearAllMocks();
  previewCalls.mockResolvedValue([]);
  turnFindUnique.mockResolvedValue(completedTurn());
  mentionUpdateMany.mockResolvedValue({ count: 1 });
  messageUpdate.mockResolvedValue({ id: "response-a" });
  messageDelete.mockResolvedValue({ id: "response-a" });
  messageCreate.mockResolvedValue({ id: "msg-new" });
  messageFindFirst.mockResolvedValue(null);
  roomFindFirst.mockResolvedValue({ id: "room-a" });
  sokoBotFindFirst.mockResolvedValue({
    id: "bot-a",
    name: "Eve",
    user: { name: "Ada" },
  });
  roomUpdate.mockResolvedValue({ id: "room-a" });
  publish.mockResolvedValue(undefined);
});

describe("persistSokoBotChatTurn", () => {
  it("uses PostgreSQL time for the Thought end when a legacy completed row has no completion stamp", async () => {
    turnFindUnique.mockResolvedValue(completedTurn({ completedAt: null }));
    await prisma.$transaction((tx) => persistSokoBotChatTurn("turn-a", tx));
    expect(
      messageUpdate.mock.calls[0][0].data.metadata.thought_timing_ms.end,
    ).toBe(Date.parse("2026-09-07T10:01:00Z"));
  });
  it("persists a successful response once and preserves its completion clock on retry", async () => {
    mentionUpdateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    await prisma.$transaction((tx) => persistSokoBotChatTurn("turn-a", tx));
    await prisma.$transaction((tx) => persistSokoBotChatTurn("turn-a", tx));
    expect(publishChatRoomsChanged).not.toHaveBeenCalled();
    expect(messageUpdate).toHaveBeenCalledOnce();
    expect(roomUpdate).toHaveBeenCalledOnce();
    expect(publish).not.toHaveBeenCalled();
    expect(mentionUpdateMany).toHaveBeenCalledWith({
      where: { id: "mention-a", status: { in: ["pending", "sent"] } },
      data: { status: "responded", error: null },
    });
    expect(messageUpdate).toHaveBeenCalledWith({
      where: { id: "response-a" },
      data: { content: "The answer is ready.", metadata: expect.any(Object) },
    });
    expect(messageUpdate.mock.calls[0][0].data).not.toHaveProperty("createdAt");
  });

  it("keeps the reasoning summary and tool steps as the reply's Thought", async () => {
    const events = [
      { type: "actions.requested", toolName: "list_tasks", summary: null },
      {
        type: "reasoning.completed",
        toolName: null,
        summary: "Checked the board for stuck work.",
      },
    ];
    turnFindUnique.mockResolvedValue(completedTurn({ events }));
    await prisma.$transaction((tx) => persistSokoBotChatTurn("turn-a", tx));
    const reasoning = messageUpdate.mock.calls[0][0].data.metadata.reasoning;
    expect(reasoning[0]).toEqual({
      type: "reasoning",
      text: "Checked the board for stuck work.",
    });
    expect(reasoning).toHaveLength(2);
    expect(
      messageUpdate.mock.calls[0][0].data.metadata.thought_timing_ms,
    ).toEqual(expect.objectContaining({ start: expect.any(Number) }));

    // A teammate asking sees the tools used, never the owner-side summary.
    messageUpdate.mockClear();
    turnFindUnique.mockResolvedValue(
      completedTurn({
        events,
        askedByUserId: "teammate-a",
        contextSnapshot: { packet: guestContextPacket({}) },
      }),
    );
    await prisma.$transaction((tx) => persistSokoBotChatTurn("turn-a", tx));
    const teammateReasoning =
      messageUpdate.mock.calls[0][0].data.metadata.reasoning;
    expect(teammateReasoning).toHaveLength(1);
    expect(JSON.stringify(teammateReasoning)).not.toContain(
      "Checked the board for stuck work.",
    );
  });

  it("shows a Cuso's summary to every member, with his tools in CMO's words", async () => {
    const events = [
      {
        type: "reasoning.completed",
        toolName: null,
        summary: "The owner wants a calmer look.",
      },
      {
        type: "actions.requested",
        toolName: "find_style_references",
        summary: null,
      },
      { type: "actions.requested", toolName: "link_tasks", summary: null },
    ];
    turnFindUnique.mockResolvedValue(
      completedTurn({
        events,
        versionId: "cmo-v1",
        sokoBot: { userId: null },
        askedByUserId: "teammate-a",
      }),
    );
    await prisma.$transaction((tx) => persistSokoBotChatTurn("turn-a", tx));
    expect(messageUpdate.mock.calls[0][0].data.metadata.reasoning).toEqual([
      { type: "reasoning", text: "The owner wants a calmer look." },
      { type: "reasoning", text: "Looking for a picture style", kind: "step" },
      // No Sokosumi feature by name in CMO: a tool without its own label.
      { type: "reasoning", text: "Working", kind: "step" },
    ]);
  });

  it("attaches prepared snapshots only to the successful answer, without a second post", async () => {
    const snapshot = {
      workspaceId: "workspace",
      reference: { kind: "task", id: "task-a" },
      data: {
        id: "00000000-0000-4000-8000-000000000001",
        state: "available",
        capturedAt: "2026-10-06T10:00:00Z",
        kind: "task",
        title: "Launch",
        status: "READY",
        sourceHref: "/tasks/task-a",
      },
    };
    // Automatic cards have durable receipts without a model preview_result event.
    turnFindUnique.mockResolvedValue(completedTurn({ events: [] }));
    previewCalls.mockResolvedValue([
      { result: snapshot },
      { result: snapshot },
    ]);
    await prisma.$transaction((tx) => persistSokoBotChatTurn("turn-a", tx));
    expect(
      messageUpdate.mock.calls[0][0].data.metadata.result_preview_snapshots,
    ).toMatchObject([snapshot]);
    expect(messageCreate).not.toHaveBeenCalled();
    expect(previewCalls).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          turnId: "turn-a",
          capability: "preview_result",
          status: "COMPLETED",
        },
      }),
    );
    vi.clearAllMocks();
    turnFindUnique.mockResolvedValue(
      completedTurn({
        status: "CANCELLED",
        finalAnswer: null,
        events: [
          {
            type: "actions.requested",
            toolName: "preview_result",
            summary: null,
          },
        ],
      }),
    );
    await prisma.$transaction((tx) => persistSokoBotChatTurn("turn-a", tx));
    expect(previewCalls).not.toHaveBeenCalled();
  });
  it("gives an answer with no summary and no tools a Thought too", async () => {
    turnFindUnique.mockResolvedValue(completedTurn({ events: [] }));
    await prisma.$transaction((tx) => persistSokoBotChatTurn("turn-a", tx));
    const metadata = messageUpdate.mock.calls[0][0].data.metadata;
    expect(metadata.reasoning).toEqual([
      { type: "reasoning", text: ANSWERED_DIRECTLY, kind: "note" },
    ]);
    expect(metadata.thought_timing_ms).toEqual(
      expect.objectContaining({ start: expect.any(Number) }),
    );
  });

  it("leaves human mention activation and notification to audience-checked delivery", async () => {
    await prisma.$transaction((tx) => persistSokoBotChatTurn("turn-a", tx));
    expect(persistChatHumanMentionsMock).not.toHaveBeenCalled();
    expect(emitChatMessageNotificationsMock).not.toHaveBeenCalled();
  });

  it("does not invalidate a completed turn with an empty answer", async () => {
    turnFindUnique.mockResolvedValue(
      completedTurn({ finalAnswer: "", chainDepth: 0 }),
    );
    await prisma.$transaction((tx) => persistSokoBotChatTurn("turn-a", tx));
    expect(mentionUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "failed" }),
      }),
    );
    expect(publishChatRoomsChanged).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it("does not overwrite a response after another finalizer wins", async () => {
    mentionUpdateMany.mockResolvedValue({ count: 0 });
    await prisma.$transaction((tx) => persistSokoBotChatTurn("turn-a", tx));
    expect(messageUpdate).not.toHaveBeenCalled();
    expect(roomUpdate).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it("does not turn a completed answer into a failed shell", async () => {
    turnFindUnique.mockResolvedValue(
      completedTurn({ status: "FAILED", finalAnswer: null }),
    );
    mentionUpdateMany.mockResolvedValue({ count: 0 });
    await prisma.$transaction((tx) => persistSokoBotChatTurn("turn-a", tx));
    expect(messageUpdate).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it("keeps a failed shell when the failure transition wins", async () => {
    turnFindUnique.mockResolvedValue(
      completedTurn({ status: "FAILED", finalAnswer: null }),
    );
    await prisma.$transaction((tx) => persistSokoBotChatTurn("turn-a", tx));
    expect(messageUpdate).toHaveBeenCalledWith({
      where: { id: "response-a", content: "", deletedAt: null },
      data: {
        metadata: expect.objectContaining({ mention_failed: true }),
      },
    });
    expect(roomUpdate).not.toHaveBeenCalled();
  });

  it("carries the assistant's usage-limit reason on the failed reply shell", async () => {
    turnFindUnique.mockResolvedValue(
      completedTurn({
        status: "FAILED",
        finalAnswer: null,
        errorKind: "ai_budget_exceeded",
      }),
    );

    await prisma.$transaction((tx) => persistSokoBotChatTurn("turn-a", tx));

    expect(messageUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          metadata: expect.objectContaining({
            mention_failed: true,
            mention_failure: {
              kind: "ai_budget_exceeded",
              message:
                "Your assistant has reached its usage limit. It can respond again when the limit is raised or resets.",
            },
          }),
        }),
      }),
    );
  });

  it("records cancellation on the reply shell", async () => {
    turnFindUnique.mockResolvedValue(
      completedTurn({ status: "CANCELLED", finalAnswer: null }),
    );

    await prisma.$transaction((tx) => persistSokoBotChatTurn("turn-a", tx));

    expect(messageUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          metadata: expect.objectContaining({
            mention_failed: true,
            mention_failure: { kind: "turn_cancelled" },
          }),
        }),
      }),
    );
  });

  it("does not delete a reply when a silent finalizer loses its claim", async () => {
    turnFindUnique.mockResolvedValue(
      completedTurn({ chainDepth: 1, finalAnswer: "" }),
    );
    mentionUpdateMany.mockResolvedValue({ count: 0 });
    await prisma.$transaction((tx) => persistSokoBotChatTurn("turn-a", tx));
    expect(messageDelete).not.toHaveBeenCalled();
    expect(messageUpdate).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });
});

describe("introduceSokoBot", () => {
  it("invalidates readers after the introduction is committed", async () => {
    const result = await introduceSokoBot({
      userId: "owner",
      workspaceId: "ws-a",
      roomId: "room-a",
    });
    expect(result).toEqual({ messageId: "msg-new" });
    expect(publishChatRoomsChanged).toHaveBeenCalledExactlyOnceWith({
      userIds: ["reader"],
      roomId: "room-a",
      collections: ["active"],
    });
    expect(emitChatMessageNotificationsMock).not.toHaveBeenCalled();
  });

  it("greets the owner of a personal bot by name", async () => {
    sokoBotFindFirst.mockResolvedValue({
      id: "bot-a",
      name: "Eve",
      userId: "owner",
      user: { name: "Ada Lovelace" },
    });
    await introduceSokoBot({
      userId: "owner",
      workspaceId: "ws-a",
      roomId: "room-a",
    });
    expect(messageCreate.mock.calls[0]?.[0]?.data?.content).toContain(
      "Hi Ada! I'm **Eve**, your personal assistant",
    );
  });

  // Home finds the welcome by this marker, not by its text: names change.
  it("marks the introduction so readers can tell it from later bot posts", async () => {
    await introduceSokoBot({
      userId: "owner",
      workspaceId: "ws-a",
      roomId: "room-a",
    });
    expect(messageCreate.mock.calls[0]?.[0]?.data?.metadata).toEqual({
      sokoBotIntroduction: true,
    });
  });

  it("names no owner when the bot is shared", async () => {
    sokoBotFindFirst.mockResolvedValue({
      id: "bot-a",
      name: "Eve",
      userId: null,
      user: null,
    });
    await introduceSokoBot({
      userId: "member",
      workspaceId: "ws-a",
      roomId: "room-a",
    });
    const content = messageCreate.mock.calls[0]?.[0]?.data?.content;
    expect(content).toContain("a shared assistant for this team");
    expect(content).not.toContain("your personal assistant");
  });

  it("does not invalidate when the bot already introduced itself", async () => {
    messageFindFirst.mockResolvedValue({ id: "msg-existing" });
    const result = await introduceSokoBot({
      userId: "owner",
      workspaceId: "ws-a",
      roomId: "room-a",
    });
    expect(result).toEqual({ messageId: "msg-existing" });
    expect(messageCreate).not.toHaveBeenCalled();
    expect(publishChatRoomsChanged).not.toHaveBeenCalled();
  });
});

describe("postSokoBotOwnerNotice", () => {
  beforeEach(() => {
    sokoBotFindFirst.mockResolvedValue({
      id: "bot-a",
      userId: "owner",
      workspaceId: "ws-a",
      workspace: { organizationId: "org-a" },
      name: "Joseph",
      user: { name: "Owner" },
    });
    roomFindFirst.mockResolvedValue({ id: "room-a" });
    messageUpsert.mockResolvedValue({ id: "notice-1" });
  });

  it("posts once per key into the owner's chat with the bot", async () => {
    const result = await postSokoBotOwnerNotice({
      sokoBotId: "bot-a",
      content: "I've been updated to version v19.",
      key: "version:run-1:bot-a",
    });
    expect(result).toEqual({ messageId: "notice-1" });
    expect(roomFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          kind: "direct",
          sokoBotMembers: { some: { sokoBotId: "bot-a" } },
          userMembers: { some: { userId: "owner" } },
        },
      }),
    );
    // Keyed, so a retried run cannot post the same notice twice.
    expect(messageUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          roomId_clientMessageId: {
            roomId: "room-a",
            clientMessageId: "soko-bot:notice:version:run-1:bot-a",
          },
        },
        update: {},
      }),
    );
    expect(publish).toHaveBeenCalledWith("notice-1", "create");
  });

  it("opens the owner's chat, introduces the bot, then posts", async () => {
    roomFindFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "room-new" });
    createOrGetDirectRoomMock.mockResolvedValue({
      room: { id: "room-new" },
      created: true,
    });
    const result = await postSokoBotOwnerNotice({
      sokoBotId: "bot-a",
      content: "x",
      key: "k",
    });
    expect(createOrGetDirectRoomMock).toHaveBeenCalledWith({
      organizationId: "org-a",
      currentUserId: "owner",
      memberUserIds: [],
      coworkerIds: [],
      sokoBotIds: ["bot-a"],
    });
    expect(messageCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ roomId: "room-new" }),
      }),
    );
    expect(messageUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ roomId: "room-new", content: "x" }),
      }),
    );
    expect(result).toEqual({ messageId: "notice-1" });
  });

  it("posts nothing for a bot that is gone", async () => {
    sokoBotFindFirst.mockResolvedValue(null);
    await expect(
      postSokoBotOwnerNotice({ sokoBotId: "bot-a", content: "x", key: "k" }),
    ).resolves.toBeNull();
    expect(createOrGetDirectRoomMock).not.toHaveBeenCalled();
    expect(messageUpsert).not.toHaveBeenCalled();
  });

  it("posts a personal notice without a mention", async () => {
    await postSokoBotOwnerNotice({
      sokoBotId: "bot-a",
      content: "x",
      key: "k",
      mentionUserId: "someone",
    });
    expect(messageUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ content: "x" }),
      }),
    );
    expect(persistChatHumanMentionsMock).not.toHaveBeenCalled();
    expect(emitChatMessageNotificationsMock).toHaveBeenCalledWith({
      messageId: "notice-1",
      mentionedUserIds: [],
    });
  });

  describe("for a shared bot", () => {
    beforeEach(() => {
      persistChatHumanMentionsMock.mockClear();
      emitChatMessageNotificationsMock.mockClear();
      sokoBotFindFirst.mockResolvedValue({
        id: "bot-a",
        userId: null,
        workspaceId: "ws-a",
        sharedRoomId: "room-shared",
        workspace: { organizationId: "org-a" },
      });
      roomFindFirst.mockResolvedValue({ id: "room-shared" });
      memberFindUnique.mockResolvedValue({ userId: "member" });
    });

    it("posts in its shared room and mentions the member", async () => {
      const result = await postSokoBotOwnerNotice({
        sokoBotId: "bot-a",
        content: "Your Task failed.",
        key: "k",
        mentionUserId: "member",
      });
      expect(result).toEqual({ messageId: "notice-1" });
      expect(messageUpsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            roomId: "room-shared",
            content: "@member Your Task failed.",
          }),
        }),
      );
      expect(persistChatHumanMentionsMock).toHaveBeenCalledWith(
        expect.anything(),
        {
          messageId: "notice-1",
          roomId: "room-shared",
          content: "@member Your Task failed.",
        },
      );
      expect(emitChatMessageNotificationsMock).toHaveBeenCalledWith({
        messageId: "notice-1",
        mentionedUserIds: ["member"],
      });
      expect(createOrGetDirectRoomMock).not.toHaveBeenCalled();
    });

    it("posts nothing when its shared room is gone", async () => {
      roomFindFirst.mockResolvedValue(null);
      await expect(
        postSokoBotOwnerNotice({
          sokoBotId: "bot-a",
          content: "x",
          key: "k",
          mentionUserId: "member",
        }),
      ).resolves.toBeNull();
      expect(messageUpsert).not.toHaveBeenCalled();
      expect(createOrGetDirectRoomMock).not.toHaveBeenCalled();
    });
  });
});

describe("publishSokoBotChatProgress", () => {
  it("does not restore streaming metadata after the answer is finalized", async () => {
    messageUpdate.mockResolvedValue({ count: 0 });
    await publishSokoBotChatProgress("turn-a");
    expect(messageUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "response-a",
          content: "",
          mentionResponseFor: { status: { in: ["pending", "sent"] } },
        },
      }),
    );
    expect(publish).not.toHaveBeenCalled();
  });
  it("publishes the reasoning summary with the steps while the turn runs", async () => {
    turnFindUnique.mockResolvedValue(
      completedTurn({
        status: "RUNNING",
        chatResponseMessageId: "response-live",
        events: [
          {
            type: "reasoning.completed",
            toolName: null,
            summary: "Checking what is on the calendar first.",
          },
          { type: "actions.requested", toolName: "list_tasks", summary: null },
        ],
      }),
    );
    messageUpdate.mockResolvedValue({ count: 1 });
    await publishSokoBotChatProgress("turn-a");
    expect(messageUpdate.mock.calls[0][0].data.metadata).toEqual(
      expect.objectContaining({
        streaming: true,
        reasoning: [
          {
            type: "reasoning",
            text: "Checking what is on the calendar first.",
          },
          { type: "reasoning", text: "list tasks", kind: "step" },
        ],
      }),
    );
    expect(publish).toHaveBeenCalledWith("response-live", "update");
  });
  it("writes nothing once the turn no longer holds the mention", async () => {
    // Retry released it to a fresh attempt while this write was delayed.
    // Its own reply id: progress is throttled per reply.
    turnFindUnique.mockResolvedValue(
      completedTurn({ status: "RUNNING", chatResponseMessageId: "response-z" }),
    );
    holdsMention.mockResolvedValueOnce(false);
    await publishSokoBotChatProgress("turn-a");
    // Progress needs the turn still running, not only holding the mention.
    expect(holdsMention).toHaveBeenCalledWith(
      expect.anything(),
      "turn-a",
      "mention-a",
      { running: true },
    );
    expect(messageUpdate).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });
});

describe("failUndeliveredSokoBotChatReply", () => {
  const run = () =>
    prisma.$transaction((tx) => failUndeliveredSokoBotChatReply("turn-a", tx));

  it("turns the empty reply of a failed turn into the failed card", async () => {
    turnFindUnique.mockResolvedValue(
      completedTurn({ status: "FAILED", finalAnswer: null }),
    );
    messageUpdate.mockResolvedValue({ count: 1 });

    await expect(run()).resolves.toBe("response-a");

    expect(mentionUpdateMany).toHaveBeenCalledWith({
      where: { id: "mention-a", status: { in: ["pending", "sent"] } },
      data: { status: "failed", error: "Soko Bot could not answer" },
    });
    expect(messageUpdate).toHaveBeenCalledWith({
      where: { id: "response-a", content: "", deletedAt: null },
      data: {
        metadata: expect.objectContaining({
          mention_id: "mention-a",
          in_reply_to_message_id: "source-a",
          mention_failed: true,
        }),
      },
    });
  });

  it("leaves an answered mention alone", async () => {
    mentionUpdateMany.mockResolvedValue({ count: 0 });

    await expect(run()).resolves.toBeNull();
    expect(messageUpdate).not.toHaveBeenCalled();
  });

  it("writes nothing once the turn no longer holds the mention", async () => {
    holdsMention.mockResolvedValueOnce(false);

    await expect(run()).resolves.toBeNull();
    expect(mentionUpdateMany).not.toHaveBeenCalled();
    expect(messageUpdate).not.toHaveBeenCalled();
  });
});

describe("persistSokoBotChatTurn for a released turn", () => {
  it("writes nothing once the turn no longer holds the mention", async () => {
    turnFindUnique.mockResolvedValue(completedTurn());
    holdsMention.mockResolvedValueOnce(false);
    await persistSokoBotChatTurn(
      "turn-a",
      (await import("@/lib/db/prisma")).default as never,
    );
    expect(mentionUpdateMany).not.toHaveBeenCalled();
    expect(messageUpdate).not.toHaveBeenCalled();
  });
});
