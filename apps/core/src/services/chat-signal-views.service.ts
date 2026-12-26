import { PrismaRaw as Prisma } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { notFound } from "@/helpers/error";
import {
  CHAT_CATCH_UP_BUCKETS,
  type ChatCatchUpBucket,
  type ChatOpenLoopKind,
  chatCatchUpBucket,
  chatOpenLoopKind,
  OPEN_QUESTION_AFTER_MS,
  sqlChatSignalHasTag,
  storedChatSignalTags,
} from "@/lib/chat-signals/derive";
import type { ChatSignalTag } from "@/lib/chat-signals/tags";
import prisma from "@/lib/db/prisma";
import {
  chatRoomMessageInclude,
  membershipVisibleActiveRoomWhere,
  requireChatRoomUserMembership,
  withChatRoomReplyCounts,
} from "@/routes/v1/chats/rooms/helpers";

/** How far back open loops and the cross-room lists look. */
const LOOKBACK_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_LISTED = 50;

/** Signal fields every derivation reads, corrections oldest first. */
export const chatSignalSelect = {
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
} as const satisfies Prisma.ChatMessageSignalSelect;

/**
 * SQL predicate: message `m` is unread for the viewer, by the same
 * baselines as room unread: a top-level message after the room's last read,
 * a reply after the Thread's Look (else the viewer's join). Needs the
 * `room_read` and `thread_read` joins.
 */
function sqlUnreadForViewer(): Prisma.Sql {
  return Prisma.sql`(
    (m."parentMessageId" IS NULL
      AND m."createdAt" > COALESCE(room_read."lastReadAt", '-infinity'::timestamp))
    OR (m."parentMessageId" IS NOT NULL
      AND m."createdAt" > COALESCE(thread_read."lastReadAt", room_read."createdAt", '-infinity'::timestamp))
  )`;
}

function sqlReadJoins(userId: string): Prisma.Sql {
  return Prisma.sql`LEFT JOIN ${sharedTable("chat_room_read_state")} room_read
      ON room_read."roomId" = m."roomId" AND room_read."userId" = ${userId}
    LEFT JOIN ${sharedTable("chat_room_thread_read_state")} thread_read
      ON thread_read."parentMessageId" = m."parentMessageId" AND thread_read."userId" = ${userId}`;
}

/** SQL predicate: signal `s` asks something of the viewer. */
function sqlNeedsViewer(userId: string): Prisma.Sql {
  return Prisma.sql`(${userId} = ANY(s."addressedUserIds")
    AND (${sqlChatSignalHasTag("question")} OR ${sqlChatSignalHasTag("needsDecision")}))`;
}

/**
 * Unread messages per room that ask something of the viewer: a question or
 * a decision addressed to them. Rooms with none are absent.
 */
export async function getChatRoomNeedsYouCounts(
  roomIds: readonly string[],
  userId: string,
  client: Prisma.TransactionClient = prisma,
): Promise<Map<string, number>> {
  const ids = [...new Set(roomIds)];
  if (ids.length === 0) return new Map();
  const rows = await client.$queryRaw<Array<{ roomId: string; count: number }>>(
    Prisma.sql`WITH unread_addressed AS MATERIALIZED (
      SELECT s.id, s.probabilities, s."addressedUserIds", m."roomId"
      FROM ${sharedTable("chat_message_signal")} s
      CROSS JOIN LATERAL (
        SELECT m."roomId", m."parentMessageId", m."createdAt", m."deletedAt", m."senderUserId"
        FROM ${sharedTable("chat_room_message")} m
        WHERE m.id = s."messageId"
        LIMIT 1
      ) m
      ${sqlReadJoins(userId)}
      WHERE s."roomId" = ANY(${ids}::uuid[])
        AND s.state = 'tagged'
        AND ${userId} = ANY(s."addressedUserIds")
        AND m."deletedAt" IS NULL
        AND (m."senderUserId" IS NULL OR m."senderUserId" <> ${userId})
        AND ${sqlUnreadForViewer()}
    )
    SELECT s."roomId" AS "roomId", COUNT(*)::int AS count
    FROM unread_addressed s
    WHERE ${sqlNeedsViewer(userId)}
    GROUP BY s."roomId"`,
  );
  return new Map(rows.map((row) => [row.roomId, Number(row.count)]));
}

