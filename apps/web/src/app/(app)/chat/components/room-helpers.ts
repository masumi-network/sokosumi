import type {
  ChatRoom,
  ChatRoomCoworkerParticipant,
  ChatRoomMessage,
  ChatRoomMessageSender,
  ChatRoomPresence,
  ChatRoomSokoBotParticipant,
  ChatRoomUserParticipant,
} from "@sokosumi/core-client";
import {
  buildRoomQuoteSnippetParts,
  CHAT_ROOM_MESSAGE_CONTENT_COUNT_VISIBLE_AT,
  CHAT_ROOM_MESSAGE_CONTENT_MAX_LENGTH,
  CHAT_ROOM_MESSAGE_CONTENT_TOO_LONG_MESSAGE,
  type ChannelLinkTarget,
  type ChatRoomQuoteAttachment,
  compareByDisplayNameThenId,
  formatParticipantNameList,
  linkifyChannelLinksInMarkdown,
} from "@sokosumi/utils";
import { isPersistedMentionThoughtShell } from "@/app/chat/utils/coworker-thought";
import { isRoomStatusMessage } from "@/app/chat/utils/room-status-message";
import type { ComposerChannelOption } from "@/components/chat/composer-suggestions";
import type {
  MentionSuggestionGroup,
  NormalizedMention,
} from "@/components/ui/mention-textarea-utils";
import { parseMentions, slugifyMentionValue } from "@/lib/utils/mention-parser";
import { chatRoomHref } from "../utils/chat-route-base";
import type { RoomTranscriptRenderRow } from "../utils/room-transcript-ranges";

/**
 * Room markdown density: zero default paragraph margin so single-block
 * messages stay tight, but restore vertical gap between consecutive `<p>`
 * nodes so blank lines (`\n\n` after send) stay visible.
 */
export const ROOM_MESSAGE_MARKDOWN_CLASSNAME =
  "text-base! md:text-sm! prose-p:my-0 [&_p+p]:mt-3 prose-p:leading-6 prose-ul:my-1 prose-ol:my-1 prose-pre:my-2";

export const ROOM_QUOTE_MARKDOWN_CLASSNAME =
  "prose-p:my-0 [&_p+p]:mt-2 prose-p:leading-5 prose-ul:my-0 prose-ol:my-0 prose-pre:my-0";

/**
 * WebKit stops painting a line-clamped quote after its fourth line but still
 * sizes the box to every block child (the snippet's Markdown paragraphs,
 * lists and code), leaving a tall empty card above "More" on iOS. The
 * ceiling is four `leading-5` lines plus three `[&_p+p]:mt-2` gaps, the
 * tallest a correct four-line clamp can be, so it only bites in that case.
 */
export const ROOM_QUOTE_CLAMP_CLASSNAME = "line-clamp-4 max-h-[6.5rem]";

/**
 * Collapsed preview height for primary message bodies (taller than quotes).
 * A height, not line-clamp: Chromium's line-clamp skips lines inside tables
 * and code blocks, so bodies made of them never collapsed. 16 lines at 24px.
 */
export const MESSAGE_BODY_CLAMP_CLASS = "max-h-96 overflow-hidden";

export interface DirectParticipantPreview {
  id: string;
  name: string;
  detail: string | null;
  image: string | null;
  presence: ChatRoomPresence;
  kind: "human" | "coworker" | "sokoBot";
}

/** Shared hover / roster shape for humans, marketplace coworkers, and PAs. */
export type ChatParticipantHoverProfile =
  | {
      kind: "human";
      id: string;
      name: string;
      email: string;
      image: string | null;
      presence: ChatRoomPresence;
    }
  | {
      kind: "coworker";
      id: string;
      name: string;
      slug: string;
      caption: string | null;
      image: string | null;
      presence: ChatRoomPresence;
    }
  | {
      kind: "sokoBot";
      id: string;
      name: string;
      caption: string | null;
      image: string | null;
      avatarSeed: string | null;
      /** The live SVG avatar's code; absent until the bot has one. */
      avatarCode?: string | null;
      presence: ChatRoomPresence;
    };

export type RoomParticipantPreview = ChatParticipantHoverProfile;

export type MessageSenderProfile =
  | ChatParticipantHoverProfile
  | {
      kind: "unknown";
      name: string;
      image: null;
    };

/** Catalog / chip key for room-wide @all. Not a user UUID. */
export const ROOM_MENTION_ALL_ID = "all" as const;

/** Slug half of the persist token `@all:all`. */
export const ROOM_MENTION_ALL_SLUG = "all" as const;

