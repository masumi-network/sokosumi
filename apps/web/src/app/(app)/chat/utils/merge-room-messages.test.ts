import type { ChatRoomMessage } from "@sokosumi/core-client";
import { describe, expect, it } from "vitest";
import { markFailedCoworkerTurn } from "../hooks/use-coworker-direct-room-stream";
import {
  applyFullChatRoomMessageEvent,
  applyThreadUnreadReplyCounts,
  mergeMessagesWithStreamOverlay,
  mergeRoomMessages,
} from "./merge-room-messages";
import {
  CLIENT_MESSAGE_ID_METADATA_KEY,
  createPendingRoomMessage,
} from "./outbound-room-message";

function message(id: string, createdAt: string, content = id): ChatRoomMessage {
  return {
    id,
    roomId: "room-1",
    parentMessageId: null,
    content,
    createdAt: new Date(createdAt),
    editedAt: null,
    pinnedAt: null,
    sender: {
      type: "user",
      user: {
        id: "user-1",
        name: "Ada",
        email: "ada@example.com",
        image: null,
        presence: "offline",
      },
    },
    mentions: [],
    reactions: [],
    threadReplyCount: 0,
    threadLastReplyAt: null,
    metadata: null,
    quote: null,
    membership: null,
    groupNameChange: null,
    unfurls: null,
    deletedAt: null,
  };
}

function coworkerMessage(
  id: string,
  createdAt: string,
  content: string,
): ChatRoomMessage {
  return {
    ...message(id, createdAt, content),
    sender: {
      type: "coworker",
      coworker: {
        id: "cow-1",
        name: "Jamal",
        slug: "jamal",
        caption: null,
        image: null,
        presence: "online",
      },
    },
  };
}

function sokoBotMessage(
  id: string,
  createdAt: string,
  content: string,
): ChatRoomMessage {
  return {
    ...message(id, createdAt, content),
    sender: {
      type: "sokoBot",
      sokoBot: {
        id: "bot-1",
        name: "Joseph",
        caption: null,
        image: null,
        avatarSeed: "seed-1",
        ownerUserId: "user-1",
        scope: "personal",
        sharedRoomId: null,
        presence: "online",
      },
    },
  };
}

