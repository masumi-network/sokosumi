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
/** Most chats one import uploads; the newest this many start ticked. */
export const CHATGPT_IMPORT_MAX_CHATS = 200;
/**
 * Largest file read: the whole file is held in memory. A real export's
 * `conversations.json` stays well under this; zips with many images may not,
 * and the dialog then asks for the unzipped `conversations.json`.
 */
export const CHATGPT_EXPORT_MAX_BYTES = 300 * 1024 * 1024;

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isExportConversation(value: unknown): value is Json & {
  mapping: Json;
} {
  return isObject(value) && isObject(value.mapping);
}

function text(value: unknown) {
  return typeof value === "string" ? value : undefined;
}

function exportDate(value: unknown): Date | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0)
    return null;
  const date = new Date(value * 1000);
  return Number.isNaN(date.getTime()) ? null : date;
}

function isImagePart(part: unknown) {
  return isObject(part) && /image/.test(text(part.content_type) ?? "");
}

function readConversation(
  raw: Json & { mapping: Json },
  index: number,
): ChatgptConversation {
  const conversation: ChatgptConversation = {
    id: text(raw.conversation_id) ?? text(raw.id) ?? String(index),
    title: (text(raw.title) ?? "").trim(),
    createdAt: exportDate(raw.create_time),
    turns: [],
    skippedAttachments: 0,
  };
  // The chat as last shown: current_node back to the root. Older edits and
  // regenerations sit on other branches and are left out.
  const seen = new Set<string>();
  let id = text(raw.current_node);
  while (id && !seen.has(id)) {
    const node = raw.mapping[id];
    if (!isObject(node)) break;
    seen.add(id);
    id = text(node.parent);
    const message = isObject(node.message) ? node.message : {};
    const author = isObject(message.author) ? message.author : {};
    const content = isObject(message.content) ? message.content : {};
    const metadata = isObject(message.metadata) ? message.metadata : {};
    const parts = Array.isArray(content.parts) ? content.parts : [];
    const role = author.role;
    if (metadata.is_visually_hidden_from_conversation === true) continue;
    const isTurn = role === "user" || role === "assistant";
    // Files people attached (PDFs, sheets, images) and images a tool drew are
    // only counted. An uploaded image is both a part and an attachment, so
    // the larger of the two counts each file once.
    const objects = parts.filter((part) =>
      isTurn ? typeof part !== "string" : isImagePart(part),
    ).length;
    const attached = Array.isArray(metadata.attachments)
      ? metadata.attachments.length
      : 0;
    conversation.skippedAttachments += Math.max(objects, attached);
    const type = content.content_type;
    if (!isTurn || (type !== "text" && type !== "multimodal_text")) continue;
    const texts = parts.filter((part) => typeof part === "string");
    const joined = texts.join("\n\n").trim();
    if (joined) conversation.turns.unshift({ role, text: joined });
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

const pad = (n: number) => String(n).padStart(2, "0");

/** The reader's calendar day, matching the date the import list shows. */
function isoDate(date: Date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The reader's clock time; a dot, since Files names can't hold a colon. */
function localTime(date: Date) {
  return `${pad(date.getHours())}.${pad(date.getMinutes())}`;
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

/**
 * One Markdown file per chat in the ChatGPT folder, ready for Files upload.
 * A name comes from the chat alone (its day, time and title), so a second
 * import of the same chat lands on the same name and is skipped, while two
 * different chats never share one across imports.
 */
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
    const stamp = conversation.createdAt
      ? `${isoDate(conversation.createdAt)} ${localTime(conversation.createdAt)}`
      : conversation.id.slice(0, 8);
    const base = `${stamp} ${title}`;
    let name = `${base}.md`;
    for (let n = 2; taken.has(name.toLowerCase()); n += 1) {
      name = `${base} (${n}).md`;
    }
    taken.add(name.toLowerCase());
    return {
      file: new File(
        [chatgptConversationMarkdown(conversation, labels)],
        name,
        { type: "text/markdown" },
      ),
      path: `${CHATGPT_IMPORT_FOLDER}/${name}`,
    };
  });
}

export type ChatgptExportRead =
  | { kind: "chats"; conversations: ChatgptConversation[] }
  | { kind: "notAnExport" }
  | { kind: "tooBig" };

/** The chats in a picked export zip or its `conversations.json`. */
export async function readChatgptExport(
  file: File,
): Promise<ChatgptExportRead> {
  if (file.size > CHATGPT_EXPORT_MAX_BYTES) return { kind: "tooBig" };
  try {
    let json: string;
    if (file.name.toLowerCase().endsWith(".json")) {
      json = await file.text();
    } else {
      const { default: JSZip } = await import("jszip");
      const zip = await JSZip.loadAsync(file);
      const entry = zip.file(/(^|\/)conversations\.json$/)[0];
      if (!entry) return { kind: "notAnExport" };
      json = await entry.async("string");
    }
    const conversations = parseChatgptConversations(JSON.parse(json));
    return conversations
      ? { kind: "chats", conversations }
      : { kind: "notAnExport" };
  } catch {
    return { kind: "notAnExport" };
  }
}