/** Persist form written by the wysiwyg serializer (`@key:slug`). */
export const ROOM_MENTION_ALL_TOKEN = "@all:all" as const;

export function isRoomMentionAllId(id: string): boolean {
  return id === ROOM_MENTION_ALL_ID;
}

/** Display names for composer hydrate chips. Picker catalog stays separate. */
export function composerMentionDisplayNames({
  usersById,
  usersBySlug,
  coworkersById,
  coworkersBySlug,
  sokoBotsById,
  sokoBotsBySlug,
  mentionCatalog,
}: {
  usersById?: Map<string, { name: string }>;
  usersBySlug?: Map<string, { name: string }>;
  coworkersById?: Map<string, { name: string }>;
  coworkersBySlug?: Map<string, { name: string }>;
  sokoBotsById?: Map<string, { name: string }>;
  sokoBotsBySlug?: Map<string, { name: string }>;
  mentionCatalog?: Record<string, { value?: string; slug?: string | null }>;
}): { byKey: Map<string, string>; bySlug: Map<string, string> } {
  const byKey = new Map<string, string>();
  const bySlug = new Map<string, string>();

  // Catalog first (@all and picker labels), then roster overwrites so
  // hydrate chips match posted quotes. Same win order as quote preview.
  for (const [key, entry] of Object.entries(mentionCatalog ?? {})) {
    if (!entry.value) continue;
    byKey.set(key, entry.value);
    if (entry.slug) {
      bySlug.set(entry.slug, entry.value);
    }
  }
  for (const [id, user] of usersById ?? []) {
    byKey.set(id, user.name);
  }
  for (const [slug, user] of usersBySlug ?? []) {
    bySlug.set(slug, user.name);
  }
  for (const [id, coworker] of coworkersById ?? []) {
    byKey.set(id, coworker.name);
  }
  for (const [slug, coworker] of coworkersBySlug ?? []) {
    bySlug.set(slug, coworker.name);
  }
  for (const [id, sokoBot] of sokoBotsById ?? []) {
    byKey.set(id, sokoBot.name);
  }
  for (const [slug, sokoBot] of sokoBotsBySlug ?? []) {
    bySlug.set(slug, sokoBot.name);
  }

  return { byKey, bySlug };
}

/** Shared mention-picker payload for humans, coworkers, PAs, and synthetic @all. */
export interface RoomMentionParticipant {
  email?: string;
  kind: "human" | "coworker" | "sokoBot" | "all";
  id: string;
  name: string;
  slug: string;
  image: string | null;
}

/**
 * Synthetic catalog row for the @all picker entry.
 * `label` is the localized display/search value (e.g. "Everyone"); key/slug stay `all`.
 */
export function buildRoomAllMentionRecord(label: string): {
  value: string;
  slug: string;
  data: RoomMentionParticipant;
} {
  return {
    value: label,
    slug: ROOM_MENTION_ALL_SLUG,
    data: {
      kind: "all",
      id: ROOM_MENTION_ALL_ID,
      name: label,
      slug: ROOM_MENTION_ALL_SLUG,
      image: null,
    },
  };
}

/**
 * Partition filtered room mention suggestions into People (humans + @all)
 * and Coworkers. Omits empty sections. Preserves within-section filter order.
 */
export function partitionRoomMentionSuggestions(
  filtered: NormalizedMention<RoomMentionParticipant>[],
  labels: {
    peopleLabel: string;
    coworkersLabel: string;
    personalAssistantsLabel: string;
  },
): MentionSuggestionGroup<RoomMentionParticipant>[] {
  const people: NormalizedMention<RoomMentionParticipant>[] = [];
  const coworkers: NormalizedMention<RoomMentionParticipant>[] = [];
  const sokoBots: NormalizedMention<RoomMentionParticipant>[] = [];

  for (const mention of filtered) {
    if (mention.data?.kind === "coworker") {
      coworkers.push(mention);
    } else if (mention.data?.kind === "sokoBot") {
      sokoBots.push(mention);
    } else {
      // human | all | missing kind → People (safe fallback for humans-shaped rows)
      people.push(mention);
    }
  }

  const groups: MentionSuggestionGroup<RoomMentionParticipant>[] = [];
  if (people.length > 0) {
    groups.push({
      id: "people",
      label: labels.peopleLabel,
      items: people,
    });
  }
  if (coworkers.length > 0) {
    groups.push({
      id: "coworkers",
      label: labels.coworkersLabel,
      items: coworkers,
    });
  }
  if (sokoBots.length > 0) {
    groups.push({
      id: "soko-bots",
      label: labels.personalAssistantsLabel,
      items: sokoBots,
    });
  }
  return groups;
}