export interface ChatCatchUp {
  /** Unread messages from others, tagged or not. */
  unreadCount: number;
  /** Unread messages Jev has read; the rest are too short or still waiting. */
  taggedCount: number;
  buckets: { bucket: ChatCatchUpBucket; count: number; messageIds: string[] }[];
}

/** What a room holds for the viewer since they last read it, by bucket. */
export async function getChatRoomCatchUp(
  roomId: string,
  userId: string,
): Promise<ChatCatchUp> {
  await requireChatRoomUserMembership(roomId, userId, prisma);
  const rows = await prisma.$queryRaw<
    Array<{ id: string; signalId: string | null }>
  >(
    Prisma.sql`SELECT m.id, s.id AS "signalId"
    FROM ${sharedTable("chat_room_message")} m
    LEFT JOIN ${sharedTable("chat_message_signal")} s ON s."messageId" = m.id AND s.state = 'tagged'
    ${sqlReadJoins(userId)}
    WHERE m."roomId" = ${roomId}::uuid
      AND m."deletedAt" IS NULL
      AND m."parentMessageId" IS NULL
      AND (m."senderUserId" IS NULL OR m."senderUserId" <> ${userId})
      AND ${sqlUnreadForViewer()}
    ORDER BY m."createdAt" ASC`,
  );
  const signals = await prisma.chatMessageSignal.findMany({
    where: {
      id: {
        in: rows.flatMap((row) => (row.signalId ? [row.signalId] : [])),
      },
    },
    select: { messageId: true, ...chatSignalSelect },
  });
  const byMessage = new Map(
    signals.map((signal) => [signal.messageId, signal]),
  );
  const buckets = new Map<ChatCatchUpBucket, string[]>();
  for (const row of rows) {
    const signal = byMessage.get(row.id);
    if (!signal) continue;
    const bucket = chatCatchUpBucket(
      storedChatSignalTags(signal),
      signal.addressedUserIds,
      userId,
    );
    if (bucket) buckets.set(bucket, [...(buckets.get(bucket) ?? []), row.id]);
  }
  return {
    unreadCount: rows.length,
    taggedCount: signals.length,
    buckets: CHAT_CATCH_UP_BUCKETS.flatMap((bucket) => {
      const messageIds = buckets.get(bucket);
      return messageIds
        ? [{ bucket, count: messageIds.length, messageIds }]
        : [];
    }),
  };
}

/** A room's messages that carry one tag, newest first, for a log view. */
export async function listChatRoomMessagesWithTag(
  roomId: string,
  userId: string,
  tag: ChatSignalTag,
  page: { cursor?: string; take: number },
) {
  await requireChatRoomUserMembership(roomId, userId, prisma);
  const cursorAt = page.cursor
    ? (
        await prisma.chatRoomMessage.findFirst({
          where: { id: page.cursor, roomId },
          select: { createdAt: true },
        })
      )?.createdAt
    : undefined;
  const rows = await prisma.$queryRaw<Array<{ id: string; total: number }>>(
    Prisma.sql`SELECT m.id, COUNT(*) OVER ()::int AS total
    FROM ${sharedTable("chat_message_signal")} s
    INNER JOIN ${sharedTable("chat_room_message")} m ON m.id = s."messageId"
    WHERE s."roomId" = ${roomId}::uuid
      AND s.state = 'tagged'
      AND m."deletedAt" IS NULL
      AND ${sqlChatSignalHasTag(tag)}
      ${cursorAt ? Prisma.sql`AND m."createdAt" < ${cursorAt}` : Prisma.empty}
    ORDER BY m."createdAt" DESC
    LIMIT ${page.take + 1}`,
  );
  const hasMore = rows.length > page.take;
  const ids = rows.slice(0, page.take).map((row) => row.id);
  const messages = await withChatRoomReplyCounts(
    prisma,
    await prisma.chatRoomMessage.findMany({
      where: { id: { in: ids } },
      include: chatRoomMessageInclude,
    }),
  );
  const order = new Map(ids.map((id, index) => [id, index]));
  messages.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  return {
    messages,
    total: rows[0]?.total ?? 0,
    nextCursor: hasMore ? (ids.at(-1) ?? null) : null,
  };
}

