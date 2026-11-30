import { sharedTable } from "@sokosumi/database/sql-tables";

import prisma from "@/lib/db/prisma";
import { sqlMessageAttentionAt } from "@/routes/v1/chats/rooms/room-unread";
import {
  loadListedMessages,
  placeholders,
  readerRooms,
  sqlNeedsViewer,
  sqlReadJoins,
  sqlUnreadForViewer,
} from "@/services/chat-signal-views.service";

/**
 * SQL predicate: message `m` in room `r` belongs in the viewer's Feed. It is
 * live, from someone else, and one of: a person's message in a Direct, a
 * message that mentions the viewer, a question or decision Jev addressed to
 * the viewer, or an agent's answer to a message the viewer sent or was
 * mentioned in. An agent answer counts once it is complete: a Thought
 * placeholder still waiting, or one that failed, is not an answer. An agent
 * answer in a room with one person is that person's own conversation with the
 * agent, so it stays out. The viewer must still be an unmuted member of a
 * room that is not archived when the query runs: the room list is read
 * first, and a removal, a mute or an archive between the two reads must not
 * leak that room's messages.
 */
function sqlFeedCandidate(userSql: string): string {
  return `m."deletedAt" IS NULL
    AND r."archivedAt" IS NULL
    AND m."senderUserId" IS DISTINCT FROM ${userSql}
    AND EXISTS (
      SELECT 1 FROM ${sharedTable("chat_room_user_member").sql} viewer
      WHERE viewer."roomId" = m."roomId" AND viewer."userId" = ${userSql}
        AND viewer."mutedAt" IS NULL)
    AND (${feedReasons(userSql)
      .map(([, sql]) => sql)
      .join("\n      OR ")})`;
}

/** Why a message is in the Feed, the first that holds when several do. */
export type ChatFeedReason = "mention" | "asked" | "answer" | "direct";

/** Each Feed reason and its SQL test of message `m` in room `r`. */
function feedReasons(userSql: string): Array<[ChatFeedReason, string]> {
  return [
    [
      "mention",
      `EXISTS (
        SELECT 1 FROM ${sharedTable("chat_room_user_mention").sql} mention
        WHERE mention."messageId" = m.id AND mention."userId" = ${userSql})`,
    ],
    [
      "asked",
      `EXISTS (
        SELECT 1 FROM ${sharedTable("chat_message_signal").sql} s
        WHERE s."messageId" = m.id AND s.state = 'tagged'
          AND ${sqlNeedsViewer(userSql)})`,
    ],
    [
      "answer",
      `(EXISTS (
          SELECT 1 FROM ${sharedTable("chat_room_mention").sql} asked
          INNER JOIN ${sharedTable("chat_room_message").sql} source ON source.id = asked."messageId"
          WHERE asked."responseMessageId" = m.id
            AND asked.status = 'responded'
            AND (source."senderUserId" = ${userSql}
              OR EXISTS (
                SELECT 1 FROM ${sharedTable("chat_room_user_mention").sql} source_mention
                WHERE source_mention."messageId" = source.id
                  AND source_mention."userId" = ${userSql})))
        AND (SELECT COUNT(*) FROM ${sharedTable("chat_room_user_member").sql} member
          WHERE member."roomId" = m."roomId") > 1)`,
    ],
    ["direct", `(r.kind = 'direct' AND m."senderUserId" IS NOT NULL)`],
  ];
}

/** SQL: the first reason that holds for `m`. */
function sqlFeedReason(userSql: string): string {
  return `CASE ${feedReasons(userSql)
    .map(([reason, sql]) => `WHEN ${sql} THEN '${reason}'`)
    .join(" ")} END`;
}

/**
 * SQL: the message a reader needs before `m` to follow it. A Thread reply's
 * Thread start; otherwise the room's live top-level message just before it.
 * A join, leave or rename note is not context, so it is skipped.
 */
const sqlBeforeId = `COALESCE(m."parentMessageId", (
  SELECT p.id FROM ${sharedTable("chat_room_message").sql} p
  WHERE p."roomId" = m."roomId" AND p."parentMessageId" IS NULL
    AND p."deletedAt" IS NULL
    AND p."metadata"->'membership' IS NULL
    AND p."metadata"->'groupNameChange' IS NULL
    AND (p."createdAt", p.id) < (m."createdAt", m.id)
  ORDER BY p."createdAt" DESC, p.id DESC
  LIMIT 1))`;