export function appendComposerBlock(value: string, block: string): string {
  if (!value.trim()) {
    return block;
  }

  const trimmedRight = value.trimEnd();
  return `${trimmedRight}\n${block}`;
}

/**
 * Build POST message content from composer text + attachment chips.
 * Chips stay out of the textarea; markdown links are appended on send.
 */
export function buildRoomComposerMessageContent(
  value: string,
  attachments: readonly { fileName: string; url: string }[],
  formatAttachmentMarkdown: (fileName: string, url: string) => string,
): string {
  const text = value.trimEnd();
  if (attachments.length === 0) {
    return text.trim();
  }

  const attachmentMarkdown = attachments
    .map((attachment) =>
      formatAttachmentMarkdown(attachment.fileName, attachment.url),
    )
    .join("");

  if (!text.trim()) {
    return attachmentMarkdown.trimEnd();
  }

  return appendComposerBlock(text, attachmentMarkdown).trimEnd();
}

export function isRoomComposerEmpty(
  value: string,
  attachments: readonly unknown[],
): boolean {
  return value.trim().length === 0 && attachments.length === 0;
}

export function isRoomComposerContentOverLimit(content: string): boolean {
  return content.length > CHAT_ROOM_MESSAGE_CONTENT_MAX_LENGTH;
}

export function isRoomComposerContentCountVisible(content: string): boolean {
  return content.length >= CHAT_ROOM_MESSAGE_CONTENT_COUNT_VISIBLE_AT;
}

/**
 * User-facing copy when a too-long send still hit Core (client guard missed).
 * Maps the shared English API reason onto the i18n composer string.
 */
export function formatRoomComposerTooLongFailure(
  storedError: string | null | undefined,
  contentLength: number,
  t: (key: string, values?: { count: number; max: number }) => string,
): string {
  if (storedError === CHAT_ROOM_MESSAGE_CONTENT_TOO_LONG_MESSAGE) {
    return t("composerTooLong", {
      count: contentLength,
      max: CHAT_ROOM_MESSAGE_CONTENT_MAX_LENGTH,
    });
  }
  return storedError?.trim() || t("Outbound.failed");
}

/** Filename used when the user opts in to recover an over-limit draft as a file. */
export const ROOM_COMPOSER_OVERFLOW_MARKDOWN_FILENAME = "message.md";

/**
 * Opt-in recovery: turn the composer draft into a markdown File.
 * Callers must not invoke this on paste or submit — only from an explicit
 * control after the too-long error is shown.
 */
export function createRoomComposerOverflowMarkdownFile(content: string): File {
  return new File([content], ROOM_COMPOSER_OVERFLOW_MARKDOWN_FILENAME, {
    type: "text/markdown",
  });
}

export function appendMessage(
  messages: ChatRoomMessage[],
  nextMessage: ChatRoomMessage,
): ChatRoomMessage[] {
  if (messages.some((message) => message.id === nextMessage.id)) {
    return messages;
  }
  return [...messages, nextMessage];
}

export function toggleId(
  ids: string[],
  id: string,
  checked: boolean,
): string[] {
  if (checked) {
    return ids.includes(id) ? ids : [...ids, id];
  }
  return ids.filter((item) => item !== id);
}

/** Slack-like gap before a same-sender burst starts a new full header. */
export const MESSAGE_GROUP_GAP_MS = 5 * 60 * 1000;

/** Pending composer quote (author + snippet snapshot for the dismissible chip). */
export interface PendingRoomQuote {
  messageId: string;
  authorName: string;
  snippet: string;
  attachments: ChatRoomQuoteAttachment[];
  /** Source room when the quoted message is not in the room being composed in. */
  roomId?: string;
}

export function pendingQuoteFromMessage(
  message: ChatRoomMessage,
): PendingRoomQuote {
  const { snippet, attachments } = buildRoomQuoteSnippetParts(message.content);
  return {
    messageId: message.id,
    authorName: messageSender(message).name,
    snippet,
    attachments,
  };
}

export function messageSender(message: ChatRoomMessage): MessageSenderProfile {
  return senderProfile(message.sender);
}

