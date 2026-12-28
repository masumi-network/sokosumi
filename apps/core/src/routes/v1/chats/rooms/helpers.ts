import type { Prisma } from "@sokosumi/database";
import {
  buildRoomQuoteSnippetParts,
  CHANNEL_SLUG_MAX_LENGTH,
  canQuoteIntoRoom,
  channelNameFromSlug,
  formatParticipantNameList,
  isSelfJoinableChannelDiscoverability,
  MAX_LISTED_CHAT_REACTION_REACTORS,
  sanitizeChannelSlug,
} from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";
import {
  buildCoworkerNonEmptyBaseUrlWhere,
  buildCoworkerUsableInWorkspaceWhere,
  hasNonEmptyBaseUrl,
} from "@/helpers/access-control";
import {
  chatResultDescriptors,
  RESULT_SNAPSHOTS_KEY,
} from "@/helpers/chat-result-metadata";
import {
  publicChatRoomMessageMetadata,
  readUnfurlsFromMetadata,
} from "@/helpers/chat-room-message-unfurl-metadata";
import { badRequest, conflict, forbidden, notFound } from "@/helpers/error";
import { resolveMemberOrganizationById } from "@/helpers/organization";
import { isOrganizationOwnerOrAdmin } from "@/helpers/organization-role";
import { isDirectKeyUniqueConstraintError } from "@/helpers/prisma";
import {
  sharedSokoBotRoomStateSelect,
  writableAssistantRoomWhere,
} from "@/helpers/shared-soko-bot-room";
import { sokoBotDisplayName } from "@/helpers/soko-bot-display-name";
import { isSharedSokoBot } from "@/helpers/soko-bot-kind";
import { toChatMessageSignalDto } from "@/lib/chat-signals/derive";
import prisma from "@/lib/db/prisma";
import {
  readLegacyBackgroundFailure,
  readLegacyBackgroundFailureSnapshot,
} from "@/lib/soko-bot/background-failure";
import {
  isStandupHostMessage,
  STANDUP_ROOM_NAME,
} from "@/lib/team-standup/standup-text";
import {
  type ChatRoom,
  type ChatRoomMessageQuote,
  type ChatRoomMessageSkill,
  chatRoomSchema,
} from "@/schemas/chat-room.schema";

import {
  assertChatRoomContentMessage,
  readGroupNameChangeFromMetadata,
  readMembershipFromMetadata,
} from "./membership-status";
import {
  DIRECT_PARTICIPANT_KEY_PREFIX,
  formerDirectUserIds,
  isReadOnlyChatRoom,
} from "./read-only-room";
// Type only: `room-unread` imports this module at runtime.
import type { ChatRoomUnreadThreads } from "./room-unread";

import {
  chatRoomSokoBotSelect,
  mapChatRoomSokoBotParticipant,
} from "./soko-bot-participant";

export const chatRoomUserSelect = {
  id: true,
  name: true,
  email: true,
  image: true,
} as const satisfies Prisma.UserSelect;

export const chatRoomCoworkerSelect = {
  id: true,
  name: true,
  slug: true,
  caption: true,
  image: true,
} as const satisfies Prisma.CoworkerSelect;

type ChatRoomPresence = "online" | "afk" | "offline";

/**
 * The active rooms one sidebar shows, as a `ChatRoom` filter (ADR-0059): the
 * active organization's rooms, or with no active organization the Personal
 * ones, plus what shows in every sidebar (External channels, hosted or as a
 * Guest; matched channels; Personal Directs with no coworker or Soko Bot).
 * The caller adds the membership check. One definition, so the list and
 * whatever writes to "the rooms in this sidebar" cannot drift.
 */
export function membershipVisibleActiveRoomWhere(
  organizationId: string | null | undefined,
) {
  return {
    archivedAt: null,
    OR: [
      organizationId
        ? { organizationId }
        : { organizationId: null, kind: "direct" as const },
      ...ROOMS_SHOWN_EVERYWHERE,
    ],
  };
}

const ROOMS_SHOWN_EVERYWHERE = [
  { kind: "channel" as const, discoverability: "external" as const },
  {
    organizationId: null,
    kind: "channel" as const,
    discoverability: "matched" as const,
  },
  {
    organizationId: null,
    kind: "direct" as const,
    coworkerMembers: { none: {} },
    sokoBotMembers: { none: {} },
  },
];

/**
 * The live rooms another workspace shows and this one's sidebar does not: the
 * complement of `membershipVisibleActiveRoomWhere` (ADR-0061). The caller adds
 * the membership check.
 *
 * Not a `NOT` over that filter's `OR`: `organizationId` is nullable, and SQL's
 * `NOT (NULL = 'org')` is not true, so it would drop every personal room.
 */
export function elsewhereActiveRoomWhere(
  organizationId: string | null | undefined,
) {
  return {
    archivedAt: null,
    AND: [
      organizationId
        ? { OR: [{ organizationId: null }, { NOT: { organizationId } }] }
        : { NOT: { organizationId: null, kind: "direct" as const } },
      // The same trap: a channel's `discoverability` is nullable, and a NULL one
      // would answer the `NOT` below with NULL and lose the room.
      {
        OR: [
          { kind: "channel" as const, discoverability: null },
          { NOT: { OR: ROOMS_SHOWN_EVERYWHERE } },
        ],
      },
    ],
  };
}