describe("applyFullChatRoomMessageEvent", () => {
  const tagged = {
    tags: ["decisionMade" as const],
    probabilities: { decisionMade: 0.98 },
    addressedUserIds: [],
    commitmentDueAt: null,
    loopClosedAt: null,
    loopTaskId: null,
    correctedTags: [],
  };

  it("keeps a message's tags when an update leaves them out", () => {
    const row = {
      ...message("m1", "2026-07-01T10:00:00.000Z"),
      signal: tagged,
    };
    const edited = { ...message("m1", "2026-07-01T10:00:00.000Z", "edited") };

    const merged = applyFullChatRoomMessageEvent([row], {
      eventType: "update",
      message: edited,
    });

    expect(merged[0]?.content).toBe("edited");
    expect(merged[0]?.signal).toEqual(tagged);
  });

  it("clears a message's tags when an update says it has none", () => {
    const row = {
      ...message("m1", "2026-07-01T10:00:00.000Z"),
      signal: tagged,
    };

    const merged = applyFullChatRoomMessageEvent([row], {
      eventType: "update",
      message: { ...message("m1", "2026-07-01T10:00:00.000Z"), signal: null },
    });

    expect(merged[0]?.signal).toBeNull();
  });

  it("removes a hard-deleted streaming shell (deletedAt null)", () => {
    const chat = message("m1", "2026-07-01T10:00:00.000Z", "@hannah hi");
    const placeholder = {
      ...coworkerMessage("reply_1", "2026-07-01T10:00:01.000Z", ""),
      metadata: { streaming: true, mention_id: "mention_1" },
    };

    const next = applyFullChatRoomMessageEvent([chat, placeholder], {
      eventType: "delete",
      message: placeholder,
    });

    expect(next.map((row) => row.id)).toEqual(["m1"]);
  });

  describe("a Soko Bot reply's delayed copies", () => {
    const reply = (metadata: Record<string, unknown>) => ({
      ...sokoBotMessage("reply_1", "2026-07-01T10:00:01.000Z", ""),
      metadata: { mention_id: "mention_1", ...metadata },
    });
    const thinking = (attemptAt: number) =>
      reply({
        streaming: true,
        reasoning: [],
        soko_bot: { attempt_at: attemptAt },
      });
    const failed = (attemptAt: number) =>
      reply({ mention_failed: true, soko_bot: { attempt_at: attemptAt } });
    const answered = (attemptAt: number) => ({
      ...reply({ soko_bot: { attempt_at: attemptAt } }),
      content: "Three invoices are due.",
    });
    const update = (current: ChatRoomMessage, message: ChatRoomMessage) =>
      applyFullChatRoomMessageEvent([current], {
        eventType: "update",
        message,
      })[0];

    it("keeps the failed card when Thinking read before the failure lands after it", () => {
      expect(update(failed(1000), thinking(1000))?.metadata).toEqual(
        failed(1000).metadata,
      );
    });
    it("keeps a fresh Retry's answer when the old failed card lands after it", () => {
      const shown = update(answered(2000), failed(1000));
      expect(shown?.content).toBe("Three invoices are due.");
    });
    it("keeps a fresh Retry's Thinking when the old failed card lands after it", () => {
      expect(update(thinking(2000), failed(1000))?.metadata).toEqual(
        thinking(2000).metadata,
      );
    });
    it("lets a fresh Retry's Thinking replace the failed card", () => {
      expect(update(failed(1000), thinking(2000))?.metadata).toEqual(
        thinking(2000).metadata,
      );
    });
    it("lets the attempt's answer replace its Thinking", () => {
      expect(update(thinking(2000), answered(2000))?.content).toBe(
        "Three invoices are due.",
      );
    });
    it("shows a fresh Retry's answer through every delayed old copy", () => {
      // Review 6's ordering, as the room receives it: the old turn's progress
      // and failed card arrive late, around the fresh attempt's copies.
      const oldProgress = {
        ...thinking(1000),
        metadata: {
          ...thinking(1000).metadata,
          reasoning: [{ type: "reasoning", text: "Checking invoices" }],
        },
      };
      let shown: ChatRoomMessage[] = [failed(1000)];
      for (const copy of [
        thinking(2000),
        oldProgress,
        failed(1000),
        answered(2000),
        oldProgress,
        failed(1000),
      ]) {
        shown = applyFullChatRoomMessageEvent(shown, {
          eventType: "update",
          message: copy,
        });
      }
      expect(shown).toHaveLength(1);
      expect(shown[0]?.content).toBe("Three invoices are due.");
      // A poll page read before the answer cannot take it back either.
      shown = mergeRoomMessages(shown, [thinking(2000)]);
      expect(shown[0]?.content).toBe("Three invoices are due.");
    });
    it("orders nothing it cannot place", () => {
      // Replies written before Core carried the attempt keep last-wins.
      const legacy = reply({ streaming: true });
      expect(update(failed(1000), legacy)?.metadata).toEqual(legacy.metadata);
    });
  });

  it("keeps the viewer's unread reply count when a broadcast event replaces the parent", () => {
    const parent = {
      ...message("m1", "2026-07-01T10:00:00.000Z", "hello"),
      threadReplyCount: 5,
      threadUnreadReplyCount: 2,
    };
    // The realtime payload is addressed to the whole room, so it carries no
    // per-viewer count.
    const { threadUnreadReplyCount: _, ...edited } = {
      ...parent,
      content: "hello, edited",
    };

    const next = applyFullChatRoomMessageEvent([parent], {
      eventType: "update",
      message: edited,
    });

    expect(next).toEqual([
      expect.objectContaining({
        id: "m1",
        content: "hello, edited",
        threadUnreadReplyCount: 2,
      }),
    ]);
  });

  it("takes a fresh unread reply count over the known one", () => {
    const parent = {
      ...message("m1", "2026-07-01T10:00:00.000Z", "hello"),
      threadReplyCount: 5,
      threadUnreadReplyCount: 2,
    };

    const next = mergeRoomMessages(
      [parent],
      [{ ...parent, threadUnreadReplyCount: 0 }],
    );

    expect(next[0].threadUnreadReplyCount).toBe(0);
  });

  it("merges a user tombstone so deleted chrome stays", () => {
    const chat = message("m1", "2026-07-01T10:00:00.000Z", "hello");
    const tombstone = {
      ...chat,
      content: "",
      deletedAt: new Date("2026-07-01T10:01:00.000Z"),
    };

    const next = applyFullChatRoomMessageEvent([chat], {
      eventType: "delete",
      message: tombstone,
    });

    expect(next).toHaveLength(1);
    expect(next[0]?.deletedAt).not.toBeNull();
  });
});

