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

const LABELS = { you: "You", chatgpt: "ChatGPT" };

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
  it("writes the date and one labelled section per turn, no heading", () => {
    const [conversation] = parsed([CONVERSATION]);
    expect(chatgptConversationMarkdown(conversation, LABELS)).toBe(
      "2025-12-01\n\n**You**\n\nPlan our launch\n\n**ChatGPT**\n\nWeek 1: tease.\n",
    );
  });
});

describe("chatgptConversationEntries", () => {
  it("names a chat by its title alone inside the ChatGPT folder, with unsafe characters dropped", () => {
    const [a] = parsed([{ ...CONVERSATION, title: "Plan: Q1 / Q2?" }]);
    const [entry] = chatgptConversationEntries([a], LABELS);
    expect(entry.path).toBe("ChatGPT/Plan Q1 Q2.md");
    expect(entry.file.type).toBe("text/markdown");
  });

  it("adds the chat id only when the export holds another chat with that title", () => {
    const [x, y, other] = parsed([
      { ...CONVERSATION, id: "6f1e2a90-aaaa", create_time: 1_764_590_400 },
      { ...CONVERSATION, id: "0b7c3d11-bbbb", create_time: 1_764_590_409 },
      { ...CONVERSATION, id: "c4d5e6f7-cccc", title: "Pricing" },
    ]).sort((p, q) => p.id.localeCompare(q.id));
    const all = [x, y, other];
    // Imported in separate batches from the same export, they stay apart.
    const first = chatgptConversationEntries([x], LABELS, all)[0].path;
    const second = chatgptConversationEntries([y], LABELS, all)[0].path;
    expect([first, second]).toEqual([
      "ChatGPT/Launch plan (0b7c3d11).md",
      "ChatGPT/Launch plan (6f1e2a90).md",
    ]);
    expect(chatgptConversationEntries([other], LABELS, all)[0].path).toBe(
      "ChatGPT/Pricing.md",
    );
  });

  it("numbers the same chat picked twice in one import", () => {
    const [a] = parsed([CONVERSATION]);
    expect(
      chatgptConversationEntries([a, a], LABELS, [a]).map((e) => e.path),
    ).toEqual(["ChatGPT/Launch plan.md", "ChatGPT/Launch plan 2.md"]);
  });

  it("gives a chat the same name on retry, whatever the reader's zone or language", () => {
    const [chat] = parsed([{ ...CONVERSATION, title: "" }]);
    const here = chatgptConversationEntries([chat], LABELS)[0].path;
    process.env.TZ = "Pacific/Auckland";
    const there = chatgptConversationEntries([chat], {
      you: "Du",
      chatgpt: "ChatGPT",
    })[0].path;
    expect(there).toBe(here);
    expect(here).toBe("ChatGPT/ChatGPT.md");
  });

  it("keeps an id with separators or odd characters inside one file name", () => {
    const [odd, blank] = parsed([
      { ...CONVERSATION, id: "folder/a:..\\b", create_time: 2 },
      { ...CONVERSATION, id: "///", create_time: 1 },
    ]);
    const all = [odd, blank];
    expect(chatgptConversationEntries(all, LABELS).map((e) => e.path)).toEqual([
      "ChatGPT/Launch plan (folderab).md",
      "ChatGPT/Launch plan (chat).md",
    ]);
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
      read?.kind === "chats" && read.conversations.map((c) => c.id),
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

  it("stops inflating a small zip whose conversations.json expands past the cap", async () => {
    const zip = new JSZip();
    const padded = { ...CONVERSATION, title: "x".repeat(20_000) };
    zip.file("conversations.json", JSON.stringify([padded]));
    const file = new File(
      [await zip.generateAsync({ type: "blob", compression: "DEFLATE" })],
      "export.zip",
    );
    expect(file.size).toBeLessThan(5_000);
    expect(await readChatgptExport(file, undefined, 5_000)).toEqual({
      kind: "tooBig",
    });
    expect(await readChatgptExport(file, undefined, 50_000)).toMatchObject({
      kind: "chats",
    });
  });

  it("returns nothing once the read is aborted", async () => {
    const zip = new JSZip();
    zip.file("conversations.json", JSON.stringify([CONVERSATION]));
    const file = new File([await zip.generateAsync({ type: "blob" })], "e.zip");
    const controller = new AbortController();
    controller.abort();
    expect(await readChatgptExport(file, controller.signal)).toBeNull();
  });

  it("refuses a file too big to hold in memory without reading it", async () => {
    const huge = new File(["[]"], "export.zip");
    Object.defineProperty(huge, "size", {
      value: CHATGPT_EXPORT_MAX_BYTES + 1,
    });
    expect(await readChatgptExport(huge)).toEqual({ kind: "tooBig" });
  });
});