export const chatRoomInclude = {
  sharedSokoBot: sharedSokoBotRoomStateSelect,
  userMembers: {
    include: {
      user: { select: chatRoomUserSelect },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  },
  coworkerMembers: {
    include: {
      coworker: { select: chatRoomCoworkerSelect },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  },
  sokoBotMembers: {
    include: {
      sokoBot: { select: chatRoomSokoBotSelect },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  },
  /**
   * Room read receipts (plus `markedUnreadAt` so callers that already loaded
   * the room can read the viewer's private sidebar flag without a second
   * `chatRoomReadState` query). `mapChatRoom` only reads `lastReadAt` for room
   * read receipts — a reader's private `markedUnreadAt` is never exposed to
   * other members.
   */
  readStates: {
    select: { userId: true, lastReadAt: true, markedUnreadAt: true },
  },
} as const satisfies Prisma.ChatRoomInclude;

/** Faces on a thread parent's reply bar. */
const MAX_THREAD_REPLIERS = 3;
/**
 * Newest replies scanned for distinct repliers. An approximation: in a thread
 * longer than this, someone whose only replies are older than the scan is
 * left out, and the order is by first reply within the scan. Threads are
 * short; an exact `DISTINCT ON` is the upgrade.
 */
const THREAD_REPLIER_SCAN = 12;

export const chatRoomMessageInclude = {
  senderUser: { select: chatRoomUserSelect },
  senderCoworker: { select: chatRoomCoworkerSelect },
  senderSokoBot: { select: chatRoomSokoBotSelect },
  mentionsAsSource: {
    select: {
      id: true,
      coworkerId: true,
      sokoBotId: true,
      status: true,
      responseMessageId: true,
    },
    orderBy: { createdAt: "asc" },
  },
  reactions: {
    select: {
      emoji: true,
      userId: true,
      user: { select: { id: true, name: true } },
    },
    orderBy: { createdAt: "asc" },
  },
  // Unique per (room, message): at most one row.
  pins: { select: { pinnedAt: true } },
  // Soft-deleted replies stay in the DB (tombstones) but must not inflate
  // threadReplyCount / threadLastReplyAt — same rule as getChatRoomThreadAggregates.
  // The newest few feed threadLastReplyAt and threadRepliers.
  replies: {
    where: { deletedAt: null },
    select: {
      createdAt: true,
      senderUser: { select: chatRoomUserSelect },
      senderCoworker: { select: chatRoomCoworkerSelect },
      senderSokoBot: { select: chatRoomSokoBotSelect },
    },
    orderBy: { createdAt: "desc" },
    take: THREAD_REPLIER_SCAN,
  },
  // One row per message: Jev's tags, corrections oldest first.
  signal: {
    select: {
      state: true,
      probabilities: true,
      addressedUserIds: true,
      commitmentDueAt: true,
      loopClosedAt: true,
      loopTaskId: true,
      corrections: {
        select: { tag: true, applies: true },
        orderBy: { updatedAt: "asc" },
      },
    },
  },
} as const satisfies Prisma.ChatRoomMessageInclude;

export type ChatRoomWithMembers = Prisma.ChatRoomGetPayload<{
  include: typeof chatRoomInclude;
}>;

type ChatRoomMessageWithSender = Prisma.ChatRoomMessageGetPayload<{
  include: typeof chatRoomMessageInclude;
}> & { threadReplyCount: number };

/**
 * Attach each message's live reply count. Not a `_count` in the include:
 * Prisma compiles that to a `GROUP BY` over every room's messages, joined to
 * the page. One grouped read over these ids uses the parent index instead.
 * Soft-deleted replies stay in the DB as tombstones and are not counted, the
 * same rule as getChatRoomThreadAggregates.
 */
export async function withChatRoomReplyCounts<T extends { id: string }>(
  tx: Prisma.TransactionClient | typeof prisma,
  messages: readonly T[],
): Promise<Array<T & { threadReplyCount: number }>> {
  if (messages.length === 0) return [];
  const groups = await tx.chatRoomMessage.groupBy({
    by: ["parentMessageId"],
    where: {
      parentMessageId: { in: messages.map((message) => message.id) },
      deletedAt: null,
    },
    _count: { _all: true },
  });
  const counts = new Map(
    groups.map((group) => [group.parentMessageId, group._count._all]),
  );
  return messages.map((message) => ({
    ...message,
    threadReplyCount: counts.get(message.id) ?? 0,
  }));
}

/** {@link withChatRoomReplyCounts} for one message. */
export async function withChatRoomReplyCount<T extends { id: string }>(
  tx: Prisma.TransactionClient | typeof prisma,
  message: T,
): Promise<T & { threadReplyCount: number }> {
  const [counted] = await withChatRoomReplyCounts(tx, [message]);
  return counted;
}

/**
 * REST placeholder for human presence (ADR-0003).
 * Live Online/AFK comes from Ably Presence on the client. Self stays online on
 * personalized REST so the viewer never flashes offline before Ably hydrates.
 */
function resolveUserPresence(
  user: Pick<ChatRoomWithMembers["userMembers"][number]["user"], "id">,
  currentUserId?: string,
): ChatRoomPresence {
  if (user.id === currentUserId) {
    return "online";
  }
  return "offline";
}

export interface MapChatRoomAttentionOptions {
  /** The sum: `channelUnreadCount + threadUnreadCount`. */
  unreadCount?: number;
  /** Room unread: top-level messages after Room last-read (ADR-0037). */
  channelUnreadCount?: number;
  /** Thread unread: gated replies after each Thread's Look (ADR-0037). */
  threadUnreadCount?: number;
  /** The room's unread Threads for the sidebar, capped, with the true count. */
  unreadThreads?: ChatRoomUnreadThreads;
  unreadMentionCount?: number;
  /** Unread messages Jev read as asking the viewer something. */
  unreadNeedsYouCount?: number;
  starredAt?: Date | null;
  pinnedMessageCount?: number;
  mutedAt?: Date | null;
  markedUnread?: boolean;
  /** Override caller's room access; otherwise derived from membership row. */
  myAccess?: "member" | "guest";
  /** Host org display name when batch-loaded (Task 5+); null for directs. */
  organizationName?: string | null;
  /** Host org logo when batch-loaded for the sidebar's Workspace tile. */
  organizationLogo?: string | null;
  /** Host org website when batch-loaded for the sidebar's Workspace tile. */
  organizationWebsiteUrl?: string | null;
  /** Other humans on this Direct are Members of the caller's active org. */
  peerInActiveOrganization?: boolean;
  /** Profiles of this Direct's former members, from `loadFormerDirectUserMembers`. */
  formerUserMembers?: ReadonlyArray<FormerDirectUserMember>;
}

function resolveMyAccess(
  room: ChatRoomWithMembers,
  currentUserId: string | undefined,
  override: "member" | "guest" | undefined,
): "member" | "guest" {
  if (override) {
    return override;
  }
  if (!currentUserId) {
    return "member";
  }
  const membership = room.userMembers.find(
    (member) => member.userId === currentUserId,
  );
  return membership?.access === "guest" ? "guest" : "member";
}

export function mapChatRoom(
  room: ChatRoomWithMembers,
  currentUserId?: string,
  attention: MapChatRoomAttentionOptions = {},
) {
  const {
    unreadCount = 0,
    threadUnreadCount = 0,
    // A caller that states only the sum gets it as Room unread. Bold follows
    // this half, so the other default, zero, would quietly stop a row bolding
    // while its total said otherwise.
    channelUnreadCount = Math.max(0, unreadCount - threadUnreadCount),
    unreadThreads = {
      threads: [],
      unreadThreadCount: 0,
      unreadThreadMentionCount: 0,
    },
    unreadMentionCount = 0,
    unreadNeedsYouCount = 0,
    starredAt = null,
    pinnedMessageCount = 0,
    mutedAt = null,
    markedUnread = false,
    myAccess: myAccessOverride,
    organizationName = null,
    organizationLogo,
    organizationWebsiteUrl,
    peerInActiveOrganization = false,
    formerUserMembers = [],
  } = attention;

  const myAccess = resolveMyAccess(room, currentUserId, myAccessOverride);
  // Read times do not cross the organization boundary: a guest viewer on an
  // External channel sees no Room read receipts at all, their own included.
  const lastReadByUserId = new Map<string, Date>(
    myAccess === "guest"
      ? []
      : room.readStates.map((state) => [state.userId, state.lastReadAt]),
  );

  return {
    id: room.id,
    organizationId: room.organizationId,
    organizationName,
    organizationLogo,
    organizationWebsiteUrl,
    name: room.name,
    slug: room.slug,
    kind: room.kind as "channel" | "direct",
    directKey: room.directKey,
    isSelfDirect: isSelfDirectRoom(room),
    isGroupDirect: isGroupDirectRoom(room),
    isReadOnly: isReadOnlyChatRoom(room),
    groupName: room.groupName,
    topic: room.topic,
    discoverability: mapChatRoomDiscoverability(
      room.kind,
      room.discoverability,
    ),
    createdByUserId: room.createdByUserId,
    createdAt: room.createdAt,
    updatedAt: room.updatedAt,
    unreadCount,
    channelUnreadCount,
    threadUnreadCount,
    unreadThreadCount: unreadThreads.unreadThreadCount,
    unreadThreadMentionCount: unreadThreads.unreadThreadMentionCount,
    unreadThreads: unreadThreads.threads,
    unreadMentionCount,
    unreadNeedsYouCount,
    starredAt,
    pinnedMessageCount,
    mutedAt,
    markedUnread,
    peerInActiveOrganization,
    myAccess,
    // Driven by the roster, not by the read-state table: a member who left
    // keeps their row but vanishes from the receipts with no cleanup.
    userMembers: room.userMembers.map((member) => ({
      id: member.user.id,
      name: member.user.name,
      email: member.user.email,
      image: member.user.image ?? null,
      presence: resolveUserPresence(member.user, currentUserId),
      access:
        member.access === "guest" ? ("guest" as const) : ("member" as const),
      lastReadAt: lastReadByUserId.get(member.userId) ?? null,
    })),
    formerUserMembers: formerUserMembers.map((user) => ({
      id: user.id,
      name: user.name,
      email: user.email,
      image: user.image ?? null,
    })),
    coworkerMembers: room.coworkerMembers.map(({ coworker }) => ({
      id: coworker.id,
      name: coworker.name,
      slug: coworker.slug,
      caption: coworker.caption ?? null,
      image: coworker.image ?? null,
      presence: "online" as const,
    })),
    sokoBotMembers: room.sokoBotMembers.map(({ sokoBot }) =>
      mapChatRoomSokoBotParticipant(sokoBot),
    ),
  };
}

function mapChatRoomDiscoverability(
  kind: string,
  discoverability: string | null,
): "public" | "private" | "external" | "matched" | null {
  if (kind === "direct") {
    return null;
  }
  if (discoverability === "public") {
    return "public";
  }
  if (discoverability === "external") {
    return "external";
  }
  if (discoverability === "matched") {
    return "matched";
  }
  return "private";
}

export interface ChatRoomSidebarFlags {
  starredAt: Date | null;
  mutedAt: Date | null;
  markedUnread: boolean;
}

/** Shared Channel pin-list size, keyed by room. Distinct from sidebar Pin. */
export async function getChatRoomPinnedMessageCounts(
  roomIds: string[],
  tx: Prisma.TransactionClient,
): Promise<Map<string, number>> {
  const uniqueRoomIds = [...new Set(roomIds)];
  if (uniqueRoomIds.length === 0) {
    return new Map();
  }
  const grouped = await tx.chatRoomPinnedMessage.groupBy({
    by: ["roomId"],
    where: { roomId: { in: uniqueRoomIds } },
    _count: { _all: true },
  });
  return new Map(grouped.map((row) => [row.roomId, row._count._all]));
}

export async function getChatRoomSidebarFlags(
  roomIds: readonly string[],
  userId: string,
  tx: Prisma.TransactionClient | typeof prisma,
  viewerMemberships?: readonly Pick<
    ChatRoomWithMembers["userMembers"][number],
    "roomId" | "starredAt" | "mutedAt"
  >[],
  viewerReadStates?: readonly {
    roomId: string;
    markedUnreadAt: Date | null;
  }[],
): Promise<Map<string, ChatRoomSidebarFlags>> {
  const uniqueRoomIds = normalizeUniqueStrings(roomIds);
  if (uniqueRoomIds.length === 0) {
    return new Map();
  }

  const [memberships, readStates] = await Promise.all([
    viewerMemberships ??
      tx.chatRoomUserMember.findMany({
        where: {
          userId,
          roomId: { in: uniqueRoomIds },
        },
        select: {
          roomId: true,
          starredAt: true,
          mutedAt: true,
        },
      }),
    viewerReadStates ??
      tx.chatRoomReadState.findMany({
        where: {
          userId,
          roomId: { in: uniqueRoomIds },
        },
        select: {
          roomId: true,
          markedUnreadAt: true,
        },
      }),
  ]);

  const flagged = new Map<string, ChatRoomSidebarFlags>(
    uniqueRoomIds.map((roomId) => [
      roomId,
      { starredAt: null, mutedAt: null, markedUnread: false },
    ]),
  );

  for (const membership of memberships) {
    const current = flagged.get(membership.roomId);
    if (current) {
      current.starredAt = membership.starredAt;
      current.mutedAt = membership.mutedAt;
    }
  }

  for (const readState of readStates) {
    const current = flagged.get(readState.roomId);
    if (current) {
      current.markedUnread = readState.markedUnreadAt != null;
    }
  }

  return flagged;
}

export async function resolvePeerInActiveOrganization(
  room: Pick<
    ChatRoomWithMembers,
    "kind" | "organizationId" | "userMembers" | "coworkerMembers"
  >,
  currentUserId: string,
  activeOrganizationId: string | null,
  tx: Prisma.TransactionClient | typeof prisma,
): Promise<boolean> {
  if (
    !activeOrganizationId ||
    room.kind !== "direct" ||
    room.organizationId !== null ||
    room.coworkerMembers.length > 0
  ) {
    return false;
  }
  const otherUserIds = room.userMembers
    .map((member) => member.user.id)
    .filter((userId) => userId !== currentUserId);
  if (otherUserIds.length === 0) {
    return false;
  }
  const members = await tx.member.findMany({
    where: {
      organizationId: activeOrganizationId,
      userId: { in: otherUserIds },
    },
    select: { userId: true },
  });
  return members.length === otherUserIds.length;
}

export async function getPeerInActiveOrganizationFlags(
  rooms: ChatRoomWithMembers[],
  currentUserId: string,
  activeOrganizationId: string | null,
  tx: Prisma.TransactionClient | typeof prisma,
): Promise<Map<string, boolean>> {
  const flags = new Map<string, boolean>();
  if (!activeOrganizationId) {
    return flags;
  }
  const personalHumanDirects = rooms.filter(
    (room) =>
      room.kind === "direct" &&
      room.organizationId === null &&
      room.coworkerMembers.length === 0,
  );
  const otherUserIds = [
    ...new Set(
      personalHumanDirects.flatMap((room) =>
        room.userMembers
          .map((member) => member.user.id)
          .filter((userId) => userId !== currentUserId),
      ),
    ),
  ];
  if (otherUserIds.length === 0) {
    return flags;
  }
  const members = await tx.member.findMany({
    where: {
      organizationId: activeOrganizationId,
      userId: { in: otherUserIds },
    },
    select: { userId: true },
  });
  const memberIds = new Set(members.map((member) => member.userId));
  for (const room of personalHumanDirects) {
    const others = room.userMembers
      .map((member) => member.user.id)
      .filter((userId) => userId !== currentUserId);
    flags.set(
      room.id,
      others.length > 0 && others.every((userId) => memberIds.has(userId)),
    );
  }
  return flags;
}

/** Extract the viewer's sidebar flags from an already-loaded room. */
export function viewerSidebarFlagsFromRoom(
  room: ChatRoomWithMembers,
  userId: string,
  markedUnreadOverride?: boolean,
): ChatRoomSidebarFlags {
  const membership = room.userMembers.find(
    (member) => member.userId === userId,
  );
  const readState = room.readStates.find((state) => state.userId === userId);
  return {
    starredAt: membership?.starredAt ?? null,
    mutedAt: membership?.mutedAt ?? null,
    markedUnread:
      markedUnreadOverride !== undefined
        ? markedUnreadOverride
        : readState?.markedUnreadAt != null,
  };
}

/** mapChatRoom with per-user pin/mute/markedUnread loaded for the viewer. */
export async function mapChatRoomWithSidebarFlags(
  room: ChatRoomWithMembers,
  userId: string,
  tx: Prisma.TransactionClient | typeof prisma,
  attention: {
    unreadCount?: number;
    channelUnreadCount?: number;
    threadUnreadCount?: number;
    unreadThreads?: ChatRoomUnreadThreads;
    unreadMentionCount?: number;
    unreadNeedsYouCount?: number;
    activeOrganizationId?: string | null;
    organizationName?: string | null;
    sidebarFlags?: ChatRoomSidebarFlags;
  } = {},
) {
  const [
    flagsByRoom,
    pinnedMessageCounts,
    formerUserMembers,
    peerInActiveOrganization,
  ] = await Promise.all([
    attention.sidebarFlags
      ? Promise.resolve(new Map([[room.id, attention.sidebarFlags]]))
      : getChatRoomSidebarFlags([room.id], userId, tx),
    getChatRoomPinnedMessageCounts([room.id], tx),
    loadFormerDirectUserMembers([room], tx),
    resolvePeerInActiveOrganization(
      room,
      userId,
      attention.activeOrganizationId ?? null,
      tx,
    ),
  ]);
  const flags = flagsByRoom.get(room.id);

  return mapChatRoom(room, userId, {
    unreadCount: attention.unreadCount ?? 0,
    channelUnreadCount: attention.channelUnreadCount,
    threadUnreadCount: attention.threadUnreadCount,
    unreadThreads: attention.unreadThreads,
    unreadMentionCount: attention.unreadMentionCount ?? 0,
    unreadNeedsYouCount: attention.unreadNeedsYouCount ?? 0,
    starredAt: flags?.starredAt ?? null,
    pinnedMessageCount: pinnedMessageCounts.get(room.id) ?? 0,
    mutedAt: flags?.mutedAt ?? null,
    markedUnread: flags?.markedUnread ?? false,
    organizationName: attention.organizationName ?? null,
    peerInActiveOrganization,
    formerUserMembers: formerUserMembers.get(room.id),
  });
}

type ChatRoomMessageSenderRow = Pick<
  ChatRoomMessageWithSender,
  "senderUser" | "senderCoworker" | "senderSokoBot"
>;

function mapChatRoomMessageSender(
  row: ChatRoomMessageSenderRow,
  currentUserId?: string,
) {
  if (row.senderUser) {
    return {
      type: "user" as const,
      user: {
        id: row.senderUser.id,
        name: row.senderUser.name,
        email: row.senderUser.email,
        image: row.senderUser.image ?? null,
        presence: resolveUserPresence(row.senderUser, currentUserId),
      },
    };
  }

  if (row.senderCoworker) {
    return {
      type: "coworker" as const,
      coworker: {
        id: row.senderCoworker.id,
        name: row.senderCoworker.name,
        slug: row.senderCoworker.slug,
        caption: row.senderCoworker.caption ?? null,
        image: row.senderCoworker.image ?? null,
        presence: "online" as const,
      },
    };
  }

  if (row.senderSokoBot) {
    return {
      type: "sokoBot" as const,
      sokoBot: mapChatRoomSokoBotParticipant(row.senderSokoBot),
    };
  }

  return { type: "unknown" as const };
}

/**
 * Distinct senders of `replies` in the order they first replied, capped.
 * `replies` arrives newest first (it also feeds threadLastReplyAt), so walk
 * it backwards.
 */
function mapThreadRepliers(
  replies: ChatRoomMessageSenderRow[],
  currentUserId?: string,
) {
  const seen = new Set<string>();
  const repliers: Array<ReturnType<typeof mapChatRoomMessageSender>> = [];
  for (const reply of replies.toReversed()) {
    const replier = mapChatRoomMessageSender(reply, currentUserId);
    const key =
      replier.type === "user"
        ? `user:${replier.user.id}`
        : replier.type === "coworker"
          ? `coworker:${replier.coworker.id}`
          : replier.type === "sokoBot"
            ? `sokoBot:${replier.sokoBot.id}`
            : null;
    if (!key || seen.has(key)) {
      continue;
    }
    seen.add(key);
    repliers.push(replier);
    if (repliers.length === MAX_THREAD_REPLIERS) {
      break;
    }
  }
  return repliers;
}

export function mapChatRoomMessage(
  // `signal` is optional so a message read without it maps as untagged.
  message: Omit<ChatRoomMessageWithSender, "signal"> & {
    signal?: ChatRoomMessageWithSender["signal"];
  },
  currentUserId?: string,
  /**
   * The viewer's unread replies under this parent. Passed in rather than
   * derived: it depends on the viewer's Look baseline and Participant status,
   * which the Prisma include cannot express. Left out of the payload when the
   * caller did not compute it, so a client can tell "none unread" from "not
   * known here" and keep the count it already has.
   */
  threadUnreadReplyCount?: number,
) {
  const sender = isStandupHostMessage(message)
    ? { type: "system" as const, name: STANDUP_ROOM_NAME }
    : mapChatRoomMessageSender(message, currentUserId);

  const reactionCounts = new Map<
    string,
    {
      count: number;
      reactedByCurrentUser: boolean;
      reactors: Array<{ id: string; name: string }>;
    }
  >();
  for (const reaction of message.reactions) {
    const current = reactionCounts.get(reaction.emoji) ?? {
      count: 0,
      reactedByCurrentUser: false,
      reactors: [],
    };
    current.count += 1;
    current.reactedByCurrentUser =
      current.reactedByCurrentUser || reaction.userId === currentUserId;
    if (current.reactors.length < MAX_LISTED_CHAT_REACTION_REACTORS) {
      current.reactors.push({
        id: reaction.user.id,
        name: reaction.user.name,
      });
    }
    reactionCounts.set(reaction.emoji, current);
  }

  const isDeleted = message.deletedAt != null;
  const storedMetadata =
    (message.metadata as Record<string, unknown> | null) ?? null;
  const legacyFailure =
    !isDeleted && message.senderSokoBotId
      ? readLegacyBackgroundFailure(message.content, storedMetadata)
      : null;
  const metadata = legacyFailure?.metadata ?? storedMetadata;
  const quote = isDeleted ? null : readQuoteFromMetadata(metadata);
  const rawQuote = metadata?.quote;
  const publicMetadata =
    quote &&
    rawQuote &&
    typeof rawQuote === "object" &&
    "snippet" in rawQuote &&
    rawQuote.snippet !== quote.snippet
      ? { ...metadata, quote }
      : metadata;

  return {
    id: message.id,
    roomId: message.roomId,
    parentMessageId: message.parentMessageId,
    content: isDeleted ? "" : (legacyFailure?.content ?? message.content),
    createdAt: message.createdAt,
    deletedAt: message.deletedAt ?? null,
    editedAt: isDeleted ? null : (message.editedAt ?? null),
    pinnedAt: isDeleted ? null : (message.pins[0]?.pinnedAt ?? null),
    sender,
    mentions: isDeleted
      ? []
      : message.mentionsAsSource.map((mention) => ({
          id: mention.id,
          coworkerId: mention.coworkerId,
          sokoBotId: mention.sokoBotId ?? null,
          status: mention.status,
          responseMessageId: mention.responseMessageId,
        })),
    reactions: isDeleted
      ? []
      : Array.from(reactionCounts.entries()).map(([emoji, reaction]) => ({
          emoji,
          count: reaction.count,
          reactedByCurrentUser: reaction.reactedByCurrentUser,
          reactors: reaction.reactors,
        })),
    signal: isDeleted ? null : toChatMessageSignalDto(message.signal ?? null),
    threadReplyCount: message.threadReplyCount,
    ...(threadUnreadReplyCount === undefined ? {} : { threadUnreadReplyCount }),
    threadLastReplyAt: message.replies[0]?.createdAt ?? null,
    threadRepliers: mapThreadRepliers(message.replies, currentUserId),
    metadata: isDeleted ? null : publicChatRoomMessageMetadata(publicMetadata),
    ...(isDeleted || !metadata?.[RESULT_SNAPSHOTS_KEY]
      ? {}
      : {
          resultPreviews: chatResultDescriptors(
            metadata?.[RESULT_SNAPSHOTS_KEY],
          ),
        }),
    quote,
    membership: isDeleted ? null : readMembershipFromMetadata(metadata),
    groupNameChange: isDeleted
      ? null
      : readGroupNameChangeFromMetadata(metadata),
    unfurls: isDeleted ? null : readUnfurlsFromMetadata(metadata),
    ...(isDeleted ? {} : readSkillsFromMetadata(metadata)),
  };
}

/** Soft-parses `metadata.skills`; absent when the message has none. */
export function readSkillsFromMetadata(metadata: unknown): {
  skills?: ChatRoomMessageSkill[];
} {
  const raw =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>).skills
      : undefined;
  if (!Array.isArray(raw)) return {};
  const skills = raw.flatMap((item): ChatRoomMessageSkill[] => {
    if (!item || typeof item !== "object") return [];
    const skill = item as Record<string, unknown>;
    if (
      typeof skill.id !== "string" ||
      typeof skill.name !== "string" ||
      typeof skill.url !== "string"
    )
      return [];
    return [
      {
        id: skill.id,
        name: skill.name,
        description:
          typeof skill.description === "string" ? skill.description : null,
        url: skill.url,
      },
    ];
  });
  return skills.length > 0 ? { skills } : {};
}

export function mergeChatRoomMessageMetadata(
  existing: unknown,
  quote: ChatRoomMessageQuote | null,
): Prisma.InputJsonObject | null {
  // A value read back from a Json column may hold nulls, which is exactly what
  // `InputJsonObject` permits — so widen rather than assert them away.
  const base: Record<string, Prisma.InputJsonValue | null> =
    existing && typeof existing === "object" && !Array.isArray(existing)
      ? { ...(existing as Record<string, Prisma.InputJsonValue | null>) }
      : {};

  if (quote) {
    base.quote = quote;
  }

  return Object.keys(base).length > 0 ? base : null;
}

function parseQuoteAttachment(
  raw: unknown,
): NonNullable<ChatRoomMessageQuote["attachment"]> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const attachment = raw as Record<string, unknown>;
  if (
    typeof attachment.fileName !== "string" ||
    typeof attachment.url !== "string" ||
    (attachment.mediaKind !== "image" && attachment.mediaKind !== "file")
  ) {
    return undefined;
  }
  return {
    fileName: attachment.fileName,
    url: attachment.url,
    mediaKind: attachment.mediaKind,
  };
}

function readQuoteAttachmentFromMetadata(
  candidate: Record<string, unknown>,
): ChatRoomMessageQuote["attachment"] {
  if (!("attachment" in candidate)) {
    return undefined;
  }
  return candidate.attachment === null
    ? null
    : parseQuoteAttachment(candidate.attachment);
}

function readQuoteAttachmentsFromMetadata(
  candidate: Record<string, unknown>,
  attachment: ChatRoomMessageQuote["attachment"],
): ChatRoomMessageQuote["attachments"] {
  if (Array.isArray(candidate.attachments)) {
    return candidate.attachments.flatMap(
      (raw) => parseQuoteAttachment(raw) ?? [],
    );
  }
  // A snapshot stored before `attachments` holds at most this one.
  return attachment ? [attachment] : undefined;
}

/** Soft-parses `metadata.quote` from a stored message's metadata JSON. */
export function readQuoteFromMetadata(
  metadata: unknown,
): ChatRoomMessageQuote | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return null;
  }
  const raw = (metadata as Record<string, unknown>).quote;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const candidate = raw as Record<string, unknown>;
  if (
    typeof candidate.messageId !== "string" ||
    typeof candidate.authorName !== "string" ||
    typeof candidate.snippet !== "string"
  ) {
    return null;
  }
  const safeSnippet = readLegacyBackgroundFailureSnapshot(candidate.snippet);
  const attachment = safeSnippet
    ? null
    : readQuoteAttachmentFromMetadata(candidate);
  const attachments = safeSnippet
    ? []
    : readQuoteAttachmentsFromMetadata(candidate, attachment);
  return {
    messageId: candidate.messageId,
    authorName: candidate.authorName,
    snippet: safeSnippet ?? candidate.snippet,
    ...(attachment !== undefined ? { attachment } : {}),
    ...(attachments !== undefined ? { attachments } : {}),
    ...(typeof candidate.roomId === "string"
      ? { roomId: candidate.roomId }
      : {}),
  };
}