describe("applyThreadUnreadReplyCounts", () => {
  function parent(id: string, threadUnreadReplyCount?: number) {
    return {
      ...message(id, "2026-07-01T10:00:00.000Z"),
      threadReplyCount: 3,
      threadUnreadReplyCount,
    };
  }

  it("tints a parent the read names and leaves the rest", () => {
    const quiet = parent("m2", 0);

    const next = applyThreadUnreadReplyCounts(
      [parent("m1", 0), quiet],
      new Map([["m1", 2]]),
    );

    expect(next[0].threadUnreadReplyCount).toBe(2);
    expect(next[1]).toBe(quiet);
  });

  it("clears a parent the read no longer names", () => {
    const next = applyThreadUnreadReplyCounts([parent("m1", 4)], new Map());

    expect(next[0].threadUnreadReplyCount).toBe(0);
  });

  it("returns the same list when nothing moved", () => {
    const messages = [parent("m1", 1), parent("m2"), parent("m3", 0)];

    expect(applyThreadUnreadReplyCounts(messages, new Map([["m1", 1]]))).toBe(
      messages,
    );
  });
});

describe("mergeRoomMessages", () => {
  it("keeps the existing object for an unchanged incoming message", () => {
    const first = message("m1", "2026-07-01T10:00:00.000Z");
    const second = message("m2", "2026-07-01T11:00:00.000Z");
    const changedSecond = { ...second, content: "edited" };

    const merged = mergeRoomMessages(
      [first, second],
      [message("m1", "2026-07-01T10:00:00.000Z"), changedSecond],
    );

    expect(merged[0]).toBe(first);
    expect(merged[1]).toBe(changedSecond);
  });

  it("keeps pending shells after confirmed rows when peers merge", () => {
    const older = message("m1", "2026-07-01T10:00:00.000Z");
    const pending = createPendingRoomMessage({
      clientTurnId: "turn-1",
      roomId: "room-1",
      content: "pending",
      senderUser: {
        id: "user-1",
        name: "Ada",
        email: "ada@example.com",
        image: null,
        presence: "offline",
      },
      // Earlier than peer so sticky-end (not timestamp sort) keeps pending last.
      createdAt: new Date("2026-07-01T10:30:00.000Z"),
    });
    const peerEarlier = message("peer-1", "2026-07-01T11:00:00.000Z", "peer");

    const merged = mergeRoomMessages([older, pending], [peerEarlier]);

    expect(merged.map((row) => row.id)).toEqual(["m1", "peer-1", pending.id]);
  });

  it("confirms a pending shell from incoming client turn id without double row", () => {
    const pending = createPendingRoomMessage({
      clientTurnId: "turn-1",
      roomId: "room-1",
      content: "hello",
      senderUser: {
        id: "user-1",
        name: "Ada",
        email: "ada@example.com",
        image: null,
        presence: "offline",
      },
    });
    const confirmed = {
      ...message("srv-1", "2026-07-01T12:00:00.000Z", "hello"),
      metadata: { [CLIENT_MESSAGE_ID_METADATA_KEY]: "turn-1" },
    };

    const merged = mergeRoomMessages([pending], [confirmed]);

    expect(merged.map((row) => row.id)).toEqual(["srv-1"]);
  });

  it("does not confirm by content alone when incoming omits client turn id", () => {
    const pending = createPendingRoomMessage({
      clientTurnId: "turn-1",
      roomId: "room-1",
      content: "hello",
      senderUser: {
        id: "user-1",
        name: "Ada",
        email: "ada@example.com",
        image: null,
        presence: "offline",
      },
    });
    const confirmedWithoutTurn = message(
      "srv-1",
      "2026-07-01T12:00:00.000Z",
      "hello",
    );

    const merged = mergeRoomMessages([pending], [confirmedWithoutTurn]);

    expect(merged.map((row) => row.id)).toEqual(["srv-1", pending.id]);
  });

  it("keeps older loaded history when refreshing the latest page", () => {
    const older = message("m1", "2026-07-01T10:00:00.000Z");
    const mid = message("m2", "2026-07-01T11:00:00.000Z");
    const latest = message("m3", "2026-07-01T12:00:00.000Z");
    const refreshedLatest = message(
      "m3",
      "2026-07-01T12:00:00.000Z",
      "updated",
    );
    const newer = message("m4", "2026-07-01T13:00:00.000Z");

    const merged = mergeRoomMessages(
      [older, mid, latest],
      [refreshedLatest, newer],
    );

    expect(merged.map((row) => row.id)).toEqual(["m1", "m2", "m3", "m4"]);
    expect(merged[2]?.content).toBe("updated");
  });

  it("applies poll edit content and editedAt from incoming", () => {
    const existing = message("m1", "2026-07-01T10:00:00.000Z", "original");
    const editedAt = new Date("2026-07-01T10:05:00.000Z");
    const incoming = {
      ...message("m1", "2026-07-01T10:00:00.000Z", "edited body"),
      editedAt,
    };

    const merged = mergeRoomMessages([existing], [incoming]);

    expect(merged).toHaveLength(1);
    expect(merged[0]?.content).toBe("edited body");
    expect(merged[0]?.editedAt).toEqual(editedAt);
  });

  it("keeps edited content and editedAt when poll returns the same edit", () => {
    const editedAt = new Date("2026-07-01T10:05:00.000Z");
    const alreadyEdited = {
      ...message("m1", "2026-07-01T10:00:00.000Z", "edited body"),
      editedAt,
    };
    const pollSameEdit = {
      ...message("m1", "2026-07-01T10:00:00.000Z", "edited body"),
      editedAt,
    };

    const merged = mergeRoomMessages([alreadyEdited], [pollSameEdit]);

    expect(merged).toHaveLength(1);
    expect(merged[0]?.content).toBe("edited body");
    expect(merged[0]?.editedAt).toEqual(editedAt);
  });

  it("prepends an older page without duplicating ids", () => {
    const older = message("m1", "2026-07-01T10:00:00.000Z");
    const mid = message("m2", "2026-07-01T11:00:00.000Z");
    const latest = message("m3", "2026-07-01T12:00:00.000Z");

    const merged = mergeRoomMessages([mid, latest], [older, mid]);

    expect(merged.map((row) => row.id)).toEqual(["m1", "m2", "m3"]);
  });

  it("keeps stream user above coworker when timestamps collide", () => {
    const sameInstant = "2026-07-01T12:00:00.000Z";
    const streamCoworker = coworkerMessage(
      "stream:aaa-assistant",
      sameInstant,
      "",
    );
    const streamUser = message(
      "stream:zzz-user",
      sameInstant,
      "Research our competitors",
    );

    // Assistant id sorts before user id lexicographically — must not win.
    const merged = mergeRoomMessages([], [streamCoworker, streamUser]);

    expect(merged.map((row) => row.id)).toEqual([
      "stream:zzz-user",
      "stream:aaa-assistant",
    ]);
  });

  it("keeps a quote sent to yourself, which has no body of its own", () => {
    const chat = message("m1", "2026-07-01T10:00:00.000Z", "hello");
    const savedQuote = {
      ...message("m2", "2026-07-01T11:00:00.000Z", ""),
      quote: {
        messageId: "source-message",
        roomId: "source-room",
        authorName: "Alice",
        snippet: "Ship the launch notes",
        attachments: [],
      },
    };

    expect(
      mergeRoomMessages([chat], [savedQuote]).map((row) => row.id),
    ).toEqual(["m1", "m2"]);
    expect(
      mergeMessagesWithStreamOverlay([chat, savedQuote], []).map(
        (row) => row.id,
      ),
    ).toEqual(["m1", "m2"]);
  });

  it("keeps membership status rows alongside chat messages", () => {
    const chat = message("m1", "2026-07-01T10:00:00.000Z", "hello");
    const joined = {
      ...message("m2", "2026-07-01T11:00:00.000Z", "Alice joined"),
      sender: { type: "unknown" as const },
      membership: {
        action: "joined" as const,
        subject: { type: "user" as const, id: "u-alice", name: "Alice" },
      },
    };

    const merged = mergeRoomMessages([chat], [joined]);

    expect(merged.map((row) => row.id)).toEqual(["m1", "m2"]);
    expect(merged[1]?.membership?.action).toBe("joined");
  });
});