/**
 * Decisions across every room the reader's sidebar lists, read or not, muted
 * or not, Thread replies too: messages carrying `decisionMade` after readers'
 * corrections. Newest first; `after` is a position, not a row, so equal
 * timestamps and a since-deleted boundary message lose nothing.
 */
export async function listChatDecisions(
  userId: string,
  organizationId: string | null,
  page: { after?: { createdAt: Date; id: string }; take: number },
) {
  // Muting silences alerts, not access: a decision log must not hide a room
  // the reader can still open.
  const rooms = await prisma.chatRoom.findMany({
    where: {
      ...membershipVisibleActiveRoomWhere(organizationId),
      userMembers: { some: { userId } },
    },
    select: { id: true },
  });
  if (rooms.length === 0) return { messages: [], total: 0, hasMore: false };
  const rows = await prisma.$queryRaw<Array<{ id: string; total: number }>>(
    Prisma.sql`WITH decisions AS (
      SELECT m.id, m."createdAt"
      FROM ${sharedTable("chat_message_signal")} s
      INNER JOIN ${sharedTable("chat_room_message")} m ON m.id = s."messageId"
      WHERE s."roomId" = ANY(${rooms.map((room) => room.id)}::uuid[])
        AND s.state = 'tagged'
        AND m."deletedAt" IS NULL
        AND ${sqlChatSignalHasTag("decisionMade")}
    )
    SELECT id, (SELECT COUNT(*) FROM decisions)::int AS total
    FROM decisions
    ${page.after ? Prisma.sql`WHERE ("createdAt", id) < (${page.after.createdAt}, ${page.after.id}::uuid)` : Prisma.empty}
    ORDER BY "createdAt" DESC, id DESC
    LIMIT ${page.take + 1}`,
  );
  const ids = rows.slice(0, page.take).map((row) => row.id);
  const messages = await loadListedMessages(ids);
  const order = new Map(ids.map((id, index) => [id, index]));
  messages.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  return {
    messages,
    total: rows[0]?.total ?? 0,
    hasMore: rows.length > page.take,
  };
}

/** The rooms a reader's cross-room lists read: what their sidebar lists, unmuted. */
async function readerRooms(userId: string, organizationId: string | null) {
  return prisma.chatRoom.findMany({
    where: {
      ...membershipVisibleActiveRoomWhere(organizationId),
      userMembers: { some: { userId, mutedAt: null } },
    },
    select: { id: true, name: true, groupName: true, kind: true },
  });
}

export interface ChatSignalListItem {
  kind: ChatOpenLoopKind | "needsYou";
  room: { id: string; name: string; kind: string };
  message: Prisma.ChatRoomMessageGetPayload<{
    include: typeof chatRoomMessageInclude;
  }> & { threadReplyCount: number };
  dueAt: Date | null;
}

async function loadListedMessages(ids: readonly string[]) {
  return withChatRoomReplyCounts(
    prisma,
    await prisma.chatRoomMessage.findMany({
      where: { id: { in: [...ids] } },
      include: chatRoomMessageInclude,
    }),
  );
}

/**
 * The reader's open loops across their rooms: questions and decisions asked
 * of them that they have not answered after a few hours, and their own
 * commitments whose date has passed. Newest first.
 */