/** One answer for every quote refusal, so it never reveals what exists. */
export function quotedMessageNotFound() {
  return badRequest("Quoted message not found");
}

export const roomQuoteSourceSelect = {
  id: true,
  content: true,
  metadata: true,
  senderUser: { select: { name: true } },
  senderCoworker: { select: { name: true } },
  senderSokoBot: {
    select: { name: true, user: { select: { name: true } } },
  },
} satisfies Prisma.ChatRoomMessageSelect;

/** Durable quote snapshot of a content message read with `roomQuoteSourceSelect`. */
export function buildRoomQuoteSnapshot(
  quoted: Prisma.ChatRoomMessageGetPayload<{
    select: typeof roomQuoteSourceSelect;
  }>,
): ChatRoomMessageQuote {
  assertChatRoomContentMessage(quoted.metadata);

  const legacyFailure = quoted.senderSokoBot
    ? readLegacyBackgroundFailure(quoted.content, quoted.metadata)
    : null;
  const { snippet, attachment, attachments } = buildRoomQuoteSnippetParts(
    legacyFailure?.content ?? quoted.content,
  );

  return {
    messageId: quoted.id,
    authorName:
      quoted.senderUser?.name ??
      quoted.senderCoworker?.name ??
      (quoted.senderSokoBot
        ? sokoBotDisplayName(quoted.senderSokoBot)
        : "Someone"),
    snippet,
    attachment,
    attachments,
  };
}