/** A message sender or thread replier, resolved for an avatar and a name. */
export function senderProfile(
  sender: ChatRoomMessageSender,
): MessageSenderProfile {
  if (sender.type === "user") {
    const user = sender.user;
    return {
      kind: "human",
      id: user.id,
      name: user.name,
      email: user.email,
      image: user.image,
      presence: user.presence,
    };
  }
  if (sender.type === "coworker") {
    const coworker = sender.coworker;
    return {
      kind: "coworker",
      id: coworker.id,
      name: coworker.name,
      slug: coworker.slug,
      caption: coworker.caption,
      image: coworker.image,
      presence: coworker.presence,
    };
  }
  if (sender.type === "sokoBot") {
    const sokoBot = sender.sokoBot;
    return {
      kind: "sokoBot",
      id: sokoBot.id,
      name: sokoBot.name,
      caption: sokoBot.caption,
      image: sokoBot.image,
      avatarSeed: sokoBot.avatarSeed,
      avatarCode: sokoBot.avatarCode ?? null,
      presence: sokoBot.presence,
    };
  }
  return {
    kind: "unknown",
    name: sender.type === "system" ? sender.name : "Unknown",
    image: null,
  };
}

/** Stable sender identity for grouping; null when identity is unknown. */
export function messageSenderKey(message: ChatRoomMessage): string | null {
  return senderKey(message.sender);
}

/** Stable identity of a sender or thread replier; null when unknown. */
export function senderKey(sender: ChatRoomMessageSender): string | null {
  if (sender.type === "user") {
    return `user:${sender.user.id}`;
  }
  if (sender.type === "coworker") {
    return `coworker:${sender.coworker.id}`;
  }
  if (sender.type === "sokoBot") {
    return `sokoBot:${sender.sokoBot.id}`;
  }
  return null;
}

/** How far back the live faces look; older bot messages keep the still picture. */
const LIVE_FACE_LOOKBACK = 200;

/**
 * The rows that show a Soko Bot's face live, one per bot: the header of its
 * newest message group (continuations draw no face), mapped to whether its
 * newest message is still being written. Older bot rows keep the still picture,
 * so a long room costs one WebGL draw per bot.
 */
export function liveSokoBotFaces(
  rows: readonly RoomTranscriptRenderRow[],
  localCalendarReady: boolean,
): Map<string, boolean> {
  const faces = new Map<string, boolean>();
  const found = new Set<string>();
  const streamingOf = new Map<string, boolean>();
  for (
    let i = rows.length - 1;
    i >= Math.max(0, rows.length - LIVE_FACE_LOOKBACK);
    i--
  ) {
    const row = rows[i];
    if (row?.kind !== "message") continue;
    const key = messageSenderKey(row.message);
    if (!key?.startsWith("sokoBot:") || found.has(key)) continue;
    if (!streamingOf.has(key)) {
      streamingOf.set(
        key,
        row.message.id.startsWith("stream:") ||
          isPersistedMentionThoughtShell(row.message.metadata),
      );
    }
    // The same rule the row uses to drop its face (rooms-client).
    const daySeparator =
      localCalendarReady &&
      (!row.dayPreviousMessage ||
        messageDayKey(row.dayPreviousMessage.createdAt) !==
          messageDayKey(row.message.createdAt));
    const continuation =
      localCalendarReady &&
      !daySeparator &&
      isMessageContinuation(row.previousMessage, row.message);
    if (continuation) continue;
    faces.set(row.message.id, streamingOf.get(key) ?? false);
    found.add(key);
  }
  return faces;
}

/** Faces on a thread reply bar. Core caps `threadRepliers` at the same. */
export const THREAD_REPLY_FACE_CAP = 3;

/**
 * True when `current` should render as a Slack-style continuation of `previous`
 * (omit avatar / name / wall-clock; group header time covers the burst).
 */
export function isMessageContinuation(
  previous: ChatRoomMessage | undefined,
  current: ChatRoomMessage,
  options?: { gapMs?: number },
): boolean {
  if (!previous) {
    return false;
  }

  // Room status rows are not chat bubbles; never continue across them.
  if (isRoomStatusMessage(previous) || isRoomStatusMessage(current)) {
    return false;
  }

  const previousKey = messageSenderKey(previous);
  const currentKey = messageSenderKey(current);
  if (!previousKey || !currentKey || previousKey !== currentKey) {
    return false;
  }

  if (messageDayKey(previous.createdAt) !== messageDayKey(current.createdAt)) {
    return false;
  }

  const gapMs = options?.gapMs ?? MESSAGE_GROUP_GAP_MS;
  const previousTime = new Date(previous.createdAt).getTime();
  const currentTime = new Date(current.createdAt).getTime();
  if (
    !Number.isFinite(previousTime) ||
    !Number.isFinite(currentTime) ||
    currentTime < previousTime ||
    currentTime - previousTime >= gapMs
  ) {
    return false;
  }

  return true;
}

/**
 * Local calendar day bucket. Runtime-TZ sensitive — gate separator insertion
 * with `useClientLocalCalendarReady()` so SSR (UTC) and hydrate agree.
 */
