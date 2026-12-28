import { beforeEach, describe, expect, it, vi } from "vitest";

const { findManyMentionMock, updateManyMock, tx } = vi.hoisted(() => ({
  findManyMentionMock: vi.fn(),
  updateManyMock: vi.fn(),
  tx: {
    $queryRaw: vi.fn(),
    sokoBotTurn: { findUnique: vi.fn() },
    chatRoomMention: { findUniqueOrThrow: vi.fn(), update: vi.fn() },
    chatRoomMessage: { create: vi.fn() },
    chatRoom: { update: vi.fn() },
  },
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    chatRoomMention: {
      findMany: findManyMentionMock,
      updateMany: updateManyMock,
    },
    $transaction: async (callback: (client: typeof tx) => unknown) =>
      callback(tx),
  },
}));
vi.mock("@/lib/network", () => ({
  isPreprodOn: () => false,
}));

import {
  claimMentionForDispatch,
  failSokoBotReplyIfOwned,
  listStaleSentChatRoomMentionIds,
  markMentionFailed,
  openSokoBotReply,
  ROOM_COWORKER_CHUNK_MS,
  ROOM_COWORKER_STREAM_TIMEOUT,
  ROOM_COWORKER_TOTAL_MS,
  ROOM_SENT_STALE_MS,
} from "./chat-room-mention-state";

const MENTION_ID = "mention_1";
beforeEach(() => {
  vi.clearAllMocks();
});

describe("room coworker stream timeout budgets", () => {
  it("omits firstChunkMs so silent think is bounded only by totalMs", () => {
    expect(ROOM_COWORKER_STREAM_TIMEOUT).toEqual({
      totalMs: ROOM_COWORKER_TOTAL_MS,
      chunkMs: ROOM_COWORKER_CHUNK_MS,
    });
    expect(ROOM_COWORKER_STREAM_TIMEOUT).not.toHaveProperty("firstChunkMs");
    expect(ROOM_COWORKER_CHUNK_MS).toBe(90_000);
    expect(ROOM_COWORKER_TOTAL_MS).toBe(240_000);
    expect(ROOM_COWORKER_TOTAL_MS).toBeGreaterThan(ROOM_COWORKER_CHUNK_MS);
    expect(ROOM_SENT_STALE_MS).toBeGreaterThan(ROOM_COWORKER_TOTAL_MS);
  });
});

describe("listStaleSentChatRoomMentionIds", () => {
  it("queries unfinished mentions older than the stale window for the room", async () => {
    findManyMentionMock.mockResolvedValue([{ id: MENTION_ID }]);
    const now = new Date("2025-06-01T12:00:00.000Z");

    const ids = await listStaleSentChatRoomMentionIds("room_1", { now });

    expect(ids).toEqual([MENTION_ID]);
    expect(findManyMentionMock).toHaveBeenCalledWith({
      where: {
        // Pending too: a row written but never handed to the dispatcher is
        // stranded otherwise, because nothing else retries it.
        status: { in: ["pending", "sent"] },
        updatedAt: { lt: new Date(now.getTime() - ROOM_SENT_STALE_MS) },
        message: { roomId: "room_1" },
        OR: [{ network: null }, { network: { not: "preprod" } }],
      },
      select: { id: true },
      orderBy: { updatedAt: "asc" },
      take: 10,
    });
  });
});

describe("mention state transitions", () => {
  it("does not fail an already responded mention", async () => {
    updateManyMock.mockResolvedValue({ count: 0 });
    await markMentionFailed(MENTION_ID, "late worker failed");
    expect(updateManyMock).toHaveBeenCalledWith({
      where: { id: MENTION_ID, status: { not: "responded" } },
      data: { status: "failed", error: "late worker failed" },
    });
  });
  it("claims pending mentions without touching terminal responses", async () => {
    updateManyMock.mockResolvedValue({ count: 1 });
    await expect(claimMentionForDispatch(MENTION_ID)).resolves.toEqual({
      stamp: expect.any(Date),
      reclaimed: false,
    });
    expect(updateManyMock).toHaveBeenCalledOnce();
    expect(updateManyMock).toHaveBeenCalledWith({
      where: { id: MENTION_ID, status: "pending" },
      data: { status: "sent", error: null, updatedAt: expect.any(Date) },
    });
  });
});

describe("where a Soko Bot's reply goes", () => {
  const STAMP = new Date(1_000);

  function mentionOf(message: {
    parentMessageId: string | null;
    metadata: unknown;
  }) {
    tx.$queryRaw.mockResolvedValue([{ updatedAt: STAMP }]);
    tx.sokoBotTurn.findUnique.mockResolvedValue(null);
    tx.chatRoomMention.findUniqueOrThrow.mockResolvedValue({
      status: "sent",
      sokoBotId: "bot-cuso",
      messageId: "message-email",
      responseMessage: null,
      message: { roomId: "room-cuso", ...message },
    });
    tx.chatRoomMessage.create.mockResolvedValue({ id: "reply-1" });
  }

  const replyParent = () =>
    tx.chatRoomMessage.create.mock.calls[0]?.[0].data.parentMessageId;

  it.each([
    [
      "opens",
      () =>
        openSokoBotReply({
          mentionId: MENTION_ID,
          stamp: STAMP,
          reclaimed: false,
        }),
    ],
    [
      "fails",
      () =>
        failSokoBotReplyIfOwned({
          mentionId: MENTION_ID,
          stamp: STAMP,
          error: new Error("Paused"),
        }),
    ],
  ])(
    "%s the reply to a thread's first email under that email",
    async (_name, run) => {
      mentionOf({
        parentMessageId: null,
        metadata: { source: "email", email_thread_id: "thread-1" },
      });

      await run();

      expect(replyParent()).toBe("message-email");
    },
  );

  it("keeps the reply to a later email in the email's thread", async () => {
    mentionOf({
      parentMessageId: "message-root",
      metadata: { source: "email", email_thread_id: "thread-1" },
    });

    await openSokoBotReply({
      mentionId: MENTION_ID,
      stamp: STAMP,
      reclaimed: false,
    });

    expect(replyParent()).toBe("message-root");
  });

  it("keeps the reply to a typed top-level message top-level", async () => {
    mentionOf({ parentMessageId: null, metadata: null });

    await openSokoBotReply({
      mentionId: MENTION_ID,
      stamp: STAMP,
      reclaimed: false,
    });

    expect(replyParent()).toBeNull();
  });
});