/**
 * Resolve a same-room quote target into a durable snapshot. Missing or
 * cross-room ids are a client error (400), not a soft omit — the composer
 * already chose a specific message.
 */
export async function resolveRoomQuoteSnapshot(
  tx: Prisma.TransactionClient,
  roomId: string,
  quoteMessageId: string | undefined,
): Promise<ChatRoomMessageQuote | null> {
  if (!quoteMessageId) {
    return null;
  }
  return await loadRoomQuoteSnapshot(tx, roomId, quoteMessageId);
}

async function loadRoomQuoteSnapshot(
  tx: Prisma.TransactionClient,
  roomId: string,
  quoteMessageId: string,
): Promise<ChatRoomMessageQuote> {
  const quoted = await tx.chatRoomMessage.findFirst({
    where: {
      id: quoteMessageId,
      roomId,
      deletedAt: null,
    },
    select: roomQuoteSourceSelect,
  });

  if (!quoted) {
    throw quotedMessageNotFound();
  }

  return buildRoomQuoteSnapshot(quoted);
}

/**
 * Resolve a quote of a message in another room. Allowed only when the sender
 * reads the source room and every human reader of the target room can too
 * (`canQuoteIntoRoom`): as a member, or as a member of the organization of a
 * public or external source Channel, which they can join on their own. The
 * snippet never reaches someone who cannot follow the Message link. Every
 * refusal is the same 400, so the response does not reveal whether a room or
 * message exists.
 */
export async function resolveCrossRoomQuoteSnapshot(
  tx: Prisma.TransactionClient,
  options: {
    sourceRoomId: string;
    quoteMessageId: string;
    senderUserId: string;
    targetMemberUserIds: readonly string[];
  },
): Promise<ChatRoomMessageQuote> {
  const { sourceRoomId, quoteMessageId, senderUserId, targetMemberUserIds } =
    options;

  let sourceRoom: Awaited<ReturnType<typeof requireChatRoomUserMembership>>;
  try {
    sourceRoom = await requireChatRoomUserMembership(
      sourceRoomId,
      senderUserId,
      tx,
    );
  } catch (error) {
    if (error instanceof HTTPException) {
      throw quotedMessageNotFound();
    }
    throw error;
  }

  const sourceMembers = await tx.chatRoomUserMember.findMany({
    where: { roomId: sourceRoomId },
    select: { userId: true },
  });
  const sourceReaderUserIds = sourceMembers.map((member) => member.userId);
  const joiners = targetMemberUserIds.filter(
    (userId) => !sourceReaderUserIds.includes(userId),
  );
  if (
    joiners.length > 0 &&
    sourceRoom.kind === "channel" &&
    sourceRoom.organizationId &&
    isSelfJoinableChannelDiscoverability(sourceRoom.discoverability)
  ) {
    const organizationMembers = await tx.member.findMany({
      where: {
        organizationId: sourceRoom.organizationId,
        userId: { in: joiners },
      },
      select: { userId: true },
    });
    sourceReaderUserIds.push(
      ...organizationMembers.map((member) => member.userId),
    );
  }
  if (!canQuoteIntoRoom(targetMemberUserIds, sourceReaderUserIds)) {
    throw quotedMessageNotFound();
  }

  try {
    return {
      ...(await loadRoomQuoteSnapshot(tx, sourceRoomId, quoteMessageId)),
      roomId: sourceRoomId,
    };
  } catch (error) {
    // A membership status message refuses with its own wording.
    if (error instanceof HTTPException) {
      throw quotedMessageNotFound();
    }
    throw error;
  }
}

export function normalizeUniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

/**
 * Named channels are always organization scoped. Direct rooms usually inherit
 * the active organization; coworker 1:1 may be personal (`organizationId` null)
 * when created with no active org — callers must not assume an org.
 */
export function requireActiveOrganizationId(userContext: {
  organizationId: string | null;
}): string {
  if (!userContext.organizationId) {
    throw badRequest(
      "No active organization. Select an organization or send the X-Organization-Slug header.",
    );
  }

  return userContext.organizationId;
}

/** When the room belongs to an org, the caller must still be a member of that org. */
async function assertRoomOrganizationAccess(
  organizationId: string | null,
  userId: string,
  tx: Prisma.TransactionClient,
): Promise<void> {
  if (!organizationId) {
    return;
  }
  await resolveMemberOrganizationById({
    id: organizationId,
    userId,
    tx,
  });
}

/**
 * Guests hold room membership without host-org `Member`. Skip the org gate for
 * `access=guest`; every other access (including default/legacy `member`) keeps it.
 */
async function assertRoomOrganizationAccessUnlessGuest(
  organizationId: string | null,
  userId: string,
  membershipAccess: string | null | undefined,
  tx: Prisma.TransactionClient,
): Promise<void> {
  if (membershipAccess === "guest") {
    return;
  }
  await assertRoomOrganizationAccess(organizationId, userId, tx);
}

export function membershipAccessForUser(
  userMembers: ReadonlyArray<{ userId: string; access?: string | null }>,
  userId: string,
): string | null | undefined {
  return userMembers.find((member) => member.userId === userId)?.access;
}

export function slugifyRoomName(name: string): string {
  return sanitizeChannelSlug(name) || "room";
}

export function requireSanitizedChannelSlug(raw: string | undefined): string {
  if (raw === undefined) {
    throw badRequest("Channel slug is required");
  }
  const slug = sanitizeChannelSlug(raw);
  if (!slug || slug.length > CHANNEL_SLUG_MAX_LENGTH) {
    throw badRequest("Channel slug is invalid");
  }
  return slug;
}

export function resolveChannelName(
  raw: string | undefined,
  slug: string,
): string {
  const trimmed = raw?.trim();
  if (trimmed) {
    return trimmed;
  }
  return channelNameFromSlug(slug);
}

export function buildSelfDirectRoomKey(userId: string): string {
  return `direct:self:${userId}`;
}

/** A room with a canonical self key and its owner as the sole member, not any room with one member left. */
export function isSelfDirectRoom(room: ChatRoomWithMembers): boolean {
  return (
    room.kind === "direct" &&
    room.organizationId === null &&
    room.userMembers.length === 1 &&
    room.coworkerMembers.length === 0 &&
    room.sokoBotMembers.length === 0 &&
    room.directKey === buildSelfDirectRoomKey(room.userMembers[0]!.user.id)
  );
}

/**
 * A Direct started for three or more humans, read from its participant key
 * rather than its live roster: a group that shrank through Organization exit
 * keeps its key, so it stays a group Direct and keeps its Group name.
 */
export function isGroupDirectRoom(room: {
  kind: string;
  directKey: string | null;
}): boolean {
  if (
    room.kind !== "direct" ||
    !room.directKey?.startsWith(DIRECT_PARTICIPANT_KEY_PREFIX)
  ) {
    return false;
  }
  // `type:id` pairs; ids are UUIDs, so ":" only ever separates.
  const parts = room.directKey
    .slice(DIRECT_PARTICIPANT_KEY_PREFIX.length)
    .split(":");
  const humanCount = parts.filter(
    (part, index) => index % 2 === 0 && part === "user",
  ).length;
  return humanCount >= 3;
}

type FormerDirectUserMember = Prisma.UserGetPayload<{
  select: typeof chatRoomUserSelect;
}>;

/** Former member profiles per room, in one read; rooms without any are absent. */
export async function loadFormerDirectUserMembers(
  rooms: ReadonlyArray<ChatRoomWithMembers>,
  tx: Prisma.TransactionClient | typeof prisma,
): Promise<Map<string, FormerDirectUserMember[]>> {
  const formerIdsByRoom = new Map(
    rooms
      .map((room) => [room.id, formerDirectUserIds(room)] as const)
      .filter(([, userIds]) => userIds.length > 0),
  );
  const userIds = [...new Set([...formerIdsByRoom.values()].flat())];
  if (userIds.length === 0) {
    return new Map();
  }

  const users = await tx.user.findMany({
    where: { id: { in: userIds } },
    select: chatRoomUserSelect,
  });
  const userById = new Map(users.map((user) => [user.id, user]));
  // A deleted account has no profile left to show; its room stays read-only.
  return new Map(
    [...formerIdsByRoom].map(([roomId, formerIds]) => [
      roomId,
      formerIds.flatMap((userId) => userById.get(userId) ?? []),
    ]),
  );
}