export function messageDayKey(value: Date | string): string {
  return new Date(value).toDateString();
}

export function getDirectRoomParticipants(
  room: ChatRoom,
  currentUserId: string,
): DirectParticipantPreview[] {
  const humans = room.userMembers
    .filter((member) => member.id !== currentUserId)
    .map((member) => ({
      id: member.id,
      name: member.name || member.email,
      detail: member.email,
      image: member.image,
      presence: member.presence,
      kind: "human" as const,
    }))
    .toSorted(compareByDisplayNameThenId);

  const coworkers = room.coworkerMembers
    .map((coworker) => ({
      id: coworker.id,
      name: coworker.name,
      detail: coworker.caption,
      image: coworker.image,
      presence: coworker.presence,
      kind: "coworker" as const,
    }))
    .toSorted(compareByDisplayNameThenId);

  const sokoBots = room.sokoBotMembers
    .map((sokoBot) => ({
      id: sokoBot.id,
      name: sokoBot.name,
      detail: sokoBot.caption,
      image: sokoBot.image,
      presence: sokoBot.presence,
      kind: "sokoBot" as const,
    }))
    .toSorted(compareByDisplayNameThenId);

  return [...humans, ...coworkers, ...sokoBots];
}

/**
 * Coworker 1:1 DM — room stream owns the assistant reply (not mention POST).
 * Matches Core skip-mention: exactly one user + one coworker, no sokoBot.
 */
export function isCoworkerOnlyDirectRoom(room: {
  kind: string;
  userMembers: { id?: string; userId?: string }[];
  coworkerMembers: {
    id?: string;
    coworkerId?: string;
  }[];
  sokoBotMembers?: { id?: string; sokoBotId?: string }[];
}): boolean {
  return (
    room.kind === "direct" &&
    room.coworkerMembers.length === 1 &&
    room.userMembers.length === 1 &&
    (room.sokoBotMembers?.length ?? 0) === 0
  );
}

/**
 * Main composer: coworker 1:1 uses room stream; everyone else message POST.
 * rooms-client must call this (not invent a second predicate).
 */
export function shouldUseCoworkerRoomStream(room: {
  kind: string;
  userMembers: { id?: string; userId?: string }[];
  coworkerMembers: { id?: string; coworkerId?: string }[];
  sokoBotMembers?: { id?: string; sokoBotId?: string }[];
}): boolean {
  return isCoworkerOnlyDirectRoom(room);
}

/** Skills only reach an agent: offer them when a coworker or Soko Bot is in the room. */
export function shouldAllowRoomSkills(room: {
  kind: string;
  userMembers: { id?: string; userId?: string }[];
  coworkerMembers: { id?: string; coworkerId?: string }[];
  sokoBotMembers?: { id?: string; sokoBotId?: string }[];
}): boolean {
  return (
    !shouldUseCoworkerRoomStream(room) &&
    room.coworkerMembers.length + (room.sokoBotMembers?.length ?? 0) > 0
  );
}

/**
 * Thread chrome on room messages.
 * Stream overlays never show threads (ephemeral stream ids).
 */
export function shouldShowChatRoomThreadButton(options: {
  room: {
    kind: string;
    userMembers: { id?: string; userId?: string }[];
    coworkerMembers: { id?: string; coworkerId?: string }[];
  };
  isStreamOverlay: boolean;
  isThinkingShell?: boolean;
}): boolean {
  if (options.isStreamOverlay || options.isThinkingShell) return false;
  return true;
}

/** Direct rooms: @ only when the roster has more than two people (incl. you). */
export function shouldShowRoomMentionShortcut(room: {
  kind: string;
  userMembers: readonly unknown[];
  coworkerMembers: readonly unknown[];
  sokoBotMembers?: readonly unknown[];
}): boolean {
  if (room.kind !== "direct") {
    return true;
  }
  return (
    room.userMembers.length +
      room.coworkerMembers.length +
      (room.sokoBotMembers?.length ?? 0) >
    2
  );
}

/**
 * Offer @all when mentions already work and at least one other human can be
 * notified (room humans excluding the author).
 */
export function shouldIncludeRoomAllMention(
  room: {
    kind: string;
    userMembers: ReadonlyArray<{ id: string }>;
    coworkerMembers: readonly unknown[];
    sokoBotMembers?: readonly unknown[];
  },
  currentUserId: string,
): boolean {
  if (!shouldShowRoomMentionShortcut(room)) {
    return false;
  }
  return room.userMembers.some((member) => member.id !== currentUserId);
}

