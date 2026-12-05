import type { ChatRoomMessage } from "@sokosumi/core-client";
import { describe, expect, it, vi } from "vitest";

import {
  loadAllThreadReplies,
  threadDocumentFileName,
  threadDocumentMarkdown,
  threadDocumentStore,
} from "./thread-document";

const ADA = "0190c7e4-0000-7000-8000-000000000001";

function message(
  id: string,
  createdAt: string,
  content: string,
  overrides: Partial<ChatRoomMessage> = {},
): ChatRoomMessage {
  return {
    id,
    roomId: "room-1",
    parentMessageId: id === "parent" ? null : "parent",
    content,
    createdAt: new Date(createdAt),
    deletedAt: null,
    membership: null,
    groupNameChange: null,
    sender: { type: "user", user: { id: "u-1", name: "Ada" } },
    ...overrides,
  } as ChatRoomMessage;
}

const parent = message(
  "parent",
  "2026-12-01T09:00:00Z",
  "## Launch plan for Friday\nWho does what?",
);

function markdown(replies: ChatRoomMessage[]) {
  return threadDocumentMarkdown({
    parent,
    replies,
    names: new Map([[ADA, "Ada Lovelace"]]),
    threadUrl: "https://app.test/chat/rooms/room-1?message=parent",
    labels: { openThread: "Open the thread", fallbackTitle: "Chat thread" },
    formatTime: (date) => date.toISOString().slice(11, 16),
  }).markdown;
}

describe("threadDocumentMarkdown", () => {
  it("writes the parent and every reply in time order with author and time", () => {
    const text = markdown([
      message("r2", "2026-12-01T09:20:00Z", "I take the post", {
        sender: {
          type: "coworker",
          coworker: { id: "c-1", name: "Writer" },
        } as ChatRoomMessage["sender"],
      }),
      message("r1", "2026-12-01T09:10:00Z", `Thanks @${ADA}:ada-lovelace`),
    ]);

    expect(text).toBe(
      [
        "[Open the thread](https://app.test/chat/rooms/room-1?message=parent)",
        "",
        "**Ada** · 09:00",
        "",
        "## Launch plan for Friday\nWho does what?",
        "",
        "**Ada** · 09:10",
        "",
        "Thanks @Ada Lovelace",
        "",
        "**Writer** · 09:20",
        "",
        "I take the post",
        "",
      ].join("\n"),
    );
  });

  it("leaves out deleted replies and repeats of one reply", () => {
    const text = markdown([
      message("r1", "2026-12-01T09:10:00Z", "kept"),
      message("r1", "2026-12-01T09:10:00Z", "kept"),
      message("r2", "2026-12-01T09:11:00Z", "gone", {
        deletedAt: new Date("2026-12-01T09:12:00Z"),
      }),
    ]);

    expect(text.match(/kept/g)).toHaveLength(1);
    expect(text).not.toContain("gone");
  });

  it("takes the title from the parent's first line, not as a heading", () => {
    const { title, markdown: text } = threadDocumentMarkdown({
      parent,
      replies: [],
      threadUrl: "https://app.test/t",
      labels: { openThread: "Open", fallbackTitle: "Chat thread" },
      formatTime: () => "09:00",
    });

    expect(title).toBe("Launch plan for Friday");
    expect(text).not.toMatch(/^# /m);
  });

  it("falls back to a plain title when the parent has no words", () => {
    const { title, markdown: text } = threadDocumentMarkdown({
      parent: message("parent", "2026-12-01T09:00:00Z", "  \n> \n"),
      replies: [],
      threadUrl: "https://app.test/t",
      labels: { openThread: "Open", fallbackTitle: "Chat thread" },
      formatTime: () => "09:00",
    });

    expect(title).toBe("Chat thread");
    expect(text.startsWith("[Open](https://app.test/t)\n")).toBe(true);
  });
});

describe("threadDocumentFileName", () => {
  it("names the file after the title and day, without path characters", () => {
    expect(threadDocumentFileName("Q4: plan / budget?", "2026-12-04")).toBe(
      "Q4 plan budget 2026-12-04.md",
    );
  });

  it("numbers a second try and caps a long title", () => {
    expect(threadDocumentFileName("a".repeat(200), "2026-12-04", 2)).toBe(
      `${"a".repeat(60)} 2026-12-04 (2).md`,
    );
  });
});

describe("loadAllThreadReplies", () => {
  it("follows the cursor until the last page", async () => {
    const load = vi
      .fn()
      .mockResolvedValueOnce({ messages: [parent], nextCursor: "c1" })
      .mockResolvedValueOnce({ messages: [parent], nextCursor: null });

    await expect(loadAllThreadReplies(load)).resolves.toHaveLength(2);
    expect(load).toHaveBeenNthCalledWith(1, undefined);
    expect(load).toHaveBeenNthCalledWith(2, "c1");
  });

  it("fails rather than saving part of a thread that never ends", async () => {
    const load = vi
      .fn()
      .mockResolvedValue({ messages: [parent], nextCursor: "again" });

    await expect(loadAllThreadReplies(load, 3)).rejects.toThrow();
    expect(load).toHaveBeenCalledTimes(3);
  });
});

describe("threadDocumentStore", () => {
  it("saves to organization Files only from channels every member can join", () => {
    for (const discoverability of ["public", "external"] as const) {
      expect(
        threadDocumentStore(
          { kind: "channel", discoverability, organizationId: "org-1" },
          "org-1",
        ),
      ).toEqual({ scope: "org", organizationId: "org-1" });
    }
  });

  it("offers no save where organization Files would reach people outside the chat", () => {
    for (const room of [
      { kind: "channel", discoverability: "private", organizationId: "org-1" },
      { kind: "channel", discoverability: "matched", organizationId: "org-1" },
      { kind: "direct", discoverability: null, organizationId: "org-1" },
    ] as const) {
      expect(threadDocumentStore(room, "org-1")).toBeNull();
    }
  });

  it("saves a chat outside any organization to the reader's own Files", () => {
    expect(
      threadDocumentStore(
        { kind: "direct", discoverability: null, organizationId: null },
        null,
      ),
    ).toEqual({ scope: "me" });
  });

  it("offers no save on a visit from another workspace, whose Files would refuse it", () => {
    const publicChannel = {
      kind: "channel",
      discoverability: "public",
      organizationId: "org-b",
    } as const;
    expect(threadDocumentStore(publicChannel, "org-a")).toBeNull();
    expect(threadDocumentStore(publicChannel, null)).toBeNull();
    expect(
      threadDocumentStore(
        { kind: "direct", discoverability: null, organizationId: null },
        "org-a",
      ),
    ).toBeNull();
    expect(threadDocumentStore(publicChannel, "org-b")).toEqual({
      scope: "org",
      organizationId: "org-b",
    });
  });
});
