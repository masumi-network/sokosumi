import type { DriveUploadEntry } from "@/lib/utils/drive-folder-upload";

/**
 * Reads the data export ChatGPT emails people (Settings → Data controls →
 * Export data): a zip whose `conversations.json` holds every chat as a tree
 * of messages, edits and regenerations being sibling branches.
 */

export interface ChatgptTurn {
  role: "user" | "assistant";
  text: string;
}

export interface ChatgptConversation {
  id: string;
  title: string;
  createdAt: Date | null;
  turns: ChatgptTurn[];
  /** Images and files in the chat; only text is imported. */
  skippedAttachments: number;
}

export interface ChatgptMarkdownLabels {
  you: string;
  chatgpt: string;
  untitled: string;
}

export const CHATGPT_IMPORT_FOLDER = "ChatGPT";

interface ExportNode {
  parent?: string | null;
  message?: {
    author?: { role?: string };
    content?: { content_type?: string; parts?: unknown[] };
    metadata?: { is_visually_hidden_from_conversation?: boolean };
  } | null;
}

interface ExportConversation {
  id?: string;
  conversation_id?: string;
  title?: string | null;
  create_time?: number | null;
  current_node?: string;
  mapping: Record<string, ExportNode>;
}

function isExportConversation(value: unknown): value is ExportConversation {
  return (
    typeof value === "object" &&
    value !== null &&
    "mapping" in value &&
    typeof value.mapping === "object" &&
    value.mapping !== null
  );
}

function readConversation(
  raw: ExportConversation,
  index: number,
): ChatgptConversation {
  const conversation: ChatgptConversation = {
    id: raw.conversation_id ?? raw.id ?? String(index),
    title: (raw.title ?? "").trim(),
    createdAt: raw.create_time ? new Date(raw.create_time * 1000) : null,
    turns: [],
    skippedAttachments: 0,
  };
  // The chat as last shown: current_node back to the root. Older edits and
  // regenerations sit on other branches and are left out.
  const seen = new Set<string>();
  let id = raw.current_node;
  while (id && !seen.has(id) && raw.mapping[id]) {
    seen.add(id);
    const { message, parent } = raw.mapping[id];
    id = parent ?? undefined;
    const role = message?.author?.role;
    const type = message?.content?.content_type;
    if (
      (role !== "user" && role !== "assistant") ||
      (type !== "text" && type !== "multimodal_text") ||
      message?.metadata?.is_visually_hidden_from_conversation
    ) {
      continue;
    }
    const texts: string[] = [];
    for (const part of message?.content?.parts ?? []) {
      if (typeof part === "string") texts.push(part);
      else conversation.skippedAttachments += 1;
    }
    const text = texts.join("\n\n").trim();
    if (text) conversation.turns.unshift({ role, text });
  }
  return conversation;
}

/** Chats with at least one turn, newest first; null when it isn't an export. */
export function parseChatgptConversations(
  json: unknown,
): ChatgptConversation[] | null {
  if (!Array.isArray(json)) return null;
  if (json.length > 0 && !json.some(isExportConversation)) return null;
  return json
    .filter(isExportConversation)
    .map(readConversation)
    .filter((conversation) => conversation.turns.length > 0)
    .sort(
      (a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0),
    );
}

/** The reader's calendar day, matching the date the import list shows. */
function isoDate(date: Date | null) {
  if (!date) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function chatgptConversationMarkdown(
  conversation: ChatgptConversation,
  labels: ChatgptMarkdownLabels,
): string {
  const lines = [`# ${conversation.title || labels.untitled}`];
  if (conversation.createdAt) lines.push(isoDate(conversation.createdAt));
  for (const turn of conversation.turns) {
    lines.push(
      `**${turn.role === "user" ? labels.you : labels.chatgpt}**`,
      turn.text,
    );
  }
  return `${lines.join("\n\n")}\n`;
}

/** One Markdown file per chat in the ChatGPT folder, ready for Files upload. */
export function chatgptConversationEntries(
  conversations: readonly ChatgptConversation[],
  labels: ChatgptMarkdownLabels,
): DriveUploadEntry[] {
  const taken = new Set<string>();
  return conversations.map((conversation) => {
    const title =
      conversation.title
        .replace(/[\\/:*?"<>|#%\u0000-\u001f]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 80)
        .trim() || labels.untitled;
    const base = [isoDate(conversation.createdAt), title]
      .filter(Boolean)
      .join(" ");
    let name = `${base}.md`;
    for (let n = 2; taken.has(name.toLowerCase()); n += 1) {
      name = `${base} (${n}).md`;
    }
    taken.add(name.toLowerCase());
    return {
      file: new File(
        [chatgptConversationMarkdown(conversation, labels)],
        name,
        {
          type: "text/markdown",
        },
      ),
      path: `${CHATGPT_IMPORT_FOLDER}/${name}`,
    };
  });
}

/**
 * The chats in a picked export zip or its `conversations.json`; null when
 * the file holds no ChatGPT conversations.
 */
export async function readChatgptExport(
  file: File,
): Promise<ChatgptConversation[] | null> {
  try {
    let text: string;
    if (file.name.toLowerCase().endsWith(".json")) {
      text = await file.text();
    } else {
      const { default: JSZip } = await import("jszip");
      const zip = await JSZip.loadAsync(file);
      const entry = zip.file(/(^|\/)conversations\.json$/)[0];
      if (!entry) return null;
      text = await entry.async("string");
    }
    return parseChatgptConversations(JSON.parse(text));
  } catch {
    return null;
  }
}
