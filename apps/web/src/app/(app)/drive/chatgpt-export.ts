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
}

export const CHATGPT_IMPORT_FOLDER = "ChatGPT";
/** Most chats one import uploads; the newest this many start ticked. */
export const CHATGPT_IMPORT_MAX_CHATS = 200;
/**
 * Largest file read, and largest `conversations.json` inflated from a zip:
 * both are held in memory. A real export's `conversations.json` stays well
 * under this; zips with many images may not, and the dialog then asks for
 * the unzipped `conversations.json`.
 */
export const CHATGPT_EXPORT_MAX_BYTES = 200 * 1024 * 1024;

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

/** The chat as Markdown. The file name is the Document's title, so no heading. */
export function chatgptConversationMarkdown(
  conversation: ChatgptConversation,
  labels: ChatgptMarkdownLabels,
): string {
  const lines: string[] = [];
  if (conversation.createdAt) lines.push(isoDate(conversation.createdAt));
  for (const turn of conversation.turns) {
    lines.push(
      `**${turn.role === "user" ? labels.you : labels.chatgpt}**`,
      turn.text,
    );
  }
  return `${lines.join("\n\n")}\n`;
}

function fileTitle(conversation: ChatgptConversation) {
  return (
    conversation.title
      .replace(/[\\/:*?"<>|#%\u0000-\u001f]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80)
      .trim() || CHATGPT_IMPORT_FOLDER
  );
}

/**
 * One Markdown file per chat in the ChatGPT folder, ready for Files upload.
 * A chat is named by its title alone, so a second import of it lands on the
 * same name and is skipped. When `among` (the whole export) holds other
 * chats with the same title, each of them also carries its chat id, so they
 * never overwrite or skip one another. Names never depend on the reader's
 * time zone or language.
 */
export function chatgptConversationEntries(
  conversations: readonly ChatgptConversation[],
  labels: ChatgptMarkdownLabels,
  among: readonly ChatgptConversation[] = conversations,
): DriveUploadEntry[] {
  const titleCounts = new Map<string, number>();
  for (const c of among) {
    const key = fileTitle(c).toLowerCase();
    titleCounts.set(key, (titleCounts.get(key) ?? 0) + 1);
  }
  const taken = new Set<string>();
  return conversations.map((conversation) => {
    const title = fileTitle(conversation);
    // ChatGPT ids are UUIDs; keep only letters, digits and dashes so no id
    // can add a folder or a character Files refuses.
    const key =
      conversation.id.replace(/[^A-Za-z0-9-]/g, "").slice(0, 8) || "chat";
    const base =
      (titleCounts.get(title.toLowerCase()) ?? 0) > 1
        ? `${title} (${key})`
        : title;
    let name = `${base}.md`;
    for (let n = 2; taken.has(name.toLowerCase()); n += 1) {
      name = `${base} ${n}.md`;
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

/** The JSZip entry's stream; present at runtime, missing from its types. */
interface InflateStream {
  on(event: "data", listener: (chunk: Uint8Array) => void): InflateStream;
  on(event: "error", listener: (error: Error) => void): InflateStream;
  on(event: "end", listener: () => void): InflateStream;
  resume(): InflateStream;
  pause(): InflateStream;
}

function hasInflateStream(
  entry: object,
): entry is { internalStream(type: "uint8array"): InflateStream } {
  return (
    "internalStream" in entry && typeof entry.internalStream === "function"
  );
}

/**
 * Inflate a zip entry as text, stopping as soon as it passes `max` bytes or
 * `signal` aborts, so a small zip can't expand past the cap.
 */
function inflateText(
  entry: object,
  max: number,
  signal: AbortSignal | undefined,
): Promise<string | "tooBig" | "aborted"> {
  if (!hasInflateStream(entry)) return Promise.resolve("tooBig");
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    const stream = entry.internalStream("uint8array");
    stream
      .on("data", (chunk) => {
        size += chunk.length;
        if (signal?.aborted || size > max) {
          stream.pause();
          resolve(signal?.aborted ? "aborted" : "tooBig");
          return;
        }
        chunks.push(chunk);
      })
      .on("error", reject)
      .on("end", () => {
        const decoder = new TextDecoder();
        resolve(
          chunks.map((c) => decoder.decode(c, { stream: true })).join("") +
            decoder.decode(),
        );
      })
      .resume();
  });
}

/**
 * The chats in a picked export zip or its `conversations.json`; null once
 * `signal` aborts.
 */
export async function readChatgptExport(
  file: File,
  signal?: AbortSignal,
  maxBytes = CHATGPT_EXPORT_MAX_BYTES,
): Promise<ChatgptExportRead | null> {
  if (file.size > maxBytes) return { kind: "tooBig" };
  try {
    let json: string;
    if (file.name.toLowerCase().endsWith(".json")) {
      json = await file.text();
    } else {
      const { default: JSZip } = await import("jszip");
      const zip = await JSZip.loadAsync(file);
      const entry = zip.file(/(^|\/)conversations\.json$/)[0];
      if (!entry) return { kind: "notAnExport" };
      const inflated = await inflateText(entry, maxBytes, signal);
      if (inflated === "aborted") return null;
      if (inflated === "tooBig") return { kind: "tooBig" };
      json = inflated;
    }
    if (signal?.aborted) return null;
    const conversations = parseChatgptConversations(JSON.parse(json));
    return conversations
      ? { kind: "chats", conversations }
      : { kind: "notAnExport" };
  } catch {
    return { kind: "notAnExport" };
  }
}