export async function listChatOpenLoops(
  userId: string,
  organizationId: string | null,
  now = new Date(),
): Promise<ChatSignalListItem[]> {
  const rooms = await readerRooms(userId, organizationId);
  if (rooms.length === 0) return [];
  const since = new Date(now.getTime() - LOOKBACK_MS);
  const signals = await prisma.chatMessageSignal.findMany({
    where: {
      roomId: { in: rooms.map((room) => room.id) },
      state: "tagged",
      loopClosedAt: null,
      createdAt: { gte: since },
      message: { deletedAt: null },
      OR: [
        {
          addressedUserIds: { has: userId },
          message: {
            createdAt: {
              lte: new Date(now.getTime() - OPEN_QUESTION_AFTER_MS),
            },
          },
        },
        {
          message: { senderUserId: userId },
          commitmentDueAt: { lte: now },
        },
      ],
    },
    orderBy: { createdAt: "desc" },
    take: MAX_LISTED * 2,
    select: {
      messageId: true,
      ...chatSignalSelect,
      message: {
        select: {
          roomId: true,
          parentMessageId: true,
          senderUserId: true,
          createdAt: true,
        },
      },
    },
  });
  const loops: {
    messageId: string;
    kind: ChatOpenLoopKind;
    dueAt: Date | null;
  }[] = [];
  for (const signal of signals) {
    const { message } = signal;
    const viewerRepliedAfter =
      message.senderUserId !== userId &&
      (await prisma.chatRoomMessage.count({
        where: {
          roomId: message.roomId,
          senderUserId: userId,
          deletedAt: null,
          createdAt: { gt: message.createdAt },
          // An answer lands in the same conversation: the Thread the
          // question sits in, or the channel itself.
          ...(message.parentMessageId
            ? {
                OR: [
                  { parentMessageId: message.parentMessageId },
                  { id: message.parentMessageId },
                ],
              }
            : {
                OR: [
                  { parentMessageId: null },
                  { parentMessageId: signal.messageId },
                ],
              }),
        },
        take: 1,
      })) > 0;
    const kind = chatOpenLoopKind({
      signal,
      viewerId: userId,
      senderUserId: message.senderUserId,
      sentAt: message.createdAt,
      viewerRepliedAfter,
      now,
    });
    if (kind) {
      loops.push({
        messageId: signal.messageId,
        kind,
        dueAt: kind === "commitment" ? signal.commitmentDueAt : null,
      });
    }
    if (loops.length >= MAX_LISTED) break;
  }
  const messages = await loadListedMessages(
    loops.map((loop) => loop.messageId),
  );
  const roomById = new Map(rooms.map((room) => [room.id, room]));
  return loops.flatMap((loop) => {
    const message = messages.find(
      (candidate) => candidate.id === loop.messageId,
    );
    const room = message && roomById.get(message.roomId);
    if (!message || !room) return [];
    return [
      {
        kind: loop.kind,
        room: {
          id: room.id,
          name: room.groupName ?? room.name,
          kind: room.kind,
        },
        message,
        dueAt: loop.dueAt,
      },
    ];
  });
}

/** The signal of a message the viewer can read; 404 otherwise. */
async function requireReadableSignal(messageId: string, userId: string) {
  const signal = await prisma.chatMessageSignal.findUnique({
    where: { messageId },
    select: {
      id: true,
      roomId: true,
      state: true,
      message: { select: { deletedAt: true } },
    },
  });
  if (!signal || signal.message.deletedAt || signal.state !== "tagged") {
    throw notFound("This message has no signal");
  }
  await requireChatRoomUserMembership(signal.roomId, userId, prisma);
  return signal;
}

/**
 * A reader corrects one tag. The correction applies for every reader, and
 * Jev's own probability stays stored beside it.
 */
export async function correctChatMessageSignal(input: {
  messageId: string;
  userId: string;
  tag: ChatSignalTag;
  applies: boolean;
}): Promise<{ roomId: string }> {
  const signal = await requireReadableSignal(input.messageId, input.userId);
  await prisma.chatMessageSignalCorrection.upsert({
    where: {
      signalId_userId_tag: {
        signalId: signal.id,
        userId: input.userId,
        tag: input.tag,
      },
    },
    create: {
      signalId: signal.id,
      userId: input.userId,
      tag: input.tag,
      applies: input.applies,
    },
    update: { applies: input.applies },
  });
  return { roomId: signal.roomId };
}

/**
 * Closes or reopens a message's open loop: made into a Task, dismissed, or
 * brought back. A Task id must be one the viewer can see.
 */
export async function setChatMessageSignalLoop(input: {
  messageId: string;
  userId: string;
  workspaceId: string;
  closed: boolean;
  taskId?: string | null;
}): Promise<{ roomId: string }> {
  const signal = await requireReadableSignal(input.messageId, input.userId);
  if (input.taskId) {
    const task = await prisma.task.findFirst({
      where: { id: input.taskId, workspaceId: input.workspaceId },
      select: { id: true },
    });
    if (!task) throw notFound("Task not found");
  }
  await prisma.chatMessageSignal.update({
    where: { id: signal.id },
    data: input.closed
      ? { loopClosedAt: new Date(), loopTaskId: input.taskId ?? null }
      : { loopClosedAt: null, loopTaskId: null },
  });
  return { roomId: signal.roomId };
}
