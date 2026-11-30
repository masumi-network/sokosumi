import type { ChatFeedItem, ChatRoomMessage } from "@sokosumi/core-client";
import { describe, expect, it } from "vitest";

import { groupFeedItems, groupFeedPages } from "./group-feed-items";

function item(
  id: string,
  {
    thread = null,
    room = "room-1",
    reason = "mention",
  }: {
    thread?: string | null;
    room?: string;
    reason?: ChatFeedItem["reason"];
  } = {},
): ChatFeedItem {
  return {
    lane: "feed",
    reason,
    before: null,
    room: { id: room, name: room, kind: "channel" },
    message: { id, roomId: room, parentMessageId: thread } as ChatRoomMessage,
  };
}

const ids = (items: ChatFeedItem[]) => items.map((i) => i.message.id);

describe("groupFeedItems", () => {
  // Replies in one Thread read as one conversation, in the order they were
  // written, and stay where the newest reply sits in the Feed.
  it("joins one Thread's replies at the newest, oldest first", () => {
    const groups = groupFeedItems([
      item("r3", { thread: "t1" }),
      item("other"),
      item("r2", { thread: "t1" }),
      item("r1", { thread: "t1" }),
    ]);

    expect(groups.map((g) => ids(g.items))).toEqual([
      ["r1", "r2", "r3"],
      ["other"],
    ]);
  });

  // A card holds one Thread only: another Thread, a Thread id from another
  // room, or a top-level message never joins it.
  it("keeps top-level messages and other Threads apart", () => {
    const groups = groupFeedItems([
      item("a", { thread: "t1" }),
      item("b", { thread: "t2" }),
      item("c", { thread: "t1", room: "room-2" }),
      item("d"),
      item("e"),
    ]);

    expect(groups.map((g) => ids(g.items))).toEqual([
      ["a"],
      ["b"],
      ["c"],
      ["d"],
      ["e"],
    ]);
  });

  // The card shows one reason; a mention must not hide behind a weaker one.
  it("takes the strongest reason in a Thread", () => {
    const [group] = groupFeedItems([
      item("r2", { thread: "t1", reason: "answer" }),
      item("r1", { thread: "t1", reason: "mention" }),
    ]);

    expect(group?.reason).toBe("mention");
  });

  // An older Core sends no reason; a reply that has one still shows it.
  it("keeps a reason when another reply has none", () => {
    const noReason = {
      ...item("r2", { thread: "t1" }),
      reason: undefined as unknown as ChatFeedItem["reason"],
    };
    const [group] = groupFeedItems([
      noReason,
      item("r1", { thread: "t1", reason: "asked" }),
    ]);

    expect(group?.reason).toBe("asked");
  });
});

describe("groupFeedPages", () => {
  // Show more must add its replies where the reader is, at the end. Joining
  // them to a card higher up moves content the reader already passed.
  it("keeps a later page's replies out of an earlier page's card", () => {
    const groups = groupFeedPages([
      [item("r3", { thread: "t1" }), item("other")],
      [item("r2", { thread: "t1" }), item("r1", { thread: "t1" })],
    ]);

    expect(groups.map((g) => ids(g.items))).toEqual([
      ["r3"],
      ["other"],
      ["r1", "r2"],
    ]);
    // Two cards of one Thread still need their own React keys.
    expect(new Set(groups.map((g) => g.key)).size).toBe(3);
  });
});
