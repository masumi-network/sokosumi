import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  CHATGPT_EXPORT_MAX_BYTES,
  chatgptConversationEntries,
  chatgptConversationMarkdown,
  parseChatgptConversations,
  readChatgptExport,
} from "./chatgpt-export";

// File names carry the reader's local day; pin the zone so they read the same everywhere.
const originalTimeZone = process.env.TZ;
beforeEach(() => {
  process.env.TZ = "UTC";
});
afterEach(() => {
  if (originalTimeZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalTimeZone;
});

function node(
  id: string,
  parent: string | null,
  role: string,
  parts: unknown[],
  extra: Record<string, unknown> = {},
) {
  return {
    id,
    parent,
    children: [],
    message: {
      author: { role },
      content: { content_type: "text", parts },
      ...extra,
    },
  };
}

const CONVERSATION = {
  id: "c1",
  title: "Launch plan",
  create_time: 1_764_590_400, // 2025-12-01T12:00:00Z
  current_node: "a2",
  mapping: {
    root: { id: "root", parent: null, children: ["sys"], message: null },
    sys: node("sys", "root", "system", [""]),
    u1: node("u1", "sys", "user", ["Plan our launch"]),
    a1: node("a1", "u1", "assistant", ["Old answer"]),
    a2: node("a2", "u1", "assistant", ["Week 1: tease."]),
  },
};

const LABELS = { you: "You", chatgpt: "ChatGPT", untitled: "Untitled chat" };

function parsed(json: unknown) {
  const conversations = parseChatgptConversations(json);
  if (!conversations) throw new Error("not an export");
  return conversations;
}

describe("parseChatgptConversations", () => {
  it("follows the shown branch from current_node and keeps only You and ChatGPT turns", () => {
    const [conversation] = parsed([CONVERSATION]);
    expect(conversation.title).toBe("Launch plan");
    expect(conversation.createdAt?.toISOString()).toBe(
      "2025-12-01T12:00:00.000Z",
    );
    expect(conversation.turns).toEqual([
      { role: "user", text: "Plan our launch" },
      { role: "assistant", text: "Week 1: tease." },
    ]);
  });

  it("counts images and drops hidden, tool and empty messages", () => {
    const [conversation] = parsed([
      {
        title: "",
        current_node: "t",
        mapping: {
          u: {
            ...node("u", null, "user", [
              { content_type: "image_asset_pointer" },
              "What is this?",
            ]),
          },
          h: node("h", "u", "assistant", ["memo"], {
            metadata: { is_visually_hidden_from_conversation: true },
          }),
          tool: node("tool", "h", "tool", ["search results"]),
          t: node("t", "tool", "assistant", ["  "]),
        },
      },
    ]);
    expect(conversation.title).toBe("");
    expect(conversation.createdAt).toBeNull();
    expect(conversation.turns).toEqual([
      { role: "user", text: "What is this?" },
    ]);
    expect(conversation.skippedAttachments).toBe(1);
  });

  it("skips conversations with no turns, sorts newest first and rejects other JSON", () => {
    const older = { ...CONVERSATION, id: "old", create_time: 1_600_000_000 };
    const empty = { ...CONVERSATION, id: "e", mapping: {}, current_node: "x" };
    const ids = parsed([older, empty, CONVERSATION]).map((c) => c.id);
    expect(ids).toEqual(["c1", "old"]);
    expect(parseChatgptConversations({ not: "a list" })).toBeNull();
    expect(parseChatgptConversations([{ name: "x" }])).toBeNull();
  });

  it("survives a cycle in the parent links", () => {
    const [conversation] = parsed([
      {
        title: "Loop",
        current_node: "a",
        mapping: {
          a: node("a", "b", "assistant", ["A"]),
          b: node("b", "a", "user", ["B"]),
        },
      },
    ]);
    expect(conversation.turns.map((t) => t.text)).toEqual(["B", "A"]);
  });

  it("drops dates and fields of the wrong shape instead of failing later", () => {
    const json = [
      {
        id: 7,
        title: ["not", "text"],
        create_time: 1e20,
        current_node: "a",
        mapping: {
          a: node("a", "u", "assistant", ["Hi back"]),
          u: {
            parent: 3,
            message: {
              author: { role: "user" },
              content: { content_type: "text", parts: "Hello" },
            },
          },
          v: "not a node",
        },
      },
      { ...CONVERSATION, id: "c2", mapping: { a2: "broken" } },
    ];
    const conversations = parsed(json);
    expect(conversations).toHaveLength(1);
    const [conversation] = conversations;
    expect(conversation).toMatchObject({ id: "0", title: "", createdAt: null });
    expect(conversation.turns).toEqual([
      { role: "assistant", text: "Hi back" },
    ]);
    expect(() =>
      chatgptConversationEntries(conversations, LABELS),
    ).not.toThrow();
  });

  it("counts attached files and tool images once each, never their text", () => {
    const [conversation] = parsed([
      {
        ...CONVERSATION,
        current_node: "a",
        mapping: {
          u: node(
            "u",
            null,
            "user",
            [{ content_type: "image_asset_pointer" }, "Read these"],
            {
              metadata: {
                attachments: [{ name: "photo.png" }, { name: "menu.pdf" }],
              },
            },
          ),
          tool: node("tool", "u", "tool", [
            { content_type: "image_asset_pointer" },
            "generated",
          ]),
          a: node("a", "tool", "assistant", ["Done"]),
        },
      },
    ]);
    expect(conversation.turns.map((t) => t.text)).toEqual([
      "Read these",
      "Done",
    ]);
    expect(conversation.skippedAttachments).toBe(3);
  });
});

describe("chatgptConversationMarkdown", () => {
  it("writes a heading, the date and one labelled section per turn", () => {
    const [conversation] = parsed([CONVERSATION]);
    expect(
      chatgptConversationMarkdown(conversation, {
        you: "You",
        chatgpt: "ChatGPT",
        untitled: "Untitled chat",
      }),
    ).toBe(
      "# Launch plan\n\n2025-12-01\n\n**You**\n\nPlan our launch\n\n**ChatGPT**\n\nWeek 1: tease.\n",
    );
  });
});

describe("chatgptConversationEntries", () => {
  it("names files by date, time and title inside the ChatGPT folder, unique and safe", () => {
    const [a] = parsed([{ ...CONVERSATION, title: "Plan: Q1 / Q2?" }]);
    const entries = chatgptConversationEntries([a, a], LABELS);
    expect(entries.map((e) => e.path)).toEqual([
      "ChatGPT/2025-12-01 12.00 Plan Q1 Q2.md",
      "ChatGPT/2025-12-01 12.00 Plan Q1 Q2 (2).md",
    ]);
    expect(entries[0].file.type).toBe("text/markdown");
  });

  it("gives each chat the same name in every import, and same-titled chats different ones", () => {
    const [morning, evening] = parsed([
      { ...CONVERSATION, id: "m", create_time: 1_764_576_000 }, // 08:00Z
      { ...CONVERSATION, id: "e", create_time: 1_764_619_200 }, // 20:00Z
    ]).sort((x, y) => x.id.localeCompare(y.id));
    const first = chatgptConversationEntries([morning], LABELS);
    const again = chatgptConversationEntries([morning], LABELS);
    const other = chatgptConversationEntries([evening], LABELS);
    expect(again[0].path).toBe(first[0].path);
    expect(other[0].path).not.toBe(first[0].path);
  });

  it("names an undated chat by its id", () => {
    const [undated] = parsed([
      { ...CONVERSATION, id: "abcdef123456", create_time: null },
    ]);
    expect(chatgptConversationEntries([undated], LABELS)[0].path).toBe(
      "ChatGPT/abcdef12 Launch plan.md",
    );
  });

  describe("in the reader's time zone", () => {
    it("dates the file by the day the reader saw the chat, as the list does", () => {
      process.env.TZ = "America/Los_Angeles";
      const [late] = parsed([
        { ...CONVERSATION, create_time: 1_764_547_200 }, // 2025-12-01T00:00Z
      ]);
      const [entry] = chatgptConversationEntries([late], LABELS);
      expect(entry.path).toBe("ChatGPT/2025-11-30 16.00 Launch plan.md");
    });
  });
});

describe("readChatgptExport", () => {
  it("reads conversations.json from the export zip", async () => {
    const zip = new JSZip();
    zip.file("conversations.json", JSON.stringify([CONVERSATION]));
    zip.file("chat.html", "<html></html>");
    const file = new File(
      [await zip.generateAsync({ type: "blob" })],
      "export.zip",
      { type: "application/zip" },
    );
    const read = await readChatgptExport(file);
    expect(
      read.kind === "chats" && read.conversations.map((c) => c.id),
    ).toEqual(["c1"]);
  });

  it("reads a picked conversations.json and says when anything else is not an export", async () => {
    const json = new File(
      [JSON.stringify([CONVERSATION])],
      "conversations.json",
    );
    expect(await readChatgptExport(json)).toMatchObject({ kind: "chats" });
    const zip = new JSZip();
    zip.file("notes.txt", "hi");
    const other = new File(
      [await zip.generateAsync({ type: "blob" })],
      "other.zip",
    );
    expect(await readChatgptExport(other)).toEqual({ kind: "notAnExport" });
    expect(await readChatgptExport(new File(["{"], "broken.json"))).toEqual({
      kind: "notAnExport",
    });
  });

  it("refuses a file too big to hold in memory without reading it", async () => {
    const huge = new File(["[]"], "export.zip");
    Object.defineProperty(huge, "size", {
      value: CHATGPT_EXPORT_MAX_BYTES + 1,
    });
    expect(await readChatgptExport(huge)).toEqual({ kind: "tooBig" });
  });
});