export function formatDirectParticipantNames(
  participants: DirectParticipantPreview[],
  fallback: string,
): string {
  if (participants.length === 0) {
    return fallback;
  }

  return formatParticipantNameList(
    participants.map((participant) => participant.name),
  );
}

/** Former members of a Direct by the name each is shown under. */
export function getFormerMemberNames(room: ChatRoom): string[] {
  return room.formerUserMembers.map((member) => member.name || member.email);
}

/** `selfLabel` names the Self Direct from the reader's own name. */
export function getRoomDisplayName(
  room: ChatRoom,
  currentUserId: string,
  selfLabel: (name: string) => string,
): string {
  if (room.isSelfDirect) {
    const self = room.userMembers.find((member) => member.id === currentUserId);
    return selfLabel(self?.name || self?.email || room.name);
  }
  if (room.kind !== "direct") {
    return room.name;
  }
  // Core only lets a group Direct carry one, and every member sees the same.
  if (room.groupName) {
    return room.groupName;
  }
  // With nobody else left, name it after who it was with (Former members),
  // never the viewer.
  return formatDirectParticipantNames(
    getDirectRoomParticipants(room, currentUserId),
    formatParticipantNameList(getFormerMemberNames(room)) || room.name,
  );
}

export function getRoomParticipantPreviews(
  room: ChatRoom,
): RoomParticipantPreview[] {
  const humans = room.userMembers
    .map(
      (member): ChatParticipantHoverProfile => ({
        kind: "human",
        id: member.id,
        name: member.name || member.email,
        email: member.email,
        image: member.image,
        presence: member.presence,
      }),
    )
    .toSorted(compareByDisplayNameThenId);

  const coworkers = room.coworkerMembers
    .map(
      (coworker): ChatParticipantHoverProfile => ({
        kind: "coworker",
        id: coworker.id,
        name: coworker.name,
        slug: coworker.slug,
        caption: coworker.caption,
        image: coworker.image,
        presence: coworker.presence,
      }),
    )
    .toSorted(compareByDisplayNameThenId);

  const sokoBots = room.sokoBotMembers
    .map(
      (sokoBot): ChatParticipantHoverProfile => ({
        kind: "sokoBot",
        id: sokoBot.id,
        name: sokoBot.name,
        caption: sokoBot.caption,
        image: sokoBot.image,
        avatarSeed: sokoBot.avatarSeed,
        avatarCode: sokoBot.avatarCode ?? null,
        presence: sokoBot.presence,
      }),
    )
    .toSorted(compareByDisplayNameThenId);

  return [...humans, ...coworkers, ...sokoBots];
}

