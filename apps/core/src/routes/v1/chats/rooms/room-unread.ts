import type { Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";

import {
  CHAT_ROOM_UNREAD_THREAD_CAP,
  CHAT_ROOM_UNREAD_THREAD_CONTENT_CHARS,
  chatRoomSchema,
} from "@/schemas/chat-room.schema";
import { getChatRoomNeedsYouCounts } from "@/services/chat-signal-views.service";
import {
  type ChatRoomSidebarFlags,
  type ChatRoomWithMembers,
  chatRoomMessageInclude,
  getChatRoomPinnedMessageCounts,
  getChatRoomSidebarFlags,
  loadFormerDirectUserMembers,
  mapChatRoom,
  mapChatRoomMessage,
  normalizeUniqueStrings,
  resolvePeerInActiveOrganization,
  viewerSidebarFlagsFromRoom,
  withChatRoomReplyCounts,
} from "./helpers";
import { getChatRoomUnreadMentionCounts } from "./room-mention-counts";

/**
 * A completed response becomes readable when its mention reaches responded.
 * Reading a Thought placeholder cannot consume an answer that arrives later.
 * Ordinary edits do not change the mention's terminal timestamp. Keep message
 * createdAt for timeline position and pagination. Aliases are code constants.
 */
export function sqlMessageAttentionAt(alias: "message" | "reply"): string {
  return `GREATEST(${alias}."createdAt", (
    SELECT response_mention."updatedAt"
    FROM ${sharedTable("chat_room_mention").sql} response_mention
    WHERE response_mention."responseMessageId" = ${alias}.id
      AND response_mention.status = 'responded'
  ))`;
}

/** `$1::uuid, …, $n::uuid`: the room ids lead every multi-room query. */
function sqlRoomIdPlaceholders(count: number): string {
  return Array.from(
    { length: count },
    (_, index) => `$${index + 1}::uuid`,
  ).join(", ");
}

/**
 * SQL predicate: viewer is a Participant of `parent` (ADR-0013).
 * Parent author, remaining own reply, or remaining user mention on parent/reply.
 * The viewer's replies and mentions in the requested rooms form sets PostgreSQL
 * can build once per query, even when a busy Thread has many replies to check.
 */
function sqlViewerIsThreadParticipant(
  roomIdPlaceholders: string,
  userIdSql: string,
): string {
  return `(
    parent."senderUserId" = ${userIdSql}
    OR (parent."roomId", parent.id) IN (
      SELECT own_reply."roomId", own_reply."parentMessageId"
      FROM ${sharedTable("chat_room_message").sql} own_reply
      WHERE own_reply."senderUserId" = ${userIdSql}
        AND own_reply."roomId" IN (${roomIdPlaceholders})
        AND own_reply."parentMessageId" IS NOT NULL
        AND own_reply."deletedAt" IS NULL
    )
    OR (parent."roomId", parent.id) IN (
      SELECT um_msg."roomId", COALESCE(um_msg."parentMessageId", um_msg.id)
      FROM ${sharedTable("chat_room_user_mention").sql} um
      INNER JOIN ${sharedTable("chat_room_message").sql} um_msg
        ON um_msg.id = um."messageId"
      WHERE um."userId" = ${userIdSql}
        AND um_msg."roomId" IN (${roomIdPlaceholders})
        AND um_msg."deletedAt" IS NULL
    )
  )`;
}

/**
 * SQL predicate: this `reply` pages the viewer.
 *
 * The viewer Participates in `parent` and has not muted that Thread, or they
 * are named on this reply. A user mention breaks through mute: muting a
 * Thread silences its chatter, and being addressed by name is not chatter.
 * Mute never changes Participant, so unmuting restores the Thread to exactly
 * the attention it would have had.
 *
 * Requires the `thread_read` and `reply` aliases, which every caller joins
 * for the look baseline.
 */
function sqlThreadReplyPagesViewer(
  roomIdPlaceholders: string,
  userIdSql: string,
): string {
  return `(
    (
      thread_read."mutedAt" IS NULL
      AND ${sqlViewerIsThreadParticipant(roomIdPlaceholders, userIdSql)}
    )
    OR EXISTS (
      SELECT 1
      FROM ${sharedTable("chat_room_user_mention").sql} reply_mention
      WHERE reply_mention."userId" = ${userIdSql}
        AND reply_mention."messageId" = reply.id
    )
  )`;
}

/**
 * SQL `FROM … WHERE` for every reply that is Thread unread to the viewer.
 *
 * One fragment for the room's Thread unread number and for the lists of
 * unread Threads, the sidebar's and the Threads view's, so a Thread can never
 * be listed while contributing nothing to the number, or the reverse
 * (ADR-0037). Exposes the `reply`, `parent`, `thread_read` and `room_read`
 * aliases.
 */
function sqlUnreadThreadReplies(
  roomIdPlaceholders: string,
  userIdSql: string,
): string {
  return `FROM ${sharedTable("chat_room_message").sql} reply
      INNER JOIN ${sharedTable("chat_room_message").sql} parent
        ON parent.id = reply."parentMessageId"
        AND parent."roomId" = reply."roomId"
      LEFT JOIN ${sharedTable("chat_room_thread_read_state").sql} thread_read
        ON thread_read."parentMessageId" = parent.id
        AND thread_read."userId" = ${userIdSql}
      LEFT JOIN ${sharedTable("chat_room_read_state").sql} room_read
        ON room_read."roomId" = reply."roomId"
        AND room_read."userId" = ${userIdSql}
      WHERE reply."roomId" IN (${roomIdPlaceholders})
        AND reply."parentMessageId" IS NOT NULL
        AND reply."deletedAt" IS NULL
        AND parent."deletedAt" IS NULL
        AND parent."parentMessageId" IS NULL
        AND ${sqlThreadReplyPagesViewer(roomIdPlaceholders, userIdSql)}
        AND ${sqlMessageAttentionAt("reply")} > COALESCE(
          thread_read."lastReadAt",
          room_read."createdAt",
          '-infinity'::timestamp
        )
        AND (reply."senderUserId" IS NULL OR reply."senderUserId" <> ${userIdSql})`;
}

/**
 * SQL `FROM … WHERE` for every top-level message that is Room unread to the
 * viewer: after Room last-read, not their own, not deleted.
 *
 * One fragment for the Room unread number and for the Unread divider, so the
 * divider can never sit above a message the number leaves out. Exposes the
 * `message` and `read_state` aliases.
 */
function sqlUnreadRoomMessages(
  roomIdPlaceholders: string,
  userIdSql: string,
): string {
  return `FROM ${sharedTable("chat_room_message").sql} message
      LEFT JOIN ${sharedTable("chat_room_read_state").sql} read_state
        ON read_state."roomId" = message."roomId"
        AND read_state."userId" = ${userIdSql}
      WHERE message."roomId" IN (${roomIdPlaceholders})
        AND message."parentMessageId" IS NULL
        AND message."deletedAt" IS NULL
        -- A Group name change has no sender, so it would be unread even for
        -- whoever made it; a rename never marks the room unread.
        AND message."metadata"->'groupNameChange' IS NULL
        AND ${sqlMessageAttentionAt("message")} > COALESCE(read_state."lastReadAt", '-infinity'::timestamp)
        AND (message."senderUserId" IS NULL OR message."senderUserId" <> ${userIdSql})`;
}

/**
 * The message the viewer's Unread divider sits above: the oldest Room unread
 * message in reading order, or null when the room has no Room unread.
 *
 * Marked unread alone names no message, and Thread replies are never top
 * level, so neither places it.
 */
export async function getChatRoomFirstUnreadMessage(
  roomId: string,
  userId: string,
  tx: Prisma.TransactionClient,
): Promise<{ id: string; createdAt: Date } | null> {
  const rows = await tx.$queryRawUnsafe<Array<{ id: string; createdAt: Date }>>(
    `
    SELECT message.id, message."createdAt"
    ${sqlUnreadRoomMessages("$1::uuid", "$2")}
    ORDER BY message."createdAt" ASC, message.id ASC
    LIMIT 1
  `,
    roomId,
    userId,
  );
  return rows[0] ?? null;
}

/**
 * A room's unread, as its two addends: Room unread and Thread unread
 * (ADR-0037).
 *
 * `channel` is what Room last-read clears. `thread` is what Looking a Thread
 * clears. They are reported separately because a reader who clears a channel
 * must see its mark go quiet, and folding the two made that impossible.
 * `total` is the sum, which is what `unreadCount` has always meant on the wire.
 */
interface ChatRoomUnreadBreakdown {
  channel: number;
  thread: number;
  total: number;
}

/** Zero unread on both legs. Rooms missing from a count map read as this. */
function emptyChatRoomUnreadBreakdown(): ChatRoomUnreadBreakdown {
  return { channel: 0, thread: 0, total: 0 };
}

/**
 * The three unread fields a room summary carries, from one breakdown.
 *
 * `unreadCount` stays the total so existing clients keep their meaning; the
 * two halves are additive (ADR-0037). A room with nothing unread is absent
 * from the map, and reads as zero in all three. One helper so the routes that
 * build a summary cannot drift from each other.
 */
export function unreadCountFields(
  breakdown: ChatRoomUnreadBreakdown | undefined,
): {
  unreadCount: number;
  channelUnreadCount: number;
  threadUnreadCount: number;
} {
  const { channel, thread, total } =
    breakdown ?? emptyChatRoomUnreadBreakdown();
  return {
    unreadCount: total,
    channelUnreadCount: channel,
    threadUnreadCount: thread,
  };
}

/**
 * Fast sargable CTEs for per-room top-level unread message counts.
 *
 * Splits `GREATEST(message."createdAt", response_mention."updatedAt") > lastReadAt`
 * into two disjoint index-driven branches:
 * 1. `direct_channel_counts`: `LATERAL` index range scan on
 *    `(roomId, parentMessageId, createdAt)` for
 *    `message."createdAt" > COALESCE(read_state."lastReadAt", '-infinity')`.
 *    The aggregate inside `LATERAL` prevents PostgreSQL from flattening it into
 *    a table scan when estimating `(metadata -> 'groupNameChange') IS NULL`.
 * 2. `late_responded_channel_counts`: rare Thought placeholders created at or
 *    before `lastReadAt` whose `chat_room_mention` reached `status = 'responded'`
 *    after `lastReadAt`. Only rooms with a non-null `lastReadAt` can match;
 *    rooms without a read state already have every message counted in
 *    `direct_channel_counts`.
 */
function sqlChannelUnreadCountsCtes(
  roomIdPlaceholders: string,
  userIdSql: string,
): string {
  return `target_rooms AS MATERIALIZED (
      SELECT
        r."roomId",
        read_state."lastReadAt" AS "rawLastReadAt",
        COALESCE(read_state."lastReadAt", '-infinity'::timestamp) AS "lastReadAt",
        COALESCE(read_state."createdAt", '-infinity'::timestamp) AS "joinedAt"
      FROM unnest(ARRAY[${roomIdPlaceholders}]) AS r("roomId")
      LEFT JOIN ${sharedTable("chat_room_read_state").sql} read_state
        ON read_state."roomId" = r."roomId"
        AND read_state."userId" = ${userIdSql}
    ),
    recent_channel_responded AS MATERIALIZED (
      SELECT
        response_mention."responseMessageId",
        response_mention."updatedAt"
      FROM ${sharedTable("chat_room_mention").sql} response_mention
      WHERE response_mention.status = 'responded'
        AND response_mention."responseMessageId" IS NOT NULL
        AND response_mention."updatedAt" > (
          SELECT MIN(tr."rawLastReadAt")
          FROM target_rooms tr
          WHERE tr."rawLastReadAt" IS NOT NULL
        )
    ),
    direct_channel_counts AS (
      SELECT tr."roomId", direct.cnt
      FROM target_rooms tr
      CROSS JOIN LATERAL (
        SELECT COUNT(*)::int AS cnt
        FROM ${sharedTable("chat_room_message").sql} message
        WHERE message."roomId" = tr."roomId"
          AND message."createdAt" > tr."lastReadAt"
          AND message."parentMessageId" IS NULL
          AND message."deletedAt" IS NULL
          -- A Group name change has no sender, so it would be unread even for
          -- whoever made it; a rename never marks the room unread.
          AND message."metadata"->'groupNameChange' IS NULL
          AND (message."senderUserId" IS NULL OR message."senderUserId" <> ${userIdSql})
      ) direct
      WHERE direct.cnt > 0
    ),
    late_responded_channel_counts AS (
      SELECT message."roomId", COUNT(*)::int AS cnt
      FROM recent_channel_responded rr
      CROSS JOIN LATERAL (
        SELECT
          m."roomId",
          m."createdAt",
          m."parentMessageId",
          m."deletedAt",
          m."metadata",
          m."senderUserId"
        FROM ${sharedTable("chat_room_message").sql} m
        WHERE m.id = rr."responseMessageId"
        LIMIT 1
      ) message
      INNER JOIN target_rooms tr
        ON tr."roomId" = message."roomId"
        AND tr."rawLastReadAt" IS NOT NULL
        AND rr."updatedAt" > tr."rawLastReadAt"
        AND message."createdAt" <= tr."rawLastReadAt"
      WHERE message."parentMessageId" IS NULL
        AND message."deletedAt" IS NULL
        AND message."metadata"->'groupNameChange' IS NULL
        AND (message."senderUserId" IS NULL OR message."senderUserId" <> ${userIdSql})
      GROUP BY message."roomId"
    ),
    channel_unread AS (
      SELECT "roomId", SUM(cnt)::int AS "unreadCount"
      FROM (
        SELECT "roomId", cnt FROM direct_channel_counts
        UNION ALL
        SELECT "roomId", cnt FROM late_responded_channel_counts
      ) channel_parts
      GROUP BY "roomId"
    )`;
}

/**
 * Fast CTEs for unread Thread replies in `target_rooms`, avoiding per-row
 * correlated lookups into `chat_room_mention` and full-table scans of parent
 * messages. Assumes `target_rooms` (`roomId`, `joinedAt`) is already in scope.
 */
function sqlUnreadThreadRepliesCtes(userIdSql: string): string {
  return `viewer_mentions AS MATERIALIZED (
      SELECT reply_mention."messageId"
      FROM ${sharedTable("chat_room_user_mention").sql} reply_mention
      WHERE reply_mention."userId" = ${userIdSql}
    ),
    viewer_thread_reads AS MATERIALIZED (
      SELECT
        thread_read."parentMessageId",
        thread_read."lastReadAt",
        thread_read."mutedAt"
      FROM ${sharedTable("chat_room_thread_read_state").sql} thread_read
      WHERE thread_read."userId" = ${userIdSql}
    ),
    responded_thread_mentions AS MATERIALIZED (
      SELECT
        response_mention."responseMessageId",
        response_mention."updatedAt"
      FROM ${sharedTable("chat_room_mention").sql} response_mention
      WHERE response_mention.status = 'responded'
        AND response_mention."responseMessageId" IS NOT NULL
    ),
    candidate_replies AS MATERIALIZED (
      SELECT
        reply.id,
        room_read."roomId",
        reply."parentMessageId",
        GREATEST(reply."createdAt", response_mention."updatedAt") AS "attentionAt",
        thread_read."mutedAt"
      FROM target_rooms room_read
      CROSS JOIN LATERAL (
        SELECT r.id, r."parentMessageId", r."createdAt"
        FROM ${sharedTable("chat_room_message").sql} r
        WHERE r."roomId" = room_read."roomId"
          AND r."parentMessageId" IS NOT NULL
          AND r."deletedAt" IS NULL
          AND (r."senderUserId" IS NULL OR r."senderUserId" <> ${userIdSql})
      ) reply
      LEFT JOIN viewer_thread_reads thread_read
        ON thread_read."parentMessageId" = reply."parentMessageId"
      LEFT JOIN responded_thread_mentions response_mention
        ON response_mention."responseMessageId" = reply.id
      WHERE reply."createdAt" > COALESCE(thread_read."lastReadAt", room_read."joinedAt")
        OR response_mention."updatedAt" > COALESCE(thread_read."lastReadAt", room_read."joinedAt")
    ),
    candidate_parents AS MATERIALIZED (
      SELECT
        parent.id,
        parent."roomId",
        parent."senderUserId",
        LEFT(parent.content, ${CHAT_ROOM_UNREAD_THREAD_CONTENT_CHARS}) AS "parentContent"
      FROM (
        SELECT DISTINCT "parentMessageId", "roomId"
        FROM candidate_replies
      ) cp
      CROSS JOIN LATERAL (
        SELECT m.id, m."roomId", m."senderUserId", m.content, m."deletedAt", m."parentMessageId"
        FROM ${sharedTable("chat_room_message").sql} m
        WHERE m.id = cp."parentMessageId"
        LIMIT 1
      ) parent
      WHERE parent."roomId" = cp."roomId"
        AND parent."deletedAt" IS NULL
        AND parent."parentMessageId" IS NULL
    ),
    own_replied_parents AS MATERIALIZED (
      SELECT cp.id, cp."roomId"
      FROM candidate_parents cp
      CROSS JOIN LATERAL (
        SELECT 1
        FROM ${sharedTable("chat_room_message").sql} own_reply
        WHERE own_reply."roomId" = cp."roomId"
          AND own_reply."parentMessageId" = cp.id
          AND own_reply."senderUserId" = ${userIdSql}
          AND own_reply."deletedAt" IS NULL
        LIMIT 1
      ) matched_own_reply
    ),
    viewer_mention_parents AS MATERIALIZED (
      SELECT DISTINCT COALESCE(um_msg."parentMessageId", um_msg.id) AS id, um_msg."roomId"
      FROM viewer_mentions vm
      CROSS JOIN LATERAL (
        SELECT m.id, m."roomId", m."parentMessageId", m."deletedAt"
        FROM ${sharedTable("chat_room_message").sql} m
        WHERE m.id = vm."messageId"
        LIMIT 1
      ) um_msg
      INNER JOIN target_rooms tr ON tr."roomId" = um_msg."roomId"
      WHERE um_msg."deletedAt" IS NULL
    ),
    scored_parents AS MATERIALIZED (
      SELECT
        parent.id,
        parent."roomId",
        parent."parentContent",
        (
          parent."senderUserId" = ${userIdSql}
          OR EXISTS (
            SELECT 1 FROM own_replied_parents o
            WHERE o.id = parent.id AND o."roomId" = parent."roomId"
          )
          OR EXISTS (
            SELECT 1 FROM viewer_mention_parents v
            WHERE v.id = parent.id AND v."roomId" = parent."roomId"
          )
        ) AS "isParticipant"
      FROM candidate_parents parent
    ),
    unread_thread_replies AS (
      SELECT
        cr.id AS "replyId",
        parent."roomId",
        parent.id AS "parentMessageId",
        parent."parentContent",
        cr."attentionAt",
        (reply_mention."messageId" IS NOT NULL) AS "isMentioned"
      FROM candidate_replies cr
      INNER JOIN scored_parents parent
        ON parent.id = cr."parentMessageId"
        AND parent."roomId" = cr."roomId"
      LEFT JOIN viewer_mentions reply_mention
        ON reply_mention."messageId" = cr.id
      WHERE (cr."mutedAt" IS NULL AND parent."isParticipant")
        OR reply_mention."messageId" IS NOT NULL
    )`;
}

/**
 * Per-room unread message counts for sidebar attention, one per leg.
 *
 * Dual baseline (matches the two read-state tables):
 * - Top-level messages (`parentMessageId IS NULL`): after room `lastReadAt`
 * - Thread replies: after per-thread look baseline
 *   (`ChatRoomThreadReadState.lastReadAt`, else room read-state `createdAt`,
 *   else -infinity), and only when that reply pages the viewer: they
 *   Participate in the Thread and have not muted it (ADR-0013, ADR-0030), or
 *   they are named on the reply. Room mark-read must not clear thread look
 *   contribution; looking a thread must.
 *
 * Soft-deleted messages and the viewer's own user messages are excluded.
 */
export async function getChatRoomUnreadCounts(
  roomIds: readonly string[],
  userId: string,
  tx: Prisma.TransactionClient,
): Promise<Map<string, ChatRoomUnreadBreakdown>> {
  const uniqueRoomIds = normalizeUniqueStrings(roomIds);
  if (uniqueRoomIds.length === 0) {
    return new Map();
  }

  const roomIdPlaceholders = sqlRoomIdPlaceholders(uniqueRoomIds.length);
  const userIdPlaceholder = `$${uniqueRoomIds.length + 1}`;

  const rows = await tx.$queryRawUnsafe<
    Array<{
      roomId: string;
      source: "channel" | "thread";
      unreadCount: number | bigint;
    }>
  >(
    `
    WITH ${sqlChannelUnreadCountsCtes(roomIdPlaceholders, userIdPlaceholder)},
    ${sqlUnreadThreadRepliesCtes(userIdPlaceholder)}
    SELECT "roomId", 'channel'::text AS source, "unreadCount"
    FROM channel_unread

    UNION ALL

    SELECT "roomId", 'thread'::text AS source, COUNT(*)::int AS "unreadCount"
    FROM unread_thread_replies
    GROUP BY "roomId"
  `,
    ...uniqueRoomIds,
    userId,
  );

  const byRoom = new Map<string, ChatRoomUnreadBreakdown>();
  for (const row of rows) {
    const breakdown = byRoom.get(row.roomId) ?? emptyChatRoomUnreadBreakdown();
    // The source literals are the breakdown's own keys, so a leg can only
    // land in its own half.
    breakdown[row.source] = Number(row.unreadCount);
    breakdown.total = breakdown.channel + breakdown.thread;
    byRoom.set(row.roomId, breakdown);
  }
  return byRoom;
}

/**
 * Per-room top-level (channel) unread counts only. Paired in parallel with
 * `listChatRoomUnreadThreadsWithCounts` so sidebar routes compute channel
 * unread, thread unread, and unread thread previews in one round trip without
 * scanning thread replies twice.
 */
async function getChatRoomChannelUnreadCounts(
  roomIds: readonly string[],
  userId: string,
  tx: Prisma.TransactionClient,
): Promise<Map<string, ChatRoomUnreadBreakdown>> {
  const uniqueRoomIds = normalizeUniqueStrings(roomIds);
  if (uniqueRoomIds.length === 0) {
    return new Map();
  }

  const roomIdPlaceholders = sqlRoomIdPlaceholders(uniqueRoomIds.length);
  const userIdPlaceholder = `$${uniqueRoomIds.length + 1}`;

  const rows = await tx.$queryRawUnsafe<
    Array<{
      roomId: string;
      source?: "channel" | "thread";
      unreadCount: number | bigint;
    }>
  >(
    `
    WITH ${sqlChannelUnreadCountsCtes(roomIdPlaceholders, userIdPlaceholder)}
    SELECT "roomId", 'channel'::text AS source, "unreadCount"
    FROM channel_unread
  `,
    ...uniqueRoomIds,
    userId,
  );

  const byRoom = new Map<string, ChatRoomUnreadBreakdown>();
  for (const row of rows) {
    const breakdown = byRoom.get(row.roomId) ?? emptyChatRoomUnreadBreakdown();
    const source = row.source ?? "channel";
    breakdown[source] = Number(row.unreadCount);
    breakdown.total = breakdown.channel + breakdown.thread;
    byRoom.set(row.roomId, breakdown);
  }
  return byRoom;
}

interface ChatRoomUnreadThreadPreview {
  parentMessageId: string;
  /** Where opening the Thread lands: the oldest reply still unread. */
  firstUnreadReplyId: string;
  /** The parent's raw content, cut short. The client builds the label. */
  parentContent: string;
  unreadReplyCount: number;
  /** How many of those unread replies name the viewer. */
  unreadMentionCount: number;
  /** When the newest unread reply came: what the list ranks by. */
  lastUnreadAt: Date;
}

export interface ChatRoomUnreadThreads {
  /** Newest unread reply first, at most `CHAT_ROOM_UNREAD_THREAD_CAP`. */
  threads: ChatRoomUnreadThreadPreview[];
  /** Every unread Thread in the room, so the overflow can state the rest. */
  unreadThreadCount: number;
  /**
   * Unread replies naming the viewer across every unread Thread in the room,
   * past the cap too, so a mention in a Thread the list leaves out still
   * reaches the Threads entry's pill.
   */
  unreadThreadMentionCount: number;
}

/** Empty unread-Thread bag. Rooms with no Thread unread, or a miss in the map. */
function emptyChatRoomUnreadThreads(): ChatRoomUnreadThreads {
  return { threads: [], unreadThreadCount: 0, unreadThreadMentionCount: 0 };
}

/**
 * SQL `SELECT` of one row per unread Thread in the given rooms, grouped from
 * `sqlUnreadThreadReplies`: where opening it lands, its parent's content, how
 * many replies are unread and how many name the viewer, and `lastUnreadAt`
 * to rank by. The sidebar's per-room list and the cross-room list both read
 * it, so neither can list a Thread the other leaves out.
 */
function sqlUnreadThreadsByParent(
  roomIdPlaceholders: string,
  userIdSql: string,
): string {
  const attentionAt = sqlMessageAttentionAt("reply");
  return `SELECT
        parent."roomId" AS "roomId",
        parent.id AS "parentMessageId",
        (ARRAY_AGG(reply.id ORDER BY ${attentionAt} ASC, reply.id ASC))[1]
          AS "firstUnreadReplyId",
        LEFT(parent.content, ${CHAT_ROOM_UNREAD_THREAD_CONTENT_CHARS})
          AS "parentContent",
        COUNT(*)::int AS "unreadReplyCount",
        COUNT(*) FILTER (
          WHERE EXISTS (
            SELECT 1
            FROM ${sharedTable("chat_room_user_mention").sql} named
            WHERE named."userId" = ${userIdSql}
              AND named."messageId" = reply.id
          )
        )::int AS "unreadMentionCount",
        MAX(${attentionAt}) AS "lastUnreadAt"
      ${sqlUnreadThreadReplies(roomIdPlaceholders, userIdSql)}
      -- parent.id is the primary key, so its other columns ride along.
      GROUP BY parent.id`;
}

interface UnreadThreadRow {
  roomId: string;
  parentMessageId: string;
  firstUnreadReplyId: string;
  parentContent: string;
  unreadReplyCount: number | bigint;
  unreadMentionCount: number | bigint | null;
  lastUnreadAt: Date;
}

function mapUnreadThreadRow(row: UnreadThreadRow): ChatRoomUnreadThreadPreview {
  return {
    parentMessageId: row.parentMessageId,
    firstUnreadReplyId: row.firstUnreadReplyId,
    parentContent: row.parentContent,
    unreadReplyCount: Number(row.unreadReplyCount),
    unreadMentionCount: Number(row.unreadMentionCount ?? 0),
    lastUnreadAt: row.lastUnreadAt,
  };
}

/**
 * The top unread Threads per room AND each room's total `threadUnreadCount`
 * in one pass over `sqlUnreadThreadRepliesCtes`.
 */
export async function listChatRoomUnreadThreadsWithCounts(
  roomIds: readonly string[],
  userId: string,
  tx: Prisma.TransactionClient,
): Promise<{
  threadsByRoom: Map<string, ChatRoomUnreadThreads>;
  threadCountsByRoom: Map<string, number>;
}> {
  const uniqueRoomIds = normalizeUniqueStrings(roomIds);
  if (uniqueRoomIds.length === 0) {
    return { threadsByRoom: new Map(), threadCountsByRoom: new Map() };
  }

  const roomIdPlaceholders = sqlRoomIdPlaceholders(uniqueRoomIds.length);
  const userIdPlaceholder = `$${uniqueRoomIds.length + 1}`;

  const rows = await tx.$queryRawUnsafe<
    Array<
      UnreadThreadRow & {
        unreadThreadCount: number | bigint;
        unreadThreadMentionCount: number | bigint;
        threadUnreadCount?: number | bigint;
      }
    >
  >(
    `
    WITH target_rooms AS MATERIALIZED (
      SELECT
        r."roomId",
        COALESCE(room_read."createdAt", '-infinity'::timestamp) AS "joinedAt"
      FROM unnest(ARRAY[${roomIdPlaceholders}]) AS r("roomId")
      LEFT JOIN ${sharedTable("chat_room_read_state").sql} room_read
        ON room_read."roomId" = r."roomId"
        AND room_read."userId" = ${userIdPlaceholder}
    ),
    ${sqlUnreadThreadRepliesCtes(userIdPlaceholder)},
    unread AS (
      SELECT
        "roomId",
        "parentMessageId",
        (ARRAY_AGG("replyId" ORDER BY "attentionAt" ASC, "replyId" ASC))[1]
          AS "firstUnreadReplyId",
        "parentContent",
        COUNT(*)::int AS "unreadReplyCount",
        COUNT(*) FILTER (WHERE "isMentioned")::int AS "unreadMentionCount",
        MAX("attentionAt") AS "lastUnreadAt"
      FROM unread_thread_replies
      GROUP BY "parentMessageId", "roomId", "parentContent"
    ),
    ranked AS (
      SELECT
        unread.*,
        COUNT(*) OVER (PARTITION BY unread."roomId")::int
          AS "unreadThreadCount",
        SUM(unread."unreadMentionCount") OVER (PARTITION BY unread."roomId")::int
          AS "unreadThreadMentionCount",
        SUM(unread."unreadReplyCount") OVER (PARTITION BY unread."roomId")::int
          AS "threadUnreadCount",
        ROW_NUMBER() OVER (
          PARTITION BY unread."roomId"
          ORDER BY unread."lastUnreadAt" DESC, unread."parentMessageId" DESC
        ) AS rank
      FROM unread
    )
    SELECT
      "roomId",
      "parentMessageId",
      "firstUnreadReplyId",
      "parentContent",
      "unreadReplyCount",
      "unreadMentionCount",
      "lastUnreadAt",
      "unreadThreadCount",
      "unreadThreadMentionCount",
      "threadUnreadCount"
    FROM ranked
    WHERE rank <= ${CHAT_ROOM_UNREAD_THREAD_CAP}
    ORDER BY "roomId", rank
  `,
    ...uniqueRoomIds,
    userId,
  );

  const threadsByRoom = new Map<string, ChatRoomUnreadThreads>();
  const threadCountsByRoom = new Map<string, number>();
  for (const row of rows) {
    const entry = threadsByRoom.get(row.roomId) ?? emptyChatRoomUnreadThreads();
    entry.unreadThreadCount = Number(row.unreadThreadCount);
    entry.unreadThreadMentionCount = Number(row.unreadThreadMentionCount ?? 0);
    entry.threads.push(mapUnreadThreadRow(row));
    threadsByRoom.set(row.roomId, entry);
    if (row.threadUnreadCount !== undefined) {
      threadCountsByRoom.set(row.roomId, Number(row.threadUnreadCount));
    }
  }
  return { threadsByRoom, threadCountsByRoom };
}

/**
 * The top unread Threads per room, for the sidebar's inset rows.
 *
 * Ranked by newest unread reply and capped per room.
 */
export async function listChatRoomUnreadThreads(
  roomIds: readonly string[],
  userId: string,
  tx: Prisma.TransactionClient,
): Promise<Map<string, ChatRoomUnreadThreads>> {
  const { threadsByRoom } = await listChatRoomUnreadThreadsWithCounts(
    roomIds,
    userId,
    tx,
  );
  return threadsByRoom;
}

/**
 * Fetches channel unread counts, thread unread counts, and capped unread
 * Thread previews in one parallel round trip (never scanning Thread replies
 * twice).
 */
export async function getChatRoomUnreadCountsAndThreads(
  roomIds: readonly string[],
  userId: string,
  tx: Prisma.TransactionClient,
): Promise<{
  unreadCounts: Map<string, ChatRoomUnreadBreakdown>;
  unreadThreads: Map<string, ChatRoomUnreadThreads>;
}> {
  const [channelCounts, { threadsByRoom, threadCountsByRoom }] =
    await Promise.all([
      getChatRoomChannelUnreadCounts(roomIds, userId, tx),
      listChatRoomUnreadThreadsWithCounts(roomIds, userId, tx),
    ]);

  const unreadCounts = new Map<string, ChatRoomUnreadBreakdown>();
  for (const [roomId, breakdown] of channelCounts) {
    unreadCounts.set(roomId, { ...breakdown });
  }
  for (const [roomId, threadCount] of threadCountsByRoom) {
    const breakdown =
      unreadCounts.get(roomId) ?? emptyChatRoomUnreadBreakdown();
    breakdown.thread = threadCount;
    breakdown.total = breakdown.channel + breakdown.thread;
    unreadCounts.set(roomId, breakdown);
  }
  return { unreadCounts, unreadThreads: threadsByRoom };
}

/** An unread Thread with the room it is in, for the cross-room list. */
interface UnreadThreadInRoom extends ChatRoomUnreadThreadPreview {
  roomId: string;
}

export interface ChatUnreadThreadsPage {
  /** Newest unread reply first. */
  threads: UnreadThreadInRoom[];
  /** The last Thread's parent id when more follow, else null. */
  nextCursor: string | null;
  /** Every unread Thread across the rooms, not only this page. */
  total: number;
}

/**
 * The reader's unread Threads across rooms, one page, for the Threads view
 * (SOK-1159).
 *
 * The same rows the sidebar lists per room, uncapped and ranked across rooms
 * by newest unread reply. The cursor is a parent id and pages by its place in
 * that ranking. A cursor Thread that was read since has no place left, and the
 * page after it comes back empty, with the total still stated; the view reads
 * again from the top whenever the counts move, so that end is never the last
 * word.
 */
export async function listUnreadThreadsAcrossRooms(
  roomIds: readonly string[],
  userId: string,
  tx: Prisma.TransactionClient,
  options: { cursor?: string; limit: number },
): Promise<ChatUnreadThreadsPage> {
  const uniqueRoomIds = normalizeUniqueStrings(roomIds);
  if (uniqueRoomIds.length === 0) {
    return { threads: [], nextCursor: null, total: 0 };
  }

  const { cursor, limit } = options;
  const roomIdPlaceholders = sqlRoomIdPlaceholders(uniqueRoomIds.length);
  const userIdPlaceholder = `$${uniqueRoomIds.length + 1}`;
  const limitPlaceholder = `$${uniqueRoomIds.length + 2}`;
  const cursorPlaceholder = `$${uniqueRoomIds.length + 3}::uuid`;

  // The total rides a one-row count joined to the page, so an empty page
  // still says how many Threads are unread; that row's page columns are null.
  const rows = await tx.$queryRawUnsafe<
    Array<
      | (UnreadThreadRow & { totalThreadCount: number | bigint })
      | { parentMessageId: null; totalThreadCount: number | bigint }
    >
  >(
    `
    WITH unread AS (
      ${sqlUnreadThreadsByParent(roomIdPlaceholders, userIdPlaceholder)}
    ),
    page AS (
      SELECT unread.*
      FROM unread
      ${
        cursor
          ? `WHERE ("lastUnreadAt", "parentMessageId") < (
        SELECT cursor_thread."lastUnreadAt", cursor_thread."parentMessageId"
        FROM unread cursor_thread
        WHERE cursor_thread."parentMessageId" = ${cursorPlaceholder}
      )`
          : ""
      }
      ORDER BY "lastUnreadAt" DESC, "parentMessageId" DESC
      LIMIT ${limitPlaceholder}
    )
    SELECT page.*, totals."totalThreadCount"
    FROM (SELECT COUNT(*)::int AS "totalThreadCount" FROM unread) totals
    LEFT JOIN page ON true
    ORDER BY page."lastUnreadAt" DESC, page."parentMessageId" DESC
  `,
    ...uniqueRoomIds,
    userId,
    limit + 1,
    ...(cursor ? [cursor] : []),
  );

  const pageRows = rows.filter(
    (row): row is UnreadThreadRow & { totalThreadCount: number | bigint } =>
      row.parentMessageId !== null,
  );
  const hasMore = pageRows.length > limit;
  const threads = pageRows.slice(0, limit).map((row) => ({
    roomId: row.roomId,
    ...mapUnreadThreadRow(row),
  }));
  return {
    threads,
    nextCursor: hasMore ? (threads.at(-1)?.parentMessageId ?? null) : null,
    total: Number(rows[0]?.totalThreadCount ?? 0),
  };
}

/**
 * The unread Threads of the rooms that have any, going by their counts.
 *
 * The list is a second scan of the same replies the counts just read, so it
 * is kept to the rooms where that scan can find something. The sidebar polls
 * the room list, and most polls find no Thread unread at all.
 */
export async function listUnreadThreadsOfRoomsWithThreadUnread(
  unreadCounts: ReadonlyMap<string, ChatRoomUnreadBreakdown>,
  userId: string,
  tx: Prisma.TransactionClient,
): Promise<Map<string, ChatRoomUnreadThreads>> {
  const roomIds = [...unreadCounts]
    .filter(([, breakdown]) => breakdown.thread > 0)
    .map(([roomId]) => roomId);
  return listChatRoomUnreadThreads(roomIds, userId, tx);
}

interface RoomSidebarPayloadExtras {
  /** Skip the mention scan and use this. Room-read answers 0 after clearing. */
  unreadMentionCount?: number;
  activeOrganizationId?: string | null;
  /** GET loads the host org name. Mute/star/unread/read leave it null. */
  loadOrganizationName?: boolean;
  /**
   * True when `room` was freshly loaded with `chatRoomInclude` and its
   * membership/read-state flags were not mutated afterward (GET, or `/read`
   * paired with `markedUnreadOverride: false`). Skips redundant
   * `chatRoomUserMember` and `chatRoomReadState` lookups.
   */
  useLoadedRoomState?: boolean;
  /** Overrides `markedUnread` when `useLoadedRoomState` is true. */
  markedUnreadOverride?: boolean;
}

/**
 * The sidebar room payload single-room routes answer with: unread counts,
 * mention badge, mapped flags, schema wrap.
 *
 * Mute, star, unread, read, and GET answer with this. GET also loads the host
 * org name and the viewer's active org. Every independent read runs in one
 * parallel wave.
 */
export async function roomSidebarPayload(
  room: ChatRoomWithMembers,
  userId: string,
  tx: Prisma.TransactionClient,
  extras: RoomSidebarPayloadExtras = {},
) {
  const viewerReadAt = extras.useLoadedRoomState
    ? room.readStates.find((state) => state.userId === userId)?.lastReadAt
    : undefined;
  const roomReadAtByRoomId =
    viewerReadAt !== undefined ? new Map([[room.id, viewerReadAt]]) : undefined;

  const [
    { unreadCounts, unreadThreads },
    unreadMentionCounts,
    needsYouCounts,
    organization,
    flags,
    pinnedMessageCounts,
    formerUserMembers,
    peerInActiveOrganization,
  ] = await Promise.all([
    getChatRoomUnreadCountsAndThreads([room.id], userId, tx),
    extras.unreadMentionCount === undefined
      ? getChatRoomUnreadMentionCounts(
          [room.id],
          userId,
          tx,
          roomReadAtByRoomId,
        )
      : Promise.resolve(undefined),
    // A room just read answers with zero, like its mention badge.
    extras.unreadMentionCount === 0
      ? Promise.resolve(new Map<string, number>())
      : getChatRoomNeedsYouCounts([room.id], userId, tx),
    extras.loadOrganizationName && room.organizationId
      ? tx.organization.findUnique({
          where: { id: room.organizationId },
          select: { name: true },
        })
      : Promise.resolve(null),
    extras.useLoadedRoomState
      ? Promise.resolve<ChatRoomSidebarFlags>(
          viewerSidebarFlagsFromRoom(room, userId, extras.markedUnreadOverride),
        )
      : getChatRoomSidebarFlags([room.id], userId, tx).then((map) =>
          map.get(room.id),
        ),
    getChatRoomPinnedMessageCounts([room.id], tx),
    loadFormerDirectUserMembers([room], tx),
    resolvePeerInActiveOrganization(
      room,
      userId,
      extras.activeOrganizationId ?? null,
      tx,
    ),
  ]);

  return chatRoomSchema.parse(
    mapChatRoom(room, userId, {
      ...unreadCountFields(unreadCounts.get(room.id)),
      unreadThreads: unreadThreads.get(room.id) ?? emptyChatRoomUnreadThreads(),
      unreadMentionCount:
        extras.unreadMentionCount ?? unreadMentionCounts?.get(room.id) ?? 0,
      unreadNeedsYouCount: needsYouCounts.get(room.id) ?? 0,
      starredAt: flags?.starredAt ?? null,
      pinnedMessageCount: pinnedMessageCounts.get(room.id) ?? 0,
      mutedAt: flags?.mutedAt ?? null,
      markedUnread: flags?.markedUnread ?? false,
      organizationName: extras.loadOrganizationName
        ? (organization?.name ?? null)
        : null,
      peerInActiveOrganization,
      formerUserMembers: formerUserMembers.get(room.id),
    }),
  );
}

export interface ChatEarlierThread {
  roomId: string;
  parentMessageId: string;
  /** The parent's raw content, cut short. The client builds the label. */
  parentContent: string;
  replyCount: number;
  lastReplyAt: Date;
  /** Where opening the Thread lands: its newest reply. */
  lastReplyId: string;
}

export interface ChatEarlierThreadsPage {
  /** Newest reply first. */
  threads: ChatEarlierThread[];
  nextCursor: string | null;
  total: number;
}

/**
 * The reader's Threads with nothing unread, across rooms: the Earlier group
 * under the Threads view's unread ones (SOK-1159), as a room's own Thread
 * list groups its Threads.
 *
 * The reader's Participant Threads (ADR-0013), less every Thread the unread
 * fragment finds, so a Thread is in exactly one of the two groups. Ranked by
 * newest reply and paged by parent id, the way the unread list pages; the
 * total rides a joined count, so an empty page past a stale cursor still
 * states it.
 */
export async function listEarlierThreadsAcrossRooms(
  roomIds: readonly string[],
  userId: string,
  tx: Prisma.TransactionClient,
  options: { cursor?: string; limit: number },
): Promise<ChatEarlierThreadsPage> {
  const uniqueRoomIds = normalizeUniqueStrings(roomIds);
  if (uniqueRoomIds.length === 0) {
    return { threads: [], nextCursor: null, total: 0 };
  }

  const { cursor, limit } = options;
  const roomIdPlaceholders = sqlRoomIdPlaceholders(uniqueRoomIds.length);
  const userIdPlaceholder = `$${uniqueRoomIds.length + 1}`;
  const limitPlaceholder = `$${uniqueRoomIds.length + 2}`;
  const cursorPlaceholder = `$${uniqueRoomIds.length + 3}::uuid`;

  type EarlierRow = {
    roomId: string;
    parentMessageId: string;
    parentContent: string;
    replyCount: number | bigint;
    lastReplyAt: Date;
    lastReplyId: string;
    totalThreadCount: number | bigint;
  };
  const rows = await tx.$queryRawUnsafe<
    Array<
      EarlierRow | { parentMessageId: null; totalThreadCount: number | bigint }
    >
  >(
    `
    WITH unread_parent AS (
      SELECT DISTINCT parent.id
      ${sqlUnreadThreadReplies(roomIdPlaceholders, userIdPlaceholder)}
    ),
    earlier AS (
      SELECT
        parent."roomId" AS "roomId",
        parent.id AS "parentMessageId",
        LEFT(parent.content, ${CHAT_ROOM_UNREAD_THREAD_CONTENT_CHARS})
          AS "parentContent",
        COUNT(reply.id)::int AS "replyCount",
        MAX(reply."createdAt") AS "lastReplyAt",
        (ARRAY_AGG(reply.id ORDER BY reply."createdAt" DESC, reply.id DESC))[1]
          AS "lastReplyId"
      FROM ${sharedTable("chat_room_message").sql} reply
      INNER JOIN ${sharedTable("chat_room_message").sql} parent
        ON parent.id = reply."parentMessageId"
        AND parent."roomId" = reply."roomId"
      WHERE reply."roomId" IN (${roomIdPlaceholders})
        AND reply."deletedAt" IS NULL
        AND parent."deletedAt" IS NULL
        AND parent."parentMessageId" IS NULL
        AND ${sqlViewerIsThreadParticipant(roomIdPlaceholders, userIdPlaceholder)}
        AND parent.id NOT IN (SELECT id FROM unread_parent)
      -- parent.id is the primary key, so its other columns ride along.
      GROUP BY parent.id
    ),
    page AS (
      SELECT earlier.*
      FROM earlier
      ${
        cursor
          ? `WHERE ("lastReplyAt", "parentMessageId") < (
        SELECT cursor_thread."lastReplyAt", cursor_thread."parentMessageId"
        FROM earlier cursor_thread
        WHERE cursor_thread."parentMessageId" = ${cursorPlaceholder}
      )`
          : ""
      }
      ORDER BY "lastReplyAt" DESC, "parentMessageId" DESC
      LIMIT ${limitPlaceholder}
    )
    SELECT page.*, totals."totalThreadCount"
    FROM (SELECT COUNT(*)::int AS "totalThreadCount" FROM earlier) totals
    LEFT JOIN page ON true
    ORDER BY page."lastReplyAt" DESC, page."parentMessageId" DESC
  `,
    ...uniqueRoomIds,
    userId,
    limit + 1,
    ...(cursor ? [cursor] : []),
  );

  const pageRows = rows.filter(
    (row): row is EarlierRow => row.parentMessageId !== null,
  );
  const hasMore = pageRows.length > limit;
  const threads = pageRows.slice(0, limit).map((row) => ({
    roomId: row.roomId,
    parentMessageId: row.parentMessageId,
    parentContent: row.parentContent,
    replyCount: Number(row.replyCount),
    lastReplyAt: row.lastReplyAt,
    lastReplyId: row.lastReplyId,
  }));
  return {
    threads,
    nextCursor: hasMore ? (threads.at(-1)?.parentMessageId ?? null) : null,
    total: Number(rows[0]?.totalThreadCount ?? 0),
  };
}

interface ChatRoomThreadAggregate {
  parentMessageId: string;
  replyCount: number;
  lastReplyAt: Date;
  unreadReplyCount: number;
  lastUnreadReplyAt: Date | null;
  /** True when the viewer has a ChatRoomThreadReadState row for this parent. */
  hasLooked: boolean;
  /** When the viewer muted this thread, or null when they have not. */
  mutedAt: Date | null;
}

/**
 * Parents (top-level messages) in a room that have ≥1 non-deleted reply,
 * with per-user unread counts.
 *
 * `unreadReplyCount` is Participant-gated (ADR-0013) and mute-gated
 * (ADR-0030): non-self replies after dual-baseline look (thread lastReadAt,
 * else room join createdAt, else -infinity). Never-looked Participants can be
 * > 0. Lurkers are 0. A muted Thread is 0 apart from replies that name the
 * viewer. `unreadOnly` filters on `unreadReplyCount >= 1`.
 */
export async function getChatRoomThreadAggregates(
  roomId: string,
  userId: string,
  tx: Prisma.TransactionClient,
  options?: {
    unreadOnly?: boolean;
    parentMessageId?: string;
    recency?: { cursor?: string; limit: number };
  },
): Promise<ChatRoomThreadAggregate[]> {
  const unreadOnly = options?.unreadOnly === true;
  const parentMessageId = options?.parentMessageId;
  const recency = options?.recency;
  const innerSelect = `
    SELECT
      parent.id AS "parentMessageId",
      COUNT(reply.id)::int AS "replyCount",
      MAX(reply."createdAt") AS "lastReplyAt",
      COUNT(reply.id) FILTER (
        WHERE ${sqlThreadReplyPagesViewer("$1::uuid", "$2")}
          AND (reply."senderUserId" IS NULL OR reply."senderUserId" <> $2)
          AND ${sqlMessageAttentionAt("reply")} > COALESCE(
            thread_read."lastReadAt",
            room_read."createdAt",
            '-infinity'::timestamp
          )
      )::int AS "unreadReplyCount",
      MAX(${sqlMessageAttentionAt("reply")}) FILTER (
        WHERE ${sqlThreadReplyPagesViewer("$1::uuid", "$2")}
          AND (reply."senderUserId" IS NULL OR reply."senderUserId" <> $2)
          AND ${sqlMessageAttentionAt("reply")} > COALESCE(
            thread_read."lastReadAt",
            room_read."createdAt",
            '-infinity'::timestamp
          )
      ) AS "lastUnreadReplyAt",
      (MAX(thread_read."lastReadAt") IS NOT NULL) AS "hasLooked",
      MAX(thread_read."mutedAt") AS "mutedAt"
    FROM ${sharedTable("chat_room_message").sql} reply
    INNER JOIN ${sharedTable("chat_room_message").sql} parent
      ON parent.id = reply."parentMessageId"
      AND parent."roomId" = reply."roomId"
    LEFT JOIN ${sharedTable("chat_room_thread_read_state").sql} thread_read
      ON thread_read."parentMessageId" = parent.id
      AND thread_read."userId" = $2
    LEFT JOIN ${sharedTable("chat_room_read_state").sql} room_read
      ON room_read."roomId" = reply."roomId"
      AND room_read."userId" = $2
    WHERE reply."roomId" = $1::uuid
      AND reply."parentMessageId" IS NOT NULL
      AND reply."deletedAt" IS NULL
      AND parent."deletedAt" IS NULL
      AND parent."parentMessageId" IS NULL
      ${parentMessageId ? "AND parent.id = $3::uuid" : ""}
    GROUP BY parent.id
    HAVING COUNT(reply.id) >= 1
  `;

  // Recency cursor baseline must be pure scalar subqueries. Joining parent to
  // replies then selecting MAX(...) + p.createdAt without GROUP BY is Postgres
  // 42803 (SOKOSUMI-CORE-32) — every GET …/threads?limit=… 500s in prod.
  const recencyCursorFilter = recency?.cursor
    ? `
      AND ("lastReplyAt", "parentMessageId") < (
        SELECT COALESCE(
          (
            SELECT MAX(r."createdAt")
            FROM ${sharedTable("chat_room_message").sql} r
            WHERE r."parentMessageId" = $3::uuid
              AND r."deletedAt" IS NULL
              AND r."roomId" = $1::uuid
          ),
          (
            SELECT p."createdAt"
            FROM ${sharedTable("chat_room_message").sql} p
            WHERE p.id = $3::uuid
              AND p."roomId" = $1::uuid
          )
        ),
        $3::uuid
      )
    `
    : "";

  const recencySql = recency
    ? `
    SELECT * FROM (${innerSelect}) threads
    WHERE "unreadReplyCount" = 0
    ${recencyCursorFilter}
    ORDER BY "lastReplyAt" DESC, "parentMessageId" DESC
    LIMIT $${recency.cursor ? 4 : 3}
    `
    : unreadOnly
      ? `
    SELECT * FROM (${innerSelect}) threads
    WHERE "unreadReplyCount" >= 1
    ORDER BY "lastReplyAt" DESC, "parentMessageId" DESC
    `
      : `
    ${innerSelect}
    ORDER BY MAX(reply."createdAt") DESC
    `;

  const queryArgs = recency
    ? recency.cursor
      ? [roomId, userId, recency.cursor, recency.limit + 1]
      : [roomId, userId, recency.limit + 1]
    : parentMessageId
      ? [roomId, userId, parentMessageId]
      : [roomId, userId];

  const rows = await tx.$queryRawUnsafe<
    Array<{
      parentMessageId: string;
      replyCount: number | bigint;
      lastReplyAt: Date;
      unreadReplyCount: number | bigint;
      lastUnreadReplyAt: Date | null;
      hasLooked: boolean;
      mutedAt: Date | null;
    }>
  >(recencySql, ...queryArgs);

  return rows.map((row) => ({
    parentMessageId: row.parentMessageId,
    replyCount: Number(row.replyCount),
    lastReplyAt: row.lastReplyAt,
    unreadReplyCount: Number(row.unreadReplyCount),
    lastUnreadReplyAt: row.lastUnreadReplyAt,
    hasLooked: row.hasLooked === true,
    mutedAt: row.mutedAt,
  }));
}

async function mapThreadAggregates(
  roomId: string,
  userId: string,
  tx: Prisma.TransactionClient,
  aggregates: ChatRoomThreadAggregate[],
) {
  if (aggregates.length === 0) {
    return [];
  }

  const parents = await withChatRoomReplyCounts(
    tx,
    await tx.chatRoomMessage.findMany({
      where: {
        id: { in: aggregates.map((row) => row.parentMessageId) },
        roomId,
        parentMessageId: null,
        deletedAt: null,
      },
      include: chatRoomMessageInclude,
    }),
  );
  const parentsById = new Map(parents.map((parent) => [parent.id, parent]));

  return aggregates.flatMap((aggregate) => {
    const parent = parentsById.get(aggregate.parentMessageId);
    if (!parent) {
      return [];
    }
    return [
      {
        parentMessage: mapChatRoomMessage(parent, userId),
        replyCount: aggregate.replyCount,
        lastReplyAt: aggregate.lastReplyAt,
        unreadReplyCount: aggregate.unreadReplyCount,
        lastUnreadReplyAt: aggregate.lastUnreadReplyAt,
        hasLooked: aggregate.hasLooked,
        mutedAt: aggregate.mutedAt,
      },
    ];
  });
}

/**
 * List threads in a room. When `unreadOnly`, only parents with
 * `unreadReplyCount >= 1` (Participant-gated dual-baseline).
 */
export async function listChatRoomThreads(
  roomId: string,
  userId: string,
  tx: Prisma.TransactionClient,
  options?: { unreadOnly?: boolean },
) {
  const aggregates = await getChatRoomThreadAggregates(roomId, userId, tx, {
    unreadOnly: options?.unreadOnly,
  });
  return mapThreadAggregates(roomId, userId, tx, aggregates);
}

interface ChatRoomThreadListPage {
  items: Awaited<ReturnType<typeof mapThreadAggregates>>;
  nextCursor: string | null;
  total: number;
}

/**
 * Full room thread list: unread threads first (unreadReplyCount >= 1), then a
 * recency page of the rest. Cursor pages are recency-only.
 */
export async function listChatRoomThreadListPage(
  roomId: string,
  userId: string,
  tx: Prisma.TransactionClient,
  options: { cursor?: string; limit: number },
): Promise<ChatRoomThreadListPage> {
  const { cursor, limit } = options;

  // Three reads of the same replies; none needs another's answer. The one
  // caller reads through `prisma`. On an interactive transaction these would
  // have to run one after the other.
  const [unreadAggregates, recencyPlus, countRows] = await Promise.all([
    cursor
      ? []
      : getChatRoomThreadAggregates(roomId, userId, tx, {
          unreadOnly: true,
        }),
    getChatRoomThreadAggregates(roomId, userId, tx, {
      recency: { cursor, limit },
    }),
    tx.$queryRawUnsafe<Array<{ count: number | bigint }>>(
      `
    SELECT COUNT(*)::int AS count FROM (
      SELECT parent.id
      FROM ${sharedTable("chat_room_message").sql} reply
      INNER JOIN ${sharedTable("chat_room_message").sql} parent
        ON parent.id = reply."parentMessageId"
        AND parent."roomId" = reply."roomId"
      WHERE reply."roomId" = $1::uuid
        AND reply."parentMessageId" IS NOT NULL
        AND reply."deletedAt" IS NULL
        AND parent."deletedAt" IS NULL
        AND parent."parentMessageId" IS NULL
      GROUP BY parent.id
      HAVING COUNT(reply.id) >= 1
    ) threads
    `,
      roomId,
    ),
  ]);
  const hasMore = recencyPlus.length > limit;
  const recencyAggregates = recencyPlus.slice(0, limit);

  const items = await mapThreadAggregates(roomId, userId, tx, [
    ...unreadAggregates,
    ...recencyAggregates,
  ]);

  return {
    items,
    nextCursor: hasMore
      ? (recencyAggregates[recencyAggregates.length - 1]?.parentMessageId ??
        null)
      : null,
    total: Number(countRows[0]?.count ?? 0),
  };
}

/**
 * One thread summary by parent id, or null when missing / not a thread.
 */
export async function getChatRoomThread(
  roomId: string,
  userId: string,
  parentMessageId: string,
  tx: Prisma.TransactionClient,
) {
  const aggregates = await getChatRoomThreadAggregates(roomId, userId, tx, {
    parentMessageId,
  });
  const items = await mapThreadAggregates(roomId, userId, tx, aggregates);
  return items[0] ?? null;
}

/**
 * Upsert look state for a top-level parent. Returns null when parent missing.
 */
export async function markChatRoomThreadRead(
  roomId: string,
  userId: string,
  parentMessageId: string,
  tx: Prisma.TransactionClient,
  readAt: Date = new Date(),
): Promise<{ parentMessageId: string; lastReadAt: Date } | null> {
  const parent = await tx.chatRoomMessage.findFirst({
    where: {
      id: parentMessageId,
      roomId,
      parentMessageId: null,
    },
    select: { id: true },
  });
  if (!parent) {
    return null;
  }
  const state = await tx.chatRoomThreadReadState.upsert({
    where: {
      userId_parentMessageId: {
        userId,
        parentMessageId: parent.id,
      },
    },
    update: { lastReadAt: readAt },
    create: {
      userId,
      parentMessageId: parent.id,
      lastReadAt: readAt,
    },
  });

  return {
    parentMessageId: state.parentMessageId,
    lastReadAt: state.lastReadAt,
  };
}

/**
 * Did a reply name the reader while the thread was muted?
 *
 * Mute lets a user mention through (ADR-0030), so such a reply was never
 * silenced: it counted and it notified. Unmute must not step over it.
 *
 * Compares `createdAt`, while the unread predicate compares attention time
 * (a responded coworker mention can raise that). The two agree for every
 * message that can carry a user mention, because only a user-authored
 * message does, and attention is raised only on agent responses.
 */
async function threadNamedReaderSinceLook(
  tx: Prisma.TransactionClient,
  userId: string,
  parentMessageId: string,
  lastReadAt: Date,
): Promise<boolean> {
  const naming = await tx.chatRoomMessage.findFirst({
    where: {
      parentMessageId,
      deletedAt: null,
      createdAt: { gt: lastReadAt },
      userMentionsAsSource: { some: { userId } },
    },
    select: { id: true },
  });

  return naming !== null;
}

/**
 * Mute or unmute one thread for one user. Returns null when the parent is not
 * a live top-level message in this room.
 *
 * Muting Looks the thread, so it takes the replies already waiting with it.
 * Unmuting Looks it too, so paging starts from now rather than replaying the
 * stretch that was deliberately silenced. Repeating either direction changes
 * nothing, which is what keeps a reply that named the reader after the first
 * mute: it broke through on purpose, and a second Look would step over it.
 *
 * A parent with no live reply is not a Thread, in either direction: there is
 * nothing to page anyone, and the read-back the routes answer with would find
 * no thread either.
 */
export async function setChatRoomThreadMuted(
  roomId: string,
  userId: string,
  parentMessageId: string,
  muted: boolean,
  tx: Prisma.TransactionClient,
  now: Date = new Date(),
): Promise<{ parentMessageId: string; mutedAt: Date | null } | null> {
  const parent = await tx.chatRoomMessage.findFirst({
    where: {
      id: parentMessageId,
      roomId,
      parentMessageId: null,
      deletedAt: null,
      replies: { some: { deletedAt: null } },
    },
    select: { id: true },
  });
  if (!parent) {
    return null;
  }

  const existing = await tx.chatRoomThreadReadState.findUnique({
    where: { userId_parentMessageId: { userId, parentMessageId: parent.id } },
    select: { lastReadAt: true, mutedAt: true },
  });

  if (muted) {
    // Muting an already muted thread changes nothing. Advancing the look
    // again would step over a reply that named the reader in the meantime,
    // and that reply broke through the mute on purpose.
    if (existing?.mutedAt) {
      return { parentMessageId: parent.id, mutedAt: existing.mutedAt };
    }

    const state = await tx.chatRoomThreadReadState.upsert({
      where: { userId_parentMessageId: { userId, parentMessageId: parent.id } },
      update: { mutedAt: now, lastReadAt: now },
      create: {
        userId,
        parentMessageId: parent.id,
        mutedAt: now,
        lastReadAt: now,
      },
    });

    return { parentMessageId: state.parentMessageId, mutedAt: state.mutedAt };
  }

  // Unmuting a thread that was not muted writes nothing: there is no silenced
  // stretch to step over, and advancing the look would eat real unread.
  if (existing?.mutedAt) {
    const named = await threadNamedReaderSinceLook(
      tx,
      userId,
      parent.id,
      existing.lastReadAt,
    );
    await tx.chatRoomThreadReadState.update({
      where: { userId_parentMessageId: { userId, parentMessageId: parent.id } },
      // Leave the look where mute put it when the thread named the reader
      // while it was muted: that reply is unread, and a high-water mark
      // cannot clear the chatter around it without clearing it too.
      data: named ? { mutedAt: null } : { mutedAt: null, lastReadAt: now },
    });
  }

  return { parentMessageId: parent.id, mutedAt: null };
}

/**
 * Upsert look state for every unread Thread the viewer Participates in and
 * has not muted. Does not change room ChatRoomReadState or CHAT notifications.
 * Muted Threads stay untouched even when a mention is unread (SOK-1087).
 */
export async function markAllChatRoomThreadsRead(
  roomId: string,
  userId: string,
  tx: Prisma.TransactionClient,
): Promise<number> {
  const parents = await tx.$queryRawUnsafe<Array<{ parentMessageId: string }>>(
    `
    SELECT DISTINCT parent.id AS "parentMessageId"
    FROM ${sharedTable("chat_room_message").sql} reply
    INNER JOIN ${sharedTable("chat_room_message").sql} parent
      ON parent.id = reply."parentMessageId"
      AND parent."roomId" = reply."roomId"
    LEFT JOIN ${sharedTable("chat_room_thread_read_state").sql} thread_read
      ON thread_read."parentMessageId" = parent.id
      AND thread_read."userId" = $2
    LEFT JOIN ${sharedTable("chat_room_read_state").sql} room_read
      ON room_read."roomId" = reply."roomId"
      AND room_read."userId" = $2
    WHERE reply."roomId" = $1::uuid
      AND reply."parentMessageId" IS NOT NULL
      AND reply."deletedAt" IS NULL
      AND parent."deletedAt" IS NULL
      AND parent."parentMessageId" IS NULL
      AND thread_read."mutedAt" IS NULL AND ${sqlViewerIsThreadParticipant("$1::uuid", "$2")}
      AND (reply."senderUserId" IS NULL OR reply."senderUserId" <> $2)
      AND ${sqlMessageAttentionAt("reply")} > COALESCE(
        thread_read."lastReadAt",
        room_read."createdAt",
        '-infinity'::timestamp
      )
    `,
    roomId,
    userId,
  );
  if (parents.length === 0) {
    return 0;
  }

  const readAt = new Date();
  for (const parent of parents) {
    await tx.chatRoomThreadReadState.upsert({
      where: {
        userId_parentMessageId: {
          userId,
          parentMessageId: parent.parentMessageId,
        },
      },
      update: { lastReadAt: readAt },
      create: {
        userId,
        parentMessageId: parent.parentMessageId,
        lastReadAt: readAt,
      },
    });
  }

  return parents.length;
}