export function buildDirectRoomKey(userIdA: string, userIdB: string): string {
  return [userIdA, userIdB].sort().join(":");
}

export function buildDirectCoworkerRoomKey(
  userId: string,
  coworkerId: string,
): string {
  return `coworker:${userId}:${coworkerId}`;
}

export function buildDirectSokoBotRoomKey(
  userId: string,
  sokoBotId: string,
): string {
  return `sokoBot:${userId}:${sokoBotId}`;
}

export function buildDirectParticipantRoomKey(params: {
  currentUserId: string;
  memberUserIds: readonly string[];
  coworkerIds: readonly string[];
  sokoBotIds?: readonly string[];
}): string {
  const memberUserIds = normalizeUniqueStrings(params.memberUserIds);
  const coworkerIds = normalizeUniqueStrings(params.coworkerIds);
  const sokoBotIds = normalizeUniqueStrings(params.sokoBotIds ?? []);

  if (
    memberUserIds.length === 1 &&
    coworkerIds.length === 0 &&
    sokoBotIds.length === 0
  ) {
    return memberUserIds[0] === params.currentUserId
      ? buildSelfDirectRoomKey(params.currentUserId)
      : buildDirectRoomKey(params.currentUserId, memberUserIds[0]);
  }

  if (
    memberUserIds.length === 0 &&
    coworkerIds.length === 1 &&
    sokoBotIds.length === 0
  ) {
    return buildDirectCoworkerRoomKey(params.currentUserId, coworkerIds[0]);
  }

  if (
    memberUserIds.length === 0 &&
    coworkerIds.length === 0 &&
    sokoBotIds.length === 1
  ) {
    return buildDirectSokoBotRoomKey(params.currentUserId, sokoBotIds[0]);
  }

  const participantKeys = [
    ...normalizeUniqueStrings([params.currentUserId, ...memberUserIds]).map(
      (userId) => `user:${userId}`,
    ),
    ...coworkerIds.map((coworkerId) => `coworker:${coworkerId}`),
    ...sokoBotIds.map((sokoBotId) => `sokoBot:${sokoBotId}`),
  ].sort();

  return `${DIRECT_PARTICIPANT_KEY_PREFIX}${participantKeys.join(":")}`;
}

export function buildDirectRoomName(names: readonly string[]): string {
  const cleanNames = normalizeUniqueStrings(names);

  if (cleanNames.length === 0) {
    return "Direct message";
  }

  return formatParticipantNameList(cleanNames);
}

/**
 * Archive and restore hide or resurface a room for everyone, so only an
 * organization owner/admin may do either. Plain members leave instead (or ask
 * someone elevated to archive).
 */
export function canManageChatRoomLifecycle(options: {
  /** Organization membership role from Prisma (`string`); compare to `MemberRole`. */
  role: string;
}): boolean {
  return isOrganizationOwnerOrAdmin(options.role);
}

export function chatRoomPatchTouchesSettings(body: {
  name?: unknown;
  topic?: unknown;
  discoverability?: unknown;
}): boolean {
  return (
    body.name !== undefined ||
    body.topic !== undefined ||
    body.discoverability !== undefined
  );
}

/**
 * PATCH gate (after caller proven access=member, not guest): settings
 * (name/topic/discoverability) need OWNER/ADMIN. Fail before any writes.
 */
export function assertChatRoomPatchAuth(options: {
  role: string;
  body: {
    name?: unknown;
    topic?: unknown;
    discoverability?: unknown;
  };
}): void {
  if (
    chatRoomPatchTouchesSettings(options.body) &&
    !isOrganizationOwnerOrAdmin(options.role)
  ) {
    throw forbidden(
      "Only an organization owner or admin can update channel settings.",
    );
  }
}

export async function requireChatRoomUserAccess(
  roomId: string,
  userId: string,
  tx: Prisma.TransactionClient,
  options?: { verifiedOrganizationId?: string | null },
): Promise<ChatRoomWithMembers> {
  const room = await tx.chatRoom.findFirst({
    where: {
      id: roomId,
      archivedAt: null,
      userMembers: {
        some: { userId },
      },
    },
    include: chatRoomInclude,
  });

  if (!room) {
    throw notFound("Room not found");
  }

  // Skip the organization membership round trip when authMiddleware already
  // proved membership in this exact organization during the current request.
  if (
    !room.organizationId ||
    options?.verifiedOrganizationId !== room.organizationId
  ) {
    await assertRoomOrganizationAccessUnlessGuest(
      room.organizationId,
      userId,
      membershipAccessForUser(room.userMembers, userId),
      tx,
    );
  }

  return room;
}

/**
 * Whether a channel's discoverability allows self-join for this caller.
 * Public/external: any org member. Private: organization owner/admin only.
 */
export function isJoinableChannelDiscoverability(
  discoverability: string | null,
  elevated: boolean,
): boolean {
  if (isSelfJoinableChannelDiscoverability(discoverability)) {
    return true;
  }
  return elevated && discoverability === "private";
}

/**
 * Prisma discoverability filter for browse/self-join listing.
 * Plain members: public + external. Owner/admin: public + private + external.
 * Mutable `in` array (not `as const`) — Prisma rejects readonly tuples.
 */
export function buildDiscoverabilityFilter(elevated: boolean): {
  in: string[];
} {
  return elevated
    ? { in: ["public", "private", "external"] }
    : { in: ["public", "external"] };
}

/**
 * Active org channel the caller may self-join. Does not require membership.
 * Public/external: any org member. Private: organization owner/admin only.
 * Host-org membership is still required (guests never self-join).
 * Unknown, wrong-org, direct, archived, or private-for-plain-member → 404.
 */
export async function requireJoinableOrgChannel(
  roomId: string,
  userId: string,
  organizationId: string,
  tx: Prisma.TransactionClient,
): Promise<{ room: ChatRoomWithMembers; elevated: boolean }> {
  const { role } = await resolveMemberOrganizationById({
    id: organizationId,
    userId,
    tx,
  });
  const elevated = isOrganizationOwnerOrAdmin(role);

  const room = await tx.chatRoom.findFirst({
    where: {
      id: roomId,
      organizationId,
      kind: "channel",
      archivedAt: null,
      discoverability: buildDiscoverabilityFilter(elevated),
    },
    include: chatRoomInclude,
  });

  if (!room) {
    throw notFound("Room not found");
  }

  return { room, elevated };
}

/**
 * Membership-scoped lookup for soft-archived rooms. Active-room helpers filter
 * `archivedAt: null`, so restore / archived list cannot reuse them.
 */
export async function requireArchivedChatRoomUserAccess(
  roomId: string,
  userId: string,
  tx: Prisma.TransactionClient,
): Promise<ChatRoomWithMembers> {
  const room = await tx.chatRoom.findFirst({
    where: {
      id: roomId,
      archivedAt: { not: null },
      userMembers: {
        some: { userId },
      },
    },
    include: chatRoomInclude,
  });

  if (!room) {
    throw notFound("Room not found");
  }

  await assertRoomOrganizationAccessUnlessGuest(
    room.organizationId,
    userId,
    membershipAccessForUser(room.userMembers, userId),
    tx,
  );

  return room;
}

