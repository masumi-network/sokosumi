import type { ChatRoom, ChatRoomMessage } from "@sokosumi/core-client";
import {
  chatMessageTextWithNames,
  isSelfJoinableChannelDiscoverability,
} from "@sokosumi/utils";
import { messageSender } from "@/app/chat/components/room-helpers";
import { isRoomStatusMessage } from "@/app/chat/utils/room-status-message";
import type { DriveWorkspaceStore } from "@/lib/utils/drive-file-list.client";

const TITLE_MAX_LENGTH = 80;
const FILE_TITLE_MAX_LENGTH = 60;
/** Pages of 100 replies: a thread longer than this fails instead of saving a part. */
const MAX_THREAD_PAGES = 50;

/** The parent's first line that has words, without its Markdown marks. */
function threadTitle(text: string, fallback: string): string {
  for (const line of text.split("\n")) {
    const words = line.replace(/^[\s#>*+-]+/, "").trim();
    if (words) {
      return words.length > TITLE_MAX_LENGTH
        ? `${words.slice(0, TITLE_MAX_LENGTH - 1).trimEnd()}…`
        : words;
    }
  }
  return fallback;
}

/**
 * A thread as one Markdown Document: a link back to the thread, then the
 * parent and every reply in time order with author and time. The title, from
 * the parent's first line, names the file. Deleted and room status messages
 * are left out.
 */
export function threadDocumentMarkdown(input: {
  parent: ChatRoomMessage;
  replies: readonly ChatRoomMessage[];
  names?: ReadonlyMap<string, string>;
  threadUrl: string;
  labels: { openThread: string; fallbackTitle: string };
  formatTime: (date: Date) => string;
}): { title: string; markdown: string } {
  const { parent, names, labels } = input;
  const replies = [
    ...new Map(input.replies.map((reply) => [reply.id, reply])).values(),
  ].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  );
  const messages = [parent, ...replies].filter(
    (message) => message.deletedAt == null && !isRoomStatusMessage(message),
  );
  const title = threadTitle(
    chatMessageTextWithNames(parent.content, names),
    labels.fallbackTitle,
  );

  // No heading: the Document page shows the file name, which carries the title.
  const lines = [`[${labels.openThread}](${input.threadUrl})`, ""];
  for (const message of messages) {
    lines.push(
      `**${messageSender(message).name}** · ${input.formatTime(new Date(message.createdAt))}`,
      "",
      chatMessageTextWithNames(message.content, names),
      "",
    );
  }
  return { title, markdown: lines.join("\n") };
}

/** A Files name from the Document's title and day; `attempt` numbers a retry after a name clash. */
export function threadDocumentFileName(
  title: string,
  day: string,
  attempt = 1,
): string {
  const safe = title
    .replace(/[\p{Cc}/\\:*?"<>|#%]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, FILE_TITLE_MAX_LENGTH)
    .trim();
  const suffix = attempt > 1 ? ` (${attempt})` : "";
  return `${safe ? `${safe} ` : ""}${day}${suffix}.md`;
}

/** Every reply of a thread, page after page, rather than only what the panel loaded. */
export async function loadAllThreadReplies(
  loadPage: (
    cursor: string | undefined,
  ) => Promise<{ messages: ChatRoomMessage[]; nextCursor: string | null }>,
  maxPages = MAX_THREAD_PAGES,
): Promise<ChatRoomMessage[]> {
  const messages: ChatRoomMessage[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const result = await loadPage(cursor);
    messages.push(...result.messages);
    if (!result.nextCursor) return messages;
    cursor = result.nextCursor;
  }
  throw new Error("Thread has more replies than can be saved at once");
}

/**
 * Where a thread may be saved: Files whose readers can all read the thread
 * already, in the active workspace (Drive accepts uploads only there), or null
 * when no such Files exists. Organization Files is open to every member, so
 * only channels every member can join qualify; a chat outside any organization
 * goes to the reader's own Files.
 */
export function threadDocumentStore(
  room: Pick<ChatRoom, "kind" | "discoverability" | "organizationId">,
  activeOrganizationId: string | null,
): DriveWorkspaceStore | null {
  if ((room.organizationId ?? null) !== activeOrganizationId) return null;
  if (!room.organizationId) return { scope: "me" };
  return room.kind === "channel" &&
    isSelfJoinableChannelDiscoverability(room.discoverability)
    ? { scope: "org", organizationId: room.organizationId }
    : null;
}