describe("mergeMessagesWithStreamOverlay", () => {
  it("appends overlay in array order after history", () => {
    const history = message("m1", "2026-07-01T10:00:00.000Z", "earlier");
    const streamUser = message(
      "stream:user",
      "2026-07-01T12:00:00.000Z",
      "Was ist deine Expertise?",
    );
    const streamAssistant = coworkerMessage(
      "stream:assistant",
      "2026-07-01T11:00:00.000Z",
      "I help with research.",
    );

    // Assistant timestamp is earlier than user — concat order must still win.
    const merged = mergeMessagesWithStreamOverlay(
      [history],
      [streamUser, streamAssistant],
    );

    expect(merged.map((row) => row.id)).toEqual([
      "m1",
      "stream:user",
      "stream:assistant",
    ]);
  });

  it("keeps empty stream coworker shell after user for waiting UX", () => {
    const persistedUser = message(
      "persisted-user",
      "2026-07-01T12:00:00.000Z",
      "Was ist deine Expertise?",
    );
    const streamUser = message(
      "stream:user",
      "2026-07-01T12:00:00.001Z",
      "Was ist deine Expertise?",
    );
    const emptyAssistant = coworkerMessage(
      "stream:assistant",
      "2026-07-01T12:00:00.000Z",
      "   ",
    );

    const merged = mergeMessagesWithStreamOverlay(
      [persistedUser],
      [streamUser, emptyAssistant],
    );

    expect(merged.map((row) => row.id)).toEqual([
      "stream:user",
      "stream:assistant",
    ]);
  });

  it("hides only one persisted user per overlay user with same content", () => {
    const olderSame = message(
      "persisted-older",
      "2026-07-01T11:00:00.000Z",
      "hello",
    );
    const newerSame = message(
      "persisted-newer",
      "2026-07-01T12:00:00.000Z",
      "hello",
    );
    const streamUser = message(
      "stream:user",
      "2026-07-01T12:00:00.001Z",
      "hello",
    );
    const streamAssistant = coworkerMessage(
      "stream:assistant",
      "2026-07-01T12:00:00.002Z",
      "hi",
    );

    const merged = mergeMessagesWithStreamOverlay(
      [olderSame, newerSame],
      [streamUser, streamAssistant],
    );

    // Prefer dropping the latest persisted match; keep the earlier duplicate.
    expect(merged.map((row) => row.id)).toEqual([
      "persisted-older",
      "stream:user",
      "stream:assistant",
    ]);
  });

  it("hides one persisted match per overlay occurrence of same content", () => {
    const first = message("p1", "2026-07-01T11:00:00.000Z", "ping");
    const second = message("p2", "2026-07-01T12:00:00.000Z", "ping");
    const overlayFirst = message(
      "stream:u1",
      "2026-07-01T12:00:01.000Z",
      "ping",
    );
    const overlaySecond = message(
      "stream:u2",
      "2026-07-01T12:00:02.000Z",
      "ping",
    );

    const merged = mergeMessagesWithStreamOverlay(
      [first, second],
      [overlayFirst, overlaySecond],
    );

    expect(merged.map((row) => row.id)).toEqual(["stream:u1", "stream:u2"]);
  });

  it("keeps membership status with empty content when overlay is idle", () => {
    const chat = message("m1", "2026-07-01T10:00:00.000Z", "hello");
    const emptyBody = message("m-empty", "2026-07-01T10:30:00.000Z", "   ");
    const joined = {
      ...message("m2", "2026-07-01T11:00:00.000Z", ""),
      sender: { type: "unknown" as const },
      membership: {
        action: "joined" as const,
        subject: { type: "user" as const, id: "u-alice", name: "Alice" },
      },
    };
    const left = {
      ...message("m3", "2026-07-01T12:00:00.000Z", ""),
      sender: { type: "unknown" as const },
      membership: {
        action: "left" as const,
        subject: {
          type: "coworker" as const,
          id: "cow-1",
          name: "Jamal",
        },
      },
    };

    const merged = mergeMessagesWithStreamOverlay(
      [chat, emptyBody, joined, left],
      [],
    );

    expect(merged.map((row) => row.id)).toEqual(["m1", "m2", "m3"]);
    expect(merged[1]?.membership?.action).toBe("joined");
    expect(merged[2]?.membership?.action).toBe("left");
  });

  it("keeps an empty persisted streaming coworker Thought shell when overlay is idle", () => {
    const chat = message("m1", "2026-07-01T10:00:00.000Z", "@hannah hi");
    const placeholder = {
      ...coworkerMessage("reply_1", "2026-07-01T10:00:01.000Z", ""),
      metadata: {
        streaming: true,
        mention_id: "mention_1",
        reasoning: [{ type: "reasoning", text: "Looked up the room context." }],
      },
    };

    const merged = mergeMessagesWithStreamOverlay([chat, placeholder], []);

    expect(merged.map((row) => row.id)).toEqual(["m1", "reply_1"]);
    expect(merged[1]?.metadata).toEqual(
      expect.objectContaining({ streaming: true }),
    );
  });

  it("keeps a failed mention shell so Failed to reply and Retry can render", () => {
    const chat = message("m1", "2026-07-01T10:00:00.000Z", "@hannah hi");
    const failed = {
      ...coworkerMessage("reply_failed", "2026-07-01T10:00:01.000Z", ""),
      metadata: {
        in_reply_to_message_id: "m1",
        mention_id: "mention_1",
        mention_failed: true,
      },
    };
    const thinking = {
      ...coworkerMessage("reply_2", "2026-07-01T10:00:02.000Z", ""),
      metadata: { streaming: true, mention_id: "mention_2" },
    };

    const idle = mergeMessagesWithStreamOverlay([chat, failed, thinking], []);
    expect(idle.map((row) => row.id)).toEqual([
      "m1",
      "reply_failed",
      "reply_2",
    ]);
    // The row decides Failed to reply / Retry from this flag; it must survive.
    expect(idle[1]?.metadata).toEqual(
      expect.objectContaining({
        mention_failed: true,
        mention_id: "mention_1",
      }),
    );

    const overlay = mergeMessagesWithStreamOverlay(
      [chat, failed],
      [coworkerMessage("stream:reply", "2026-07-01T10:00:03.000Z", "")],
    );
    expect(overlay.map((row) => row.id)).toEqual([
      "m1",
      "reply_failed",
      "stream:reply",
    ]);
  });

  it("keeps a Soko Bot's thinking and failed shells and fills the same row with the answer", () => {
    const chat = message(
      "m1",
      "2026-07-01T10:00:00.000Z",
      "what's on tomorrow?",
    );
    const thinking = {
      ...sokoBotMessage("reply_1", "2026-07-01T10:00:01.000Z", ""),
      metadata: {
        streaming: true,
        mention_id: "mention_1",
        reasoning: [{ type: "reasoning", text: "Reading the calendar" }],
        thought_timing_ms: { start: 1 },
      },
    };
    const failed = {
      ...sokoBotMessage("reply_2", "2026-07-01T10:00:02.000Z", ""),
      metadata: {
        in_reply_to_message_id: "m1",
        mention_id: "mention_2",
        mention_failed: true,
        soko_bot: { turn_id: "turn_2" },
      },
    };

    const live = mergeMessagesWithStreamOverlay([chat, thinking, failed], []);
    expect(live.map((row) => row.id)).toEqual(["m1", "reply_1", "reply_2"]);

    const answered = mergeRoomMessages(live, [
      {
        ...thinking,
        content: "Two meetings tomorrow.",
        metadata: { mention_id: "mention_1", soko_bot: { turn_id: "turn_1" } },
      },
    ]);
    const settled = mergeMessagesWithStreamOverlay(answered, []);
    expect(settled.map((row) => row.id)).toEqual(["m1", "reply_1", "reply_2"]);
    expect(settled[1]?.content).toBe("Two meetings tomorrow.");
  });

  it("still drops an empty Soko Bot row that is not a mention shell", () => {
    const empty = sokoBotMessage("reply_x", "2026-07-01T10:00:01.000Z", "");
    expect(mergeMessagesWithStreamOverlay([empty], [])).toEqual([]);
  });

  it("drops an empty failed coworker row that has no mention_id", () => {
    const chat = message("m1", "2026-07-01T10:00:00.000Z", "@hannah hi");
    const leaked = {
      ...coworkerMessage("reply_leak", "2026-07-01T10:00:01.000Z", ""),
      metadata: { mention_failed: true, in_reply_to_message_id: "m1" },
    };

    const merged = mergeMessagesWithStreamOverlay([chat, leaked], []);

    expect(merged.map((row) => row.id)).toEqual(["m1"]);
  });

  it("drops an empty persisted streaming coworker row that has no mention_id", () => {
    const chat = message("m1", "2026-07-01T10:00:00.000Z", "@hannah hi");
    const leaked = {
      ...coworkerMessage("reply_leak", "2026-07-01T10:00:01.000Z", ""),
      metadata: { streaming: true },
    };

    const merged = mergeMessagesWithStreamOverlay([chat, leaked], []);

    expect(merged.map((row) => row.id)).toEqual(["m1"]);
  });

  it("keeps membership status in history while stream overlay is active", () => {
    const chat = message("m1", "2026-07-01T10:00:00.000Z", "earlier");
    const joined = {
      ...message("m2", "2026-07-01T11:00:00.000Z", ""),
      sender: { type: "unknown" as const },
      membership: {
        action: "joined" as const,
        subject: { type: "user" as const, id: "u-bob", name: "Bob" },
      },
    };
    const streamUser = message("stream:user", "2026-07-01T12:00:00.000Z", "hi");
    const streamAssistant = coworkerMessage(
      "stream:assistant",
      "2026-07-01T12:00:00.001Z",
      "hello",
    );

    const merged = mergeMessagesWithStreamOverlay(
      [chat, joined],
      [streamUser, streamAssistant],
    );

    expect(merged.map((row) => row.id)).toEqual([
      "m1",
      "m2",
      "stream:user",
      "stream:assistant",
    ]);
  });
});

