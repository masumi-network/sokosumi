import { beforeEach, describe, expect, it, vi } from "vitest";

const { findMany } = vi.hoisted(() => ({
  findMany: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    chatRoomMessage: { findMany },
  },
}));

import {
  attachmentsNotedIn,
  buildRoomMentionPrompt,
  loadRoomContextMessages,
  roomMessagePromptText,
  withAttachmentNote,
} from "./chat-room-mention-context";

describe("buildRoomMentionPrompt", () => {
  it("returns the bare mention block when there is no context", () => {
    const prompt = buildRoomMentionPrompt({
      roomName: "general",
      senderName: "Patrick",
      content: "@hannah what's up?",
      isThreadReply: false,
      contextMessages: [],
    });

    expect(prompt).toBe(
      "Patrick mentioned you in #general:\n\n@hannah what's up?",
    );
  });

  it("prefixes recent messages with a CONTEXT block, oldest first", () => {
    const prompt = buildRoomMentionPrompt({
      roomName: "general",
      senderName: "Patrick",
      content: "@hannah summarize this",
      isThreadReply: false,
      contextMessages: [
        { senderName: "Andreas", isCoworker: false, content: "First message" },
        { senderName: "Hannah", isCoworker: true, content: "Second\nmessage" },
      ],
    });

    expect(prompt).toBe(
      [
        "CONTEXT (last 2 messages in #general):",
        "- Andreas: First message",
        "- Hannah (AI coworker): Second message",
        "",
        "Patrick mentioned you in #general:",
        "",
        "@hannah summarize this",
      ].join("\n"),
    );
  });

  it("labels soko bot senders as personal assistants, not unnamed humans", () => {
    const prompt = buildRoomMentionPrompt({
      roomName: "general",
      senderName: "Patrick",
      content: "@soko pick this up",
      isThreadReply: false,
      contextMessages: [
        {
          senderName: "Soko Bot",
          isCoworker: false,
          isSokoBot: true,
          content: "I already replied",
        },
      ],
    });

    expect(prompt).toContain(
      "- Soko Bot (personal assistant): I already replied",
    );
  });

  it("labels thread replies instead of claiming a mention", () => {
    const prompt = buildRoomMentionPrompt({
      roomName: "general",
      senderName: "Patrick",
      content: "sounds good, go ahead",
      isThreadReply: true,
      contextMessages: [],
    });

    expect(prompt).toBe(
      "Patrick wrote to you in a thread in #general:\n\nsounds good, go ahead",
    );
  });

  it("truncates oversized context messages", () => {
    const prompt = buildRoomMentionPrompt({
      roomName: "general",
      senderName: "Patrick",
      content: "@hannah tldr?",
      isThreadReply: false,
      contextMessages: [
        { senderName: "Andreas", isCoworker: false, content: "x".repeat(800) },
      ],
    });

    expect(prompt).toContain(`- Andreas: ${"x".repeat(500)}…`);
    expect(prompt).not.toContain("x".repeat(501));
  });
});

describe("roomMessagePromptText", () => {
  const quote = { authorName: "Alice", snippet: "Launch risk is\nthe vendor." };

  it("is the message as typed when nothing is quoted", () => {
    expect(roomMessagePromptText("what do you think?", null)).toBe(
      "what do you think?",
    );
  });

  it("puts the quoted message above the sender's words", () => {
    expect(roomMessagePromptText("what do you think?", quote)).toBe(
      "> Alice: Launch risk is the vendor.\n\nwhat do you think?",
    );
  });

  it("is the quoted message alone when the body is empty", () => {
    expect(roomMessagePromptText("  ", quote)).toBe(
      "> Alice: Launch risk is the vendor.",
    );
  });

  it("names the files of the quoted message", () => {
    expect(
      roomMessagePromptText("who can handle this?", {
        authorName: "Alice",
        snippet: "",
        attachments: [{ fileName: "a.png" }, { fileName: "b.png" }],
      }),
    ).toBe("> Alice: (attached: a.png, b.png)\n\nwho can handle this?");
  });
});

describe("loadRoomContextMessages", () => {
  beforeEach(() => {
    findMany.mockReset();
  });

  it("puts a quote-only message in context as the quoted text", async () => {
    findMany.mockResolvedValue([
      {
        content: "",
        metadata: {
          quote: {
            messageId: "quoted-a",
            authorName: "Alice",
            snippet: "Launch risk is the vendor.",
          },
        },
        senderUser: { name: "Bob" },
        senderCoworker: null,
        senderSokoBot: null,
      },
    ]);

    const rows = await loadRoomContextMessages({
      roomId: "room-a",
      messageId: "mention-a",
      createdAt: new Date("2026-09-18T12:00:00.000Z"),
      threadRootId: null,
    });

    expect(rows).toEqual([
      {
        senderName: "Bob",
        isCoworker: false,
        isSokoBot: false,
        content: "> Alice: Launch risk is the vendor.",
      },
    ]);
  });

  it("leaves out empty bot replies, still thinking or failed, but keeps people's", async () => {
    findMany.mockResolvedValue([]);

    await loadRoomContextMessages({
      roomId: "room-a",
      messageId: "mention-a",
      createdAt: new Date("2026-12-28T01:10:00.000Z"),
      threadRootId: null,
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          NOT: { content: "", senderUserId: null },
        }),
      }),
    );
  });
});

describe("withAttachmentNote", () => {
  const url =
    "https://abc.public.blob.vercel-storage.com/users/u-1/chats/01a0f500-0000-7000-8000-000000000001/1-sign-in-x7Yq.png";

  it("names the chat attachments and how to save them", () => {
    const content = `post this\n![1-sign-in.png](${url})`;
    expect(withAttachmentNote(content, content)).toBe(
      `${content}\n\nAttached to this message (save one to Files with upload_file and its link as attachmentUrl):\n- 1-sign-in.png: ${url}`,
    );
  });

  it("reads the attachments back from the prompt around them", () => {
    const content = `post this\n![a: b.png](${url})`;
    const prompt = `CONTEXT\n- Ada: old\n\n${withAttachmentNote(content, content)}\n\nPage: Calendar`;
    expect(attachmentsNotedIn(prompt)).toEqual([{ name: "a: b.png", url }]);
    expect(attachmentsNotedIn(content)).toEqual([]);
  });

  it("leaves a message without attachments alone", () => {
    expect(withAttachmentNote("hi [site](https://sokosumi.com)", "hi")).toBe(
      "hi [site](https://sokosumi.com)",
    );
  });
});