/**
 * The viewer's Feed: the chat messages that need them, across the rooms
 * their sidebar lists, unmuted, Thread replies too. Newest first; `after` is
 * a position, not a row, so equal timestamps and a since-deleted boundary
 * message lose nothing.
 */
export async function listChatFeed(
  userId: string,
  organizationId: string | null,
  page: { after?: { createdAt: Date; id: string }; take: number },
) {
  const rooms = await readerRooms(userId, organizationId);
  if (rooms.length === 0) return { items: [], hasMore: false, unreadCount: 0 };
  const n = rooms.length;
  const user = `$${n + 1}`;
  const roomIds = rooms.map((room) => room.id);
  const [rows, unread] = await Promise.all([
    prisma.$queryRawUnsafe<
      Array<{ id: string; reason: ChatFeedReason; beforeId: string | null }>
    >(
      // Reason and before run on the page only: Postgres can project a
      // subquery for every candidate row below the sort.
      `SELECT m.id, ${sqlFeedReason(user)} AS reason, ${sqlBeforeId} AS "beforeId"
      FROM (
        SELECT m.id, m."roomId", m."createdAt", m."parentMessageId",
          m."senderUserId"
        FROM ${sharedTable("chat_room_message").sql} m
        INNER JOIN ${sharedTable("chat_room").sql} r ON r.id = m."roomId"
        WHERE m."roomId" IN (${placeholders(n)})
          AND ${sqlFeedCandidate(user)}
          ${page.after ? `AND (m."createdAt", m.id) < ($${n + 3}, $${n + 4}::uuid)` : ""}
        ORDER BY m."createdAt" DESC, m.id DESC
        LIMIT $${n + 2}
      ) m
      INNER JOIN ${sharedTable("chat_room").sql} r ON r.id = m."roomId"
      ORDER BY m."createdAt" DESC, m.id DESC`,
      ...roomIds,
      userId,
      page.take + 1,
      ...(page.after ? [page.after.createdAt, page.after.id] : []),
    ),
    // Unread by attention time: an agent answer completes after its Thought
    // placeholder was posted, and reading the placeholder must not mark the
    // answer read. Paging keeps `createdAt`, the message's place in time.
    prisma.$queryRawUnsafe<Array<{ count: number }>>(
      `SELECT COUNT(*)::int AS count
      FROM ${sharedTable("chat_room_message").sql} m
      INNER JOIN ${sharedTable("chat_room").sql} r ON r.id = m."roomId"
      ${sqlReadJoins(user)}
      WHERE m."roomId" IN (${placeholders(n)})
        AND ${sqlFeedCandidate(user)}
        AND ${sqlUnreadForViewer(sqlMessageAttentionAt("m"))}`,
      ...roomIds,
      userId,
    ),
  ]);
  const listed = rows.slice(0, page.take);
  const ids = listed.map((row) => row.id);
  const beforeIds = listed.flatMap((row) => row.beforeId ?? []);
  const messages = new Map(
    (await loadListedMessages([...new Set([...ids, ...beforeIds])])).map(
      (message) => [message.id, message],
    ),
  );
  const roomById = new Map(rooms.map((room) => [room.id, room]));
  const items = listed.flatMap(({ id, reason, beforeId }) => {
    const message = messages.get(id);
    const before = beforeId ? messages.get(beforeId) : undefined;
    const room = message && roomById.get(message.roomId);
    if (!message || !room) return [];
    return [
      {
        lane: "feed" as const,
        room: {
          id: room.id,
          name: room.groupName ?? room.name,
          kind: room.kind,
        },
        reason,
        message,
        // The same room only: a row that names another room's message as
        // its Thread start must not show that message here.
        before:
          before && !before.deletedAt && before.roomId === message.roomId
            ? before
            : null,
      },
    ];
  });
  return {
    items,
    hasMore: rows.length > page.take,
    unreadCount: Number(unread[0]?.count ?? 0),
  };
}