describe("mergeMessagesWithStreamOverlay with a failed coworker turn", () => {
  const BILLING = "Provider account needs billing setup.";
  const quote = {
    messageId: "quoted-1",
    authorName: "Ada",
    snippet: "Launch on Friday",
  };

  /** Core's saved copy of UI message `u1`, with its quote snapshot. */
  function savedTurn(): ChatRoomMessage {
    return {
      ...message("saved-u1", "2026-07-01T12:00:00.000Z", "Hi"),
      quote,
      metadata: { [CLIENT_MESSAGE_ID_METADATA_KEY]: "u1" },
    };
  }

  function failedOverlay(): ChatRoomMessage[] {
    return markFailedCoworkerTurn(
      [message("stream:u1", "2026-07-01T12:00:01.000Z", "Hi")],
      BILLING,
    );
  }

  it("marks the saved row with the same client id and keeps its quote", () => {
    const earlier = message("m0", "2026-07-01T11:00:00.000Z", "earlier");
    const merged = mergeMessagesWithStreamOverlay(
      [earlier, savedTurn()],
      failedOverlay(),
    );

    expect(merged).toHaveLength(2);
    expect(merged[0]?.id).toBe("m0");
    expect(merged[1]).toMatchObject({
      id: "pending:u1",
      content: "Hi",
      quote,
      metadata: {
        client_message_id: "u1",
        outbound_delivery_status: "failed",
        outbound_error: BILLING,
      },
    });
  });

  it("keeps an older same-text message with another client id", () => {
    const older = {
      ...message("saved-old", "2026-07-01T09:00:00.000Z", "Hi"),
      metadata: { [CLIENT_MESSAGE_ID_METADATA_KEY]: "u0" },
    };
    const noClientId = message(
      "saved-legacy",
      "2026-07-01T10:00:00.000Z",
      "Hi",
    );

    // Not saved by Core (e.g. 409 or offline): failed row is appended.
    const merged = mergeMessagesWithStreamOverlay(
      [older, noClientId],
      failedOverlay(),
    );

    expect(merged.map((row) => row.id)).toEqual([
      "saved-old",
      "saved-legacy",
      "pending:u1",
    ]);
    expect(merged[2]?.quote).toBeNull();
  });

  it("shows the saved turn once during Retry and after it settles", () => {
    const older = message("saved-old", "2026-07-01T09:00:00.000Z", "Hi");
    const retrying = mergeMessagesWithStreamOverlay(
      [older, savedTurn()],
      [message("stream:u1", "2026-07-01T12:00:01.000Z", "Hi")],
    );
    expect(retrying.map((row) => row.id)).toEqual(["saved-old", "stream:u1"]);

    const settled = mergeMessagesWithStreamOverlay([older, savedTurn()], []);
    expect(settled.map((row) => row.id)).toEqual(["saved-old", "saved-u1"]);
    expect(settled[1]?.quote).toEqual(quote);
  });
});