// Write paths need room identity, coworker roster for AI mention dispatch,
// and human member names for resolveMentionedUserIds. Avoid the full include
// (sessions / presence) — that would pull hundreds of unused rows per message.
const chatRoomWriteSelect = {
  id: true,
  sharedSokoBot: sharedSokoBotRoomStateSelect,
  name: true,
  groupName: true,
  organizationId: true,
  slug: true,
  kind: true,
  directKey: true,
  discoverability: true,
  providerConversationId: true,
  userMembers: {
    select: {
      userId: true,
      access: true,
      user: {
        select: {
          name: true,
        },
      },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  },
  coworkerMembers: {
    select: {
      coworker: {
        select: {
          id: true,
          name: true,
          slug: true,
        },
      },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  },
  sokoBotMembers: {
    select: {
      sokoBot: {
        select: {
          id: true,
          name: true,
          user: { select: { name: true } },
        },
      },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  },
} as const satisfies Prisma.ChatRoomSelect;

type ChatRoomForWrite = Prisma.ChatRoomGetPayload<{
  select: typeof chatRoomWriteSelect;
}>;

export async function requireChatRoomUserWriteAccess(
  roomId: string,
  userId: string,
  tx: Prisma.TransactionClient,
): Promise<ChatRoomForWrite> {
  const room = await tx.chatRoom.findFirst({
    where: {
      id: roomId,
      archivedAt: null,
      userMembers: {
        some: { userId },
      },
    },
    select: chatRoomWriteSelect,
  });

  if (!room) {
    throw notFound("Room not found");
  }

  await assertRoomOrganizationAccessUnlessGuest(
    room.organizationId,
    userId,
    membershipAccessForUser(room.userMembers, userId),
    tx,
  );

  return room;
}

/**
 * Resolve a thread parent for write paths. Nested reply ids collapse to the
 * top-level root so all siblings share one parentMessageId.
 */
export async function resolveThreadParentMessageId(
  tx: Prisma.TransactionClient,
  roomId: string,
  requestedParentMessageId: string | undefined,
): Promise<string | null> {
  if (!requestedParentMessageId) {
    return null;
  }
  const parentMessage = await tx.chatRoomMessage.findFirst({
    where: {
      id: requestedParentMessageId,
      roomId,
    },
    select: {
      id: true,
      parentMessageId: true,
    },
  });
  if (!parentMessage) {
    throw badRequest("Thread message not found");
  }
  return parentMessage.parentMessageId ?? parentMessage.id;
}

export async function requireChatRoomUserMembership(
  roomId: string,
  userId: string,
  tx: Prisma.TransactionClient,
): Promise<{
  id: string;
  organizationId: string | null;
  kind: "channel" | "direct";
  discoverability: string | null;
}> {
  const room = await tx.chatRoom.findFirst({
    where: {
      id: roomId,
      archivedAt: null,
      userMembers: {
        some: { userId },
      },
    },
    select: {
      id: true,
      organizationId: true,
      kind: true,
      discoverability: true,
      userMembers: {
        where: { userId },
        select: { access: true },
        take: 1,
      },
    },
  });

  if (!room) {
    throw notFound("Room not found");
  }

  await assertRoomOrganizationAccessUnlessGuest(
    room.organizationId,
    userId,
    room.userMembers?.[0]?.access,
    tx,
  );

  return {
    id: room.id,
    organizationId: room.organizationId,
    kind: room.kind === "direct" ? "direct" : "channel",
    discoverability: room.discoverability,
  };
}

/**
 * Host-org room member (`access=member`) on an external channel may invite
 * guests. Guests and non-external rooms are rejected.
 */
export async function requireRoomMemberCanInviteGuests(
  roomId: string,
  userId: string,
  tx: Prisma.TransactionClient,
): Promise<ChatRoomWithMembers> {
  const room = await requireChatRoomUserAccess(roomId, userId, tx);

  if (room.kind !== "channel" || room.discoverability !== "external") {
    throw notFound("Room not found");
  }

  const access = membershipAccessForUser(room.userMembers, userId);
  if (access === "guest") {
    throw forbidden("Only host organization members can invite guests.");
  }

  return room;
}

/** Coworker membership in a writable room; 404 when missing or read-only. */
export async function requireChatRoomCoworkerAccess(
  roomId: string,
  coworkerId: string,
  tx: Prisma.TransactionClient,
): Promise<{
  id: string;
  name: string;
  kind: string;
  organizationId: string | null;
  createdByUserId: string;
}> {
  const room = await tx.chatRoom.findFirst({
    where: {
      id: roomId,
      ...writableAssistantRoomWhere,
      coworkerMembers: {
        some: { coworkerId },
      },
    },
    select: {
      id: true,
      name: true,
      kind: true,
      organizationId: true,
      createdByUserId: true,
    },
  });

  if (!room) {
    throw notFound("Room not found");
  }

  return room;
}

export async function requireChatRoomSokoBotAccess(
  roomId: string,
  sokoBotId: string,
  tx: Prisma.TransactionClient,
): Promise<{
  id: string;
  name: string;
  kind: string;
  organizationId: string | null;
}> {
  const room = await tx.chatRoom.findFirst({
    where: {
      id: roomId,
      ...writableAssistantRoomWhere,
      sokoBotMembers: {
        some: { sokoBotId: sokoBotId },
      },
    },
    select: {
      id: true,
      name: true,
      kind: true,
      organizationId: true,
    },
  });

  if (!room) {
    throw notFound("Room not found");
  }

  return room;
}

export async function filterOrganizationUserIds(
  organizationId: string,
  userIds: readonly string[],
  tx: Prisma.TransactionClient,
): Promise<string[]> {
  const uniqueUserIds = normalizeUniqueStrings(userIds);
  if (uniqueUserIds.length === 0) {
    return [];
  }

  const members = await tx.member.findMany({
    where: {
      organizationId,
      userId: { in: uniqueUserIds },
    },
    select: { userId: true },
  });
  const found = new Set(members.map((member) => member.userId));
  return uniqueUserIds.filter((userId) => found.has(userId));
}

export async function validateOrganizationUserIds(
  organizationId: string,
  userIds: readonly string[],
  tx: Prisma.TransactionClient,
): Promise<string[]> {
  const uniqueUserIds = normalizeUniqueStrings(userIds);
  const found = await filterOrganizationUserIds(
    organizationId,
    uniqueUserIds,
    tx,
  );
  const missing = uniqueUserIds.filter((userId) => !found.includes(userId));

  if (missing.length > 0) {
    throw badRequest("Room human members must belong to the organization");
  }

  return uniqueUserIds;
}

/**
 * People `userId` may start a Personal Direct with: anyone sharing one of
 * their Organizations or a live External channel, whatever workspace is
 * active (ADR-0059). Not restricted to other people; callers exclude `userId`.
 */
export function directReachableUserWhere(
  userId: string,
): Prisma.UserWhereInput {
  return {
    OR: [
      {
        members: {
          some: { organization: { members: { some: { userId } } } },
        },
      },
      {
        chatRoomMemberships: {
          some: {
            room: {
              kind: "channel",
              discoverability: "external",
              archivedAt: null,
              userMembers: { some: { userId } },
            },
          },
        },
      },
    ],
  };
}

async function filterDirectReachableUserIds(
  userId: string,
  targetUserIds: readonly string[],
  tx: Prisma.TransactionClient,
): Promise<string[]> {
  const users = await tx.user.findMany({
    where: {
      id: { in: [...targetUserIds] },
      ...directReachableUserWhere(userId),
    },
    select: { id: true },
  });
  return users.map((user) => user.id);
}

/**
 * Org room → org Workspace. Personal room → personal workspace of the acting
 * human (membership) / message sender (dispatch). Fail closed if missing.
 */
export async function resolveWorkspaceIdForChatRoom(params: {
  organizationId: string | null;
  /** personal rooms: human actor / message sender */
  personalUserId: string;
  tx?: Prisma.TransactionClient;
}): Promise<string> {
  const client = params.tx ?? prisma;
  if (params.organizationId) {
    const workspace = await client.workspace.findUnique({
      where: { organizationId: params.organizationId },
      select: { id: true },
    });
    if (!workspace) {
      throw badRequest("Organization workspace not found");
    }
    return workspace.id;
  }

  const workspace = await client.workspace.findUnique({
    where: { userId: params.personalUserId },
    select: { id: true },
  });
  if (!workspace) {
    throw badRequest("Personal workspace not found");
  }
  return workspace.id;
}

export async function validateChatCoworkerIds(
  coworkerIds: readonly string[],
  workspaceId: string,
  tx: Prisma.TransactionClient,
): Promise<string[]> {
  const uniqueCoworkerIds = normalizeUniqueStrings(coworkerIds);
  if (uniqueCoworkerIds.length === 0) {
    return [];
  }

  const coworkers = await tx.coworker.findMany({
    where: {
      id: { in: uniqueCoworkerIds },
      sokoBotId: null,
      ...buildCoworkerUsableInWorkspaceWhere(workspaceId),
      // A pull Coworker has no provider URL: its local runtime answers.
      AND: [
        {
          OR: [
            buildCoworkerNonEmptyBaseUrlWhere(),
            { chatRuntimeOwnerUserId: { not: null } },
          ],
        },
      ],
      capabilities: { has: "chat" },
    },
    select: { id: true, baseURL: true, chatRuntimeOwnerUserId: true },
  });
  const found = new Set(
    coworkers
      .filter(
        (coworker) =>
          hasNonEmptyBaseUrl(coworker.baseURL) ||
          coworker.chatRuntimeOwnerUserId != null,
      )
      .map((coworker) => coworker.id),
  );
  const missing = uniqueCoworkerIds.filter(
    (coworkerId) => !found.has(coworkerId),
  );

  if (missing.length > 0) {
    throw badRequest("Room AI coworkers must be active chat coworkers");
  }

  return uniqueCoworkerIds;
}

/**
 * Soko Bots to add to a room in `workspaceId`. A personal bot needs its owner
 * (or `anyOwner`, for a 1:1 in an organization). A shared bot belongs to the
 * workspace, so any member with room access may add it, like a Coworker. Every
 * member may read its turns, so it joins only a public channel (`discoverability`
 * of the target room); a direct, private or external room refuses it.
 */
export async function validateChatSokoBotIds(
  sokoBotIds: readonly string[],
  workspaceId: string,
  actorUserId: string,
  alreadyInRoomIds: readonly string[],
  tx: Prisma.TransactionClient,
  options: {
    anyOwner?: boolean;
    direct?: boolean;
    discoverability?: string | null;
  } = {},
): Promise<string[]> {
  const uniqueIds = normalizeUniqueStrings(sokoBotIds);
  if (uniqueIds.length === 0) {
    return [];
  }

  const bots = await tx.sokoBot.findMany({
    where: {
      id: { in: uniqueIds },
      workspaceId,
      deletedAt: null,
      archivedAt: null,
    },
    select: {
      id: true,
      userId: true,
      workspace: { select: { organizationId: true } },
    },
  });
  const found = new Map(bots.map((bot) => [bot.id, bot]));
  const missing = uniqueIds.filter((id) => !found.has(id));
  if (missing.length > 0) {
    throw badRequest("Room Soko Bots must be active in this workspace");
  }

  const already = new Set(alreadyInRoomIds);
  for (const id of uniqueIds) {
    if (already.has(id)) continue;
    const bot = found.get(id);
    if (!bot) continue;
    if (isSharedSokoBot(bot)) {
      if (options.direct) {
        throw badRequest(
          "A shared Soko Bot has no direct messages. Talk to it in its shared room.",
        );
      }
      if (bot.workspace.organizationId === null) {
        throw badRequest(
          "A shared Soko Bot can only join an organization room",
        );
      }
      if (options.discoverability !== "public") {
        throw badRequest(
          "A shared Soko Bot can only join a public channel, because every member can read its turns.",
        );
      }
      continue;
    }
    if (bot.userId !== actorUserId && !options.anyOwner) {
      throw forbidden("Only the owner can add this personal assistant");
    }
  }

  return uniqueIds;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function resolveMentionedCoworkerIds(params: {
  content: string;
  explicitCoworkerIds?: readonly string[];
  roomCoworkers: Array<{ id: string; name: string; slug: string }>;
}): string[] {
  const roomCoworkerIds = new Set(
    params.roomCoworkers.map((coworker) => coworker.id),
  );
  const mentionedIds = new Set(
    normalizeUniqueStrings(params.explicitCoworkerIds ?? []).filter((id) =>
      roomCoworkerIds.has(id),
    ),
  );

  const slugToId = new Map(
    params.roomCoworkers.map((coworker) => [coworker.slug, coworker.id]),
  );

  const tokenRegex = /@coworker:([a-z0-9][a-z0-9-]*)/gi;
  for (const match of params.content.matchAll(tokenRegex)) {
    const slug = match[1]?.toLowerCase();
    const id = slug ? slugToId.get(slug) : null;
    if (id) {
      mentionedIds.add(id);
    }
  }

  for (const coworker of params.roomCoworkers) {
    const aliases = new Set([
      coworker.slug.toLowerCase(),
      slugifyRoomName(coworker.name),
    ]);
    for (const alias of aliases) {
      const aliasRegex = new RegExp(
        `(^|\\s)@${escapeRegExp(alias)}(?=$|[\\s.,!?;:])`,
        "i",
      );
      if (aliasRegex.test(params.content)) {
        mentionedIds.add(coworker.id);
      }
    }
  }

  const allowedIds = new Set(params.roomCoworkers.map(({ id }) => id));
  return [...mentionedIds].filter((coworkerId) => allowedIds.has(coworkerId));
}

export function resolveMentionedSokoBotIds(params: {
  content: string;
  explicitSokoBotIds?: readonly string[];
  roomSokoBots: Array<{ id: string; name: string }>;
}): string[] {
  const roomIds = new Set(params.roomSokoBots.map((bot) => bot.id));
  const mentionedIds = new Set(
    normalizeUniqueStrings(params.explicitSokoBotIds ?? []).filter((id) =>
      roomIds.has(id),
    ),
  );

  const tokenRegex = /@sokoBot:([0-9a-f-]{36})/gi;
  for (const match of params.content.matchAll(tokenRegex)) {
    const id = match[1]?.toLowerCase();
    if (id && roomIds.has(id)) {
      mentionedIds.add(id);
    }
  }

  const aliasCounts = new Map<string, number>();
  for (const bot of params.roomSokoBots) {
    const alias = slugifyRoomName(bot.name);
    if (!alias) continue;
    aliasCounts.set(alias, (aliasCounts.get(alias) ?? 0) + 1);
  }

  for (const bot of params.roomSokoBots) {
    const alias = slugifyRoomName(bot.name);
    if (!alias || (aliasCounts.get(alias) ?? 0) > 1) continue;
    const aliasRegex = new RegExp(
      `(^|\\s)@${escapeRegExp(alias)}(?=$|[\\s.,!?;:])`,
      "i",
    );
    if (aliasRegex.test(params.content)) {
      mentionedIds.add(bot.id);
    }
  }

  return [...mentionedIds].filter((id) => roomIds.has(id));
}

/** Catalog / content sentinel for room-wide @all. Not a user UUID. */
export const ROOM_MENTION_ALL_ID = "all" as const;

/**
 * Unwrap common inline markdown around @all tokens so composer bold/italic/code
 * (`**@all:all**`, `_@all_`, `` `@all:all` ``) still notify. Case-sensitive.
 */
function unwrapRoomAllMentionMarkdown(content: string): string {
  return content
    .replace(/\*\*(@all:all|@all)\*\*/g, " $1 ")
    .replace(/__(@all:all|@all)__/g, " $1 ")
    .replace(/~~(@all:all|@all)~~/g, " $1 ")
    .replace(/`(@all:all|@all)`/g, " $1 ")
    .replace(/_(@all:all|@all)_/g, " $1 ");
}

/**
 * True when content includes a room-all mention: persist token `@all:all` or
 * bare `@all` at a word boundary. Must not match `@allison` or `@all:other`.
 */
export function contentIncludesRoomAllMention(content: string): boolean {
  const normalized = unwrapRoomAllMentionMarkdown(content);
  if (/(?:^|\s)@all:all(?=$|[\s.,!?;:])/.test(normalized)) {
    return true;
  }
  // Bare form must not treat `@all:other` as a match (colon form handled above).
  return /(?:^|\s)@all(?=$|[\s.,!?;])/.test(normalized);
}

/**
 * Resolve human @mentions for a room message. Candidates must already be room
 * members. The author is always excluded. Callers persist ChatRoomUserMention
 * rows and emit in-app CHAT notifications after the message commits. Distinct
 * from coworker ChatRoomMention (AI dispatch).
 *
 * When content includes `@all` / `@all:all`, every room human except the author
 * is included. Explicit id `"all"` is ignored (not a room user).
 */
export function resolveMentionedUserIds(params: {
  content: string;
  explicitUserIds?: readonly string[];
  roomUsers: Array<{ id: string; name: string }>;
  excludeUserId?: string | null;
  /**
   * Chat expands `@all` to every candidate. Task comments must not.
   * Defaults to true so existing chat callers stay unchanged.
   */
  expandAll?: boolean;
}): string[] {
  const excluded = params.excludeUserId ?? null;
  const roomUserIds = new Set(
    params.roomUsers.map((user) => user.id).filter((id) => id !== excluded),
  );
  const mentionedIds = new Set(
    normalizeUniqueStrings(params.explicitUserIds ?? []).filter(
      (id) => id !== ROOM_MENTION_ALL_ID && roomUserIds.has(id),
    ),
  );

  if (
    params.expandAll !== false &&
    contentIncludesRoomAllMention(params.content)
  ) {
    for (const userId of roomUserIds) {
      mentionedIds.add(userId);
    }
  }

  // Slug is optional: new human tokens are `@userId`; `@userId:slug` still matches.
  const idTokenRegex = /@([^\s:,.!?;()[\]{}]+)(?::([^\s]+))?/g;
  for (const match of params.content.matchAll(idTokenRegex)) {
    const id = match[1];
    if (id && id !== ROOM_MENTION_ALL_ID && roomUserIds.has(id)) {
      mentionedIds.add(id);
    }
  }

  for (const user of params.roomUsers) {
    if (user.id === excluded) {
      continue;
    }
    const aliases = new Set([slugifyRoomName(user.name)]);
    for (const alias of aliases) {
      // Reserved `@all` is owned by contentIncludesRoomAllMention, not name alias.
      if (alias === ROOM_MENTION_ALL_ID) {
        continue;
      }
      const aliasRegex = new RegExp(
        `(^|\\s)@${escapeRegExp(alias)}(?=$|[\\s.,!?;:])`,
        "i",
      );
      if (aliasRegex.test(params.content)) {
        mentionedIds.add(user.id);
      }
    }
  }

  return [...mentionedIds].filter((userId) => roomUserIds.has(userId));
}

async function findOrRestoreDirectByKey(
  tx: {
    chatRoom: Pick<typeof prisma.chatRoom, "findFirst" | "update">;
  },
  params: { organizationId: string | null; directKey: string },
) {
  const existing = await tx.chatRoom.findFirst({
    where: {
      organizationId: params.organizationId,
      directKey: params.directKey,
    },
    include: chatRoomInclude,
  });

  if (!existing) {
    return null;
  }

  if (!existing.archivedAt) {
    return existing;
  }

  return await tx.chatRoom.update({
    where: { id: existing.id },
    data: { archivedAt: null },
    include: chatRoomInclude,
  });
}

async function ensureDirectSokoBotMembership(
  tx: {
    chatRoom: Pick<typeof prisma.chatRoom, "findFirst">;
    chatRoomSokoBotMember: Pick<
      typeof prisma.chatRoomSokoBotMember,
      "createMany"
    >;
  },
  room: NonNullable<Awaited<ReturnType<typeof findOrRestoreDirectByKey>>>,
  sokoBotIds: readonly string[],
): Promise<NonNullable<Awaited<ReturnType<typeof findOrRestoreDirectByKey>>>> {
  const present = new Set(
    room.sokoBotMembers.map((member) => member.sokoBot.id),
  );
  const missing = sokoBotIds.filter((sokoBotId) => !present.has(sokoBotId));
  if (missing.length === 0) {
    return room;
  }

  await tx.chatRoomSokoBotMember.createMany({
    data: missing.map((sokoBotId) => ({
      roomId: room.id,
      sokoBotId: sokoBotId,
    })),
    skipDuplicates: true,
  });
  const restored = await tx.chatRoom.findFirst({
    where: { id: room.id },
    include: chatRoomInclude,
  });
  return restored ?? room;
}

/**
 * Opening a Direct puts its Former members back so it is writable again: the
 * requester always (a started Direct stays theirs), anyone else only if the
 * requester could start a new Direct with them. Read up to now on return.
 */
async function restoreFormerDirectMembers(
  tx: Prisma.TransactionClient,
  room: NonNullable<Awaited<ReturnType<typeof findOrRestoreDirectByKey>>>,
  currentUserId: string,
): Promise<NonNullable<Awaited<ReturnType<typeof findOrRestoreDirectByKey>>>> {
  const formerUserIds = formerDirectUserIds(room);
  const otherFormerUserIds = formerUserIds.filter(
    (userId) => userId !== currentUserId,
  );
  const restoredUserIds = [
    ...(formerUserIds.includes(currentUserId) ? [currentUserId] : []),
    ...(otherFormerUserIds.length > 0
      ? await filterDirectReachableUserIds(
          currentUserId,
          otherFormerUserIds,
          tx,
        )
      : []),
  ];
  if (restoredUserIds.length === 0) {
    return room;
  }

  await tx.chatRoomUserMember.createMany({
    data: restoredUserIds.map((userId) => ({ roomId: room.id, userId })),
    skipDuplicates: true,
  });
  const readAt = new Date();
  for (const userId of restoredUserIds) {
    await tx.chatRoomReadState.upsert({
      where: { roomId_userId: { roomId: room.id, userId } },
      update: { lastReadAt: readAt, markedUnreadAt: null },
      create: { roomId: room.id, userId, lastReadAt: readAt },
    });
  }
  const restored = await tx.chatRoom.findFirst({
    where: { id: room.id },
    include: chatRoomInclude,
  });
  return restored ?? room;
}

async function serializeDirectRoomForViewer(
  room: Parameters<typeof mapChatRoom>[0],
  viewerUserId: string | null,
  activeOrganizationId: string | null,
): Promise<ChatRoom> {
  return chatRoomSchema.parse(
    viewerUserId
      ? await mapChatRoomWithSidebarFlags(room, viewerUserId, prisma, {
          activeOrganizationId,
        })
      : mapChatRoom(room),
  );
}
function parseDirectCreateShape(params: {
  currentUserId: string;
  memberUserIds: readonly string[];
  coworkerIds: readonly string[];
  sokoBotIds: readonly string[];
}): DirectCreateShape {
  const memberUserIds = normalizeUniqueStrings(params.memberUserIds);
  const coworkerIds = normalizeUniqueStrings(params.coworkerIds);
  const sokoBotIds = normalizeUniqueStrings(params.sokoBotIds);

  if (memberUserIds.includes(params.currentUserId)) {
    if (
      params.memberUserIds.length === 1 &&
      coworkerIds.length === 0 &&
      sokoBotIds.length === 0
    ) {
      return {
        kind: "self-direct",
        memberUserIds: [params.currentUserId],
        coworkerIds: [],
        sokoBotIds: [],
      };
    }
    throw badRequest(
      "Choose yourself alone or other direct message recipients.",
    );
  }

  const targetKinds = [
    memberUserIds.length > 0,
    coworkerIds.length > 0,
    sokoBotIds.length > 0,
  ].filter(Boolean).length;

  if (targetKinds === 0) {
    throw badRequest("Choose a direct message target");
  }

  if (targetKinds > 1) {
    throw badRequest(
      "Direct messages cannot mix humans, coworkers, and personal assistants.",
    );
  }

  if (coworkerIds.length > 1) {
    throw badRequest("Direct messages support one coworker only.");
  }

  if (sokoBotIds.length > 1) {
    throw badRequest("Direct messages support one personal assistant only.");
  }

  if (memberUserIds.length >= 1) {
    return {
      kind: "human-direct",
      memberUserIds,
      coworkerIds: [],
      sokoBotIds: [],
    };
  }

  if (coworkerIds.length === 1) {
    return {
      kind: "coworker-1to1",
      memberUserIds: [],
      coworkerIds: [coworkerIds[0]],
      sokoBotIds: [],
    };
  }

  return {
    kind: "sokoBot-1to1",
    memberUserIds: [],
    coworkerIds: [],
    sokoBotIds: [sokoBotIds[0]],
  };
}
/**
 * Direct rooms are addressed by their participant set, so creation is
 * create-or-get: two clients opening the same conversation must land on one
 * room instead of racing into duplicates.
 *
 * Coworker 1:1 inherits the active organization when set, else personal.
 * Every human Direct (1:1 or group) is a Personal Direct, reused by its
 * participant key whichever workspace is active (ADR-0059).
 */
/**
 * Self Direct has only the current user and is always personal.
 * Other valid direct create targets: human-direct (≥1 humans, no coworkers or
 * sokoBots), coworker-1to1 (exactly one coworker, no humans or
 * sokoBots), or sokoBot-1to1 (exactly one personal assistant, no
 * humans or coworkers). Mix / multi-coworker / multi-sokoBot / empty
 * are invalid.
 */
type DirectCreateShape =
  | {
      kind: "self-direct";
      memberUserIds: [string];
      coworkerIds: [];
      sokoBotIds: [];
    }
  | {
      kind: "human-direct";
      memberUserIds: string[];
      coworkerIds: [];
      sokoBotIds: [];
    }
  | {
      kind: "coworker-1to1";
      memberUserIds: [];
      coworkerIds: [string];
      sokoBotIds: [];
    }
  | {
      kind: "sokoBot-1to1";
      memberUserIds: [];
      coworkerIds: [];
      sokoBotIds: [string];
    };

export async function createOrGetDirectRoom(params: {
  transaction?: Prisma.TransactionClient;
  organizationId: string | null;
  currentUserId: string;
  memberUserIds: readonly string[];
  coworkerIds: readonly string[];
  sokoBotIds?: readonly string[];
  /**
   * User allowed to add the personal assistant. Defaults to `currentUserId`.
   * Server-initiated colleague DMs pass the bot owner while the colleague
   * remains the room's human participant.
   */
  sokoBotActorUserId?: string;
  /** Sidebar viewer. Null skips pin/mute/unread (coworker actor has none). */
  viewerUserId?: string | null;
}): Promise<{ room: ChatRoom; created: boolean }> {
  const { currentUserId } = params;
  const sokoBotActorUserId = params.sokoBotActorUserId ?? currentUserId;
  const viewerUserId =
    params.viewerUserId === undefined ? currentUserId : params.viewerUserId;
  const shape = parseDirectCreateShape({
    currentUserId,
    memberUserIds: params.memberUserIds,
    coworkerIds: params.coworkerIds,
    sokoBotIds: params.sokoBotIds ?? [],
  });
  const requestedMemberUserIds = shape.memberUserIds;
  const requestedCoworkerIds = shape.coworkerIds;
  const requestedSokoBotIds = shape.sokoBotIds;
  const activeOrganizationId = params.organizationId;

  // Holds the key computed inside the transaction so a directKey race
  // can reuse it; a plain `let` would be narrowed to `never` by control flow
  // analysis because the assignment happens inside the callback.
  const directKeyRef: { current: string | null } = { current: null };
  const createOrganizationIdRef: { current: string | null } = {
    current: activeOrganizationId,
  };

  try {
    const create = async (tx: Prisma.TransactionClient) => {
      if (shape.kind === "self-direct") {
        const directKey = buildDirectParticipantRoomKey({
          currentUserId,
          ...shape,
        });
        directKeyRef.current = directKey;
        createOrganizationIdRef.current = null;
        const existing = await findOrRestoreDirectByKey(tx, {
          organizationId: null,
          directKey,
        });
        if (existing) {
          return { room: existing, created: false };
        }
        return createDirectRoomRecord({
          tx,
          currentUserId,
          organizationId: null,
          directKey,
          ...shape,
        });
      }

      // Human Directs belong to no workspace, so only AI 1:1s check it.
      if (activeOrganizationId && shape.kind !== "human-direct") {
        // Coworker 1:1 owner is the human on the room (user actor or
        // originated target). A missing owner is a bad target, not
        // "you are not a member".
        await validateOrganizationUserIds(
          activeOrganizationId,
          [currentUserId],
          tx,
        );
      }

      if (shape.kind === "coworker-1to1") {
        const workspaceId = await resolveWorkspaceIdForChatRoom({
          organizationId: activeOrganizationId,
          personalUserId: currentUserId,
          tx,
        });
        const coworkerIds = await validateChatCoworkerIds(
          requestedCoworkerIds,
          workspaceId,
          tx,
        );
        const directKey = buildDirectParticipantRoomKey({
          currentUserId,
          memberUserIds: [],
          coworkerIds,
        });
        directKeyRef.current = directKey;
        createOrganizationIdRef.current = activeOrganizationId;

        const existing = await findOrRestoreDirectByKey(tx, {
          organizationId: activeOrganizationId,
          directKey,
        });
        if (existing) {
          return { room: existing, created: false };
        }

        return createDirectRoomRecord({
          tx,
          currentUserId,
          organizationId: activeOrganizationId,
          directKey,
          memberUserIds: [],
          coworkerIds,
          sokoBotIds: [],
        });
      }

      if (shape.kind === "sokoBot-1to1") {
        const workspaceId = await resolveWorkspaceIdForChatRoom({
          organizationId: activeOrganizationId,
          personalUserId: currentUserId,
          tx,
        });
        // In an organization any member may talk to a colleague's assistant
        // one-to-one; adding it to a group room still needs its owner.
        const sokoBotIds = await validateChatSokoBotIds(
          requestedSokoBotIds,
          workspaceId,
          sokoBotActorUserId,
          [],
          tx,
          { anyOwner: activeOrganizationId != null, direct: true },
        );
        const directKey = buildDirectParticipantRoomKey({
          currentUserId,
          memberUserIds: [],
          coworkerIds: [],
          sokoBotIds,
        });
        directKeyRef.current = directKey;
        createOrganizationIdRef.current = activeOrganizationId;

        const existing = await findOrRestoreDirectByKey(tx, {
          organizationId: activeOrganizationId,
          directKey,
        });
        if (existing) {
          return {
            room: await ensureDirectSokoBotMembership(tx, existing, sokoBotIds),
            created: false,
          };
        }

        return createDirectRoomRecord({
          tx,
          currentUserId,
          organizationId: activeOrganizationId,
          directKey,
          memberUserIds: [],
          coworkerIds: [],
          sokoBotIds,
        });
      }

      const memberUserIds = requestedMemberUserIds;
      const directKey = buildDirectParticipantRoomKey({
        currentUserId,
        memberUserIds,
        coworkerIds: [],
      });
      directKeyRef.current = directKey;
      // Human Directs are Personal Directs: never tied to an Organization (ADR-0059).
      createOrganizationIdRef.current = null;

      const existing = await findOrRestoreDirectByKey(tx, {
        organizationId: null,
        directKey,
      });
      if (existing) {
        return {
          room: await restoreFormerDirectMembers(tx, existing, currentUserId),
          created: false,
        };
      }

      const reachableUserIds = await filterDirectReachableUserIds(
        currentUserId,
        memberUserIds,
        tx,
      );
      if (reachableUserIds.length !== memberUserIds.length) {
        throw badRequest(
          "You can only message people you share an organization or external channel with.",
        );
      }

      return createDirectRoomRecord({
        tx,
        currentUserId,
        organizationId: null,
        directKey,
        memberUserIds,
        coworkerIds: [],
        sokoBotIds: [],
      });
    };
    const result = params.transaction
      ? await create(params.transaction)
      : await prisma.$transaction(create);

    return {
      room: await serializeDirectRoomForViewer(
        result.room,
        viewerUserId,
        activeOrganizationId,
      ),
      created: result.created,
    };
  } catch (error) {
    if (params.transaction) throw error;
    // directKey race: another request won the create — return that room.
    if (isDirectKeyUniqueConstraintError(error) && directKeyRef.current) {
      const existing = await findOrRestoreDirectByKey(prisma, {
        organizationId: createOrganizationIdRef.current,
        directKey: directKeyRef.current,
      });

      if (existing) {
        const room =
          shape.kind === "sokoBot-1to1"
            ? await ensureDirectSokoBotMembership(
                prisma,
                existing,
                requestedSokoBotIds,
              )
            : existing;
        return {
          room: await serializeDirectRoomForViewer(
            room,
            viewerUserId,
            activeOrganizationId,
          ),
          created: false,
        };
      }

      throw conflict("Direct room already exists");
    }

    throw error;
  }
}
async function createDirectRoomRecord(params: {
  tx: Prisma.TransactionClient;
  currentUserId: string;
  organizationId: string | null;
  directKey: string;
  memberUserIds: readonly string[];
  coworkerIds: readonly string[];
  sokoBotIds: readonly string[];
}) {
  const {
    tx,
    currentUserId,
    organizationId,
    directKey,
    memberUserIds,
    coworkerIds,
    sokoBotIds,
  } = params;

  // Sequential: Prisma forbids concurrent queries on one interactive tx (#2559).
  const targetUsers =
    memberUserIds.length > 0
      ? await tx.user.findMany({
          where: { id: { in: [...memberUserIds] } },
          select: { id: true, name: true, email: true },
        })
      : [];
  const targetCoworkers =
    coworkerIds.length > 0
      ? await tx.coworker.findMany({
          where: { id: { in: [...coworkerIds] } },
          select: { id: true, name: true },
        })
      : [];
  const targetSokoBots =
    sokoBotIds.length > 0
      ? await tx.sokoBot.findMany({
          where: { id: { in: [...sokoBotIds] } },
          select: {
            id: true,
            name: true,
            user: { select: { name: true } },
          },
        })
      : [];
  const usersById = new Map(targetUsers.map((user) => [user.id, user]));
  const coworkersById = new Map(
    targetCoworkers.map((coworker) => [coworker.id, coworker]),
  );
  const sokoBotsById = new Map(targetSokoBots.map((bot) => [bot.id, bot]));
  const directName = buildDirectRoomName([
    ...memberUserIds.map((userId) => {
      const user = usersById.get(userId);
      return user?.name || user?.email || userId;
    }),
    ...coworkerIds.map((coworkerId) => {
      return coworkersById.get(coworkerId)?.name || coworkerId;
    }),
    ...sokoBotIds.map((sokoBotId) => {
      const bot = sokoBotsById.get(sokoBotId);
      return bot ? sokoBotDisplayName(bot) : sokoBotId;
    }),
  ]);
  const userMembers = normalizeUniqueStrings([
    currentUserId,
    ...memberUserIds,
  ]).map((userId) => ({ userId }));
  const room = await tx.chatRoom.create({
    data: {
      organizationId,
      createdByUserId: currentUserId,
      name: directName,
      slug: null,
      kind: "direct",
      directKey,
      userMembers: {
        create: userMembers,
      },
      readStates: {
        create: userMembers,
      },
      coworkerMembers: {
        create: coworkerIds.map((coworkerId) => ({ coworkerId })),
      },
      sokoBotMembers: {
        create: sokoBotIds.map((sokoBotId) => ({
          sokoBotId: sokoBotId,
        })),
      },
    },
    include: chatRoomInclude,
  });

  return { room, created: true };
}