export function presenceLabel(
  t: (key: "Presence.online" | "Presence.afk" | "Presence.offline") => string,
  presence: ChatRoomPresence,
): string {
  if (presence === "online") {
    return t("Presence.online");
  }
  if (presence === "afk") {
    return t("Presence.afk");
  }
  return t("Presence.offline");
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export interface MentionDirectTarget {
  kind: "human" | "coworker" | "sokoBot";
  id: string;
}

const MENTION_CHIP_CLASSNAME = "text-foreground font-medium whitespace-nowrap";

export type MentionHoverUserLookup = Pick<
  ChatRoomUserParticipant,
  "id" | "name"
> &
  Partial<Pick<ChatRoomUserParticipant, "email" | "image" | "presence">>;

export type UserMentionLookup = Pick<ChatRoomUserParticipant, "id" | "name">;

export function mentionDirectTargetFromAttributes(
  attributes: Record<string, unknown>,
): MentionDirectTarget | null {
  const kindRaw =
    attributes["data-direct-kind"] ??
    attributes.dataDirectKind ??
    attributes["data-directKind"];
  const idRaw =
    attributes["data-direct-id"] ??
    attributes.dataDirectId ??
    attributes["data-directId"];
  const kind = typeof kindRaw === "string" ? kindRaw : null;
  const id = typeof idRaw === "string" ? idRaw : null;
  if ((kind !== "human" && kind !== "coworker" && kind !== "sokoBot") || !id) {
    return null;
  }
  return { kind, id };
}

function humanPresence(value: unknown): ChatRoomPresence {
  if (value === "online" || value === "afk" || value === "offline") {
    return value;
  }
  return "offline";
}

export function chatParticipantProfileForDirectTarget(
  target: MentionDirectTarget,
  lookups: {
    coworkersById: Map<string, ChatRoomCoworkerParticipant>;
    sokoBotsById?: Map<string, ChatRoomSokoBotParticipant>;
    usersById?: Map<string, MentionHoverUserLookup>;
  },
): ChatParticipantHoverProfile | null {
  if (target.kind === "coworker") {
    const coworker = lookups.coworkersById.get(target.id);
    if (!coworker) {
      return null;
    }
    return {
      kind: "coworker",
      id: coworker.id,
      name: coworker.name,
      slug: coworker.slug,
      caption: coworker.caption,
      image: coworker.image,
      presence: coworker.presence,
    };
  }
  if (target.kind === "sokoBot") {
    const sokoBot = lookups.sokoBotsById?.get(target.id);
    if (!sokoBot) {
      return null;
    }
    return {
      kind: "sokoBot",
      id: sokoBot.id,
      name: sokoBot.name,
      caption: sokoBot.caption,
      image: sokoBot.image,
      avatarSeed: sokoBot.avatarSeed,
      avatarCode: sokoBot.avatarCode ?? null,
      presence: sokoBot.presence,
    };
  }
  const user = lookups.usersById?.get(target.id);
  if (!user) {
    return null;
  }
  return {
    kind: "human",
    id: user.id,
    name: user.name,
    email: user.email ?? "",
    image: user.image ?? null,
    presence: humanPresence(user.presence),
  };
}

export function resolveMentionDirectTarget({
  mentionId,
  mentionSlug,
  coworkersById,
  coworkersBySlug,
  sokoBotsById,
  sokoBotsBySlug,
  usersById,
  usersBySlug,
}: {
  mentionId: string;
  mentionSlug: string;
  coworkersById: Map<string, ChatRoomCoworkerParticipant>;
  coworkersBySlug: Map<string, ChatRoomCoworkerParticipant>;
  sokoBotsById?: Map<string, ChatRoomSokoBotParticipant>;
  sokoBotsBySlug?: Map<string, ChatRoomSokoBotParticipant>;
  usersById?: Map<string, MentionHoverUserLookup>;
  usersBySlug?: Map<string, MentionHoverUserLookup>;
}): MentionDirectTarget | null {
  if (isRoomMentionAllId(mentionId)) {
    return null;
  }
  const coworker =
    coworkersById.get(mentionId) ?? coworkersBySlug.get(mentionSlug);
  if (coworker) {
    return { kind: "coworker", id: coworker.id };
  }
  const sokoBot =
    sokoBotsById?.get(mentionId) ?? sokoBotsBySlug?.get(mentionSlug);
  if (sokoBot) {
    return { kind: "sokoBot", id: sokoBot.id };
  }
  const user = usersById?.get(mentionId) ?? usersBySlug?.get(mentionSlug);
  if (!user) {
    return null;
  }
  return { kind: "human", id: user.id };
}

function mentionChipHtml(
  displayName: string,
  target: MentionDirectTarget | null,
): string {
  const label = escapeHtml(`@${displayName}`);
  if (target) {
    return `<span class="${MENTION_CHIP_CLASSNAME}" data-direct-kind="${escapeHtml(target.kind)}" data-direct-id="${escapeHtml(target.id)}">${label}</span>`;
  }
  return `<span class="${MENTION_CHIP_CLASSNAME}">${label}</span>`;
}

export function formatRoomMarkdownMentions({
  content,
  coworkersById,
  coworkersBySlug,
  sokoBotsById,
  sokoBotsBySlug,
  usersById,
  usersBySlug,
  mentionAllLabel = ROOM_MENTION_ALL_ID,
}: {
  content: string;
  coworkersById: Map<string, ChatRoomCoworkerParticipant>;
  coworkersBySlug: Map<string, ChatRoomCoworkerParticipant>;
  sokoBotsById?: Map<string, ChatRoomSokoBotParticipant>;
  sokoBotsBySlug?: Map<string, ChatRoomSokoBotParticipant>;
  usersById?: Map<string, MentionHoverUserLookup>;
  usersBySlug?: Map<string, MentionHoverUserLookup>;
  /** Localized word for the room-wide mention (e.g. "Everyone"); the token stays `@all:all`. */
  mentionAllLabel?: string;
}): string {
  const matches = parseMentions(content);
  if (matches.length === 0) {
    return content;
  }

  let formatted = "";
  let lastIndex = 0;
  for (const match of matches) {
    if (match.start > lastIndex) {
      formatted += content.slice(lastIndex, match.start);
    }
    const coworker =
      coworkersById.get(match.id) ?? coworkersBySlug.get(match.slug);
    const sokoBot =
      sokoBotsById?.get(match.id) ?? sokoBotsBySlug?.get(match.slug);
    const user = usersById?.get(match.id) ?? usersBySlug?.get(match.slug);
    const displayName = isRoomMentionAllId(match.id)
      ? mentionAllLabel
      : (coworker?.name ?? sokoBot?.name ?? user?.name);
    if (displayName) {
      formatted += mentionChipHtml(
        displayName,
        resolveMentionDirectTarget({
          mentionId: match.id,
          mentionSlug: match.slug,
          coworkersById,
          coworkersBySlug,
          sokoBotsById,
          sokoBotsBySlug,
          usersById,
          usersBySlug,
        }),
      );
    } else {
      formatted += content.slice(match.start, match.end);
    }
    lastIndex = match.end;
  }
  if (lastIndex < content.length) {
    formatted += content.slice(lastIndex);
  }

  return formatted;
}

export function mergeMembershipVisibleRooms<T extends Pick<ChatRoom, "id">>(
  pageRooms: readonly T[],
  sidebarRooms: readonly T[],
): T[] {
  const byId = new Map<string, T>();
  for (const room of sidebarRooms) {
    byId.set(room.id, room);
  }
  for (const room of pageRooms) {
    if (!byId.has(room.id)) {
      byId.set(room.id, room);
    }
  }
  return [...byId.values()];
}

function channelPickerOrganizationName(
  room: Pick<ChatRoom, "discoverability" | "myAccess" | "organizationName">,
): string | null {
  if (room.discoverability === "external" || room.myAccess === "guest") {
    return room.organizationName ?? null;
  }
  return null;
}

export function membershipVisibleChannelOptions(
  rooms: readonly Pick<
    ChatRoom,
    | "id"
    | "name"
    | "slug"
    | "kind"
    | "organizationName"
    | "discoverability"
    | "myAccess"
  >[],
): ComposerChannelOption[] {
  const options: ComposerChannelOption[] = [];
  for (const room of rooms) {
    if (room.kind !== "channel" || !room.slug) continue;
    options.push({
      id: room.id,
      name: room.name,
      slug: room.slug,
      organizationName: channelPickerOrganizationName(room),
    });
  }
  return options;
}

export function membershipVisibleChannelLinks(
  rooms: readonly Pick<ChatRoom, "id" | "name" | "slug" | "kind">[],
): ChannelLinkTarget[] {
  const links: ChannelLinkTarget[] = [];
  for (const room of rooms) {
    if (room.kind !== "channel" || !room.slug) continue;
    links.push({
      name: room.name,
      slug: room.slug,
      href: chatRoomHref(room.id),
    });
  }
  return links;
}

export function formatRoomMarkdownContent({
  content,
  coworkersById,
  coworkersBySlug,
  sokoBotsById,
  sokoBotsBySlug,
  usersById,
  usersBySlug,
  channelLinks = [],
  mentionAllLabel,
}: {
  content: string;
  coworkersById: Map<string, ChatRoomCoworkerParticipant>;
  coworkersBySlug: Map<string, ChatRoomCoworkerParticipant>;
  sokoBotsById?: Map<string, ChatRoomSokoBotParticipant>;
  sokoBotsBySlug?: Map<string, ChatRoomSokoBotParticipant>;
  usersById?: Map<string, MentionHoverUserLookup>;
  usersBySlug?: Map<string, MentionHoverUserLookup>;
  channelLinks?: readonly ChannelLinkTarget[];
  mentionAllLabel?: string;
}): string {
  return linkifyChannelLinksInMarkdown(
    formatRoomMarkdownMentions({
      content,
      coworkersById,
      coworkersBySlug,
      sokoBotsById,
      sokoBotsBySlug,
      usersById,
      usersBySlug,
      mentionAllLabel,
    }),
    channelLinks,
  );
}

export function sokoBotMentionSlug(
  sokoBot: Pick<ChatRoomSokoBotParticipant, "id" | "name">,
): string {
  return slugifyMentionValue(sokoBot.name) || sokoBot.id;
}

/**
 * The shared bot whose own room this is, when my latest message there names
 * no one: the bot answers only mentions, so that message gets no reply.
 */
export function unansweredSokoBotOfRoom<
  T extends Pick<ChatRoomSokoBotParticipant, "sharedRoomId">,
>(
  room: { id: string; sokoBotMembers: readonly T[] },
  last: ChatRoomMessage | undefined,
  currentUserId: string,
): T | null {
  if (
    !last ||
    last.deletedAt ||
    last.sender.type !== "user" ||
    last.sender.user.id !== currentUserId ||
    last.mentions.length > 0
  )
    return null;
  return (
    room.sokoBotMembers.find((bot) => bot.sharedRoomId === room.id) ?? null
  );
}
