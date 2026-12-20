import type { ChatRoomMention, Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { readSokoBotAttemptAt } from "@sokosumi/utils";
import { chatMessageSource } from "@/helpers/chat-message-source";
import prisma, { type DbClient } from "@/lib/db/prisma";
import { emitCoreError } from "@/lib/evlog";
import { isPreprodOn, type Network } from "@/lib/network";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import {
  detachedNetworkScope,
  requireDetachedTurnProvenance,
} from "@/lib/soko-bot/detached-network";
import type { StartSokoBotTurnInput } from "@/lib/soko-bot/turn-start";

export type NewChatRoomMention = Omit<
  Prisma.ChatRoomMentionCreateManyInput,
  "messageId" | "network"
> & { messageId?: string; network: Network };

export type MentionTurnProvenance = Pick<
  StartSokoBotTurnInput,
  "network" | "expectedPreprodGeneration"
>;

export async function mentionTurnProvenance(
  mention: Pick<ChatRoomMention, "network" | "preprodGeneration">,
  db?: DbClient,
): Promise<MentionTurnProvenance> {
  const scope = await detachedNetworkScope(
    {
      network: mention.network ?? "mainnet",
      preprodGeneration: mention.preprodGeneration,
    },
    db,
  );
  return scope.network === "mainnet"
    ? { network: scope.network }
    : {
        network: scope.network,
        expectedPreprodGeneration: mention.preprodGeneration,
      };
}

/** Hard ceiling for streamText only (not conversation create ≤25s). */
export const ROOM_COWORKER_TOTAL_MS = 240_000;

/** AI SDK stall budget after content has started; content chunks reset this. */
export const ROOM_COWORKER_CHUNK_MS = 90_000;

/**
 * No `firstChunkMs`: some coworkers think/tool for >90s with no content-bearing
 * SSE. Mentions are waitUntil jobs and must still terminate — `totalMs` is that
 * bound. `chunkMs` still kills a stall after output starts. Coworker 1:1 DMs
 * omit this timeout entirely (live SSE + function cap).
 */
export const ROOM_COWORKER_STREAM_TIMEOUT = {
  totalMs: ROOM_COWORKER_TOTAL_MS,
  chunkMs: ROOM_COWORKER_CHUNK_MS,
} as const;

/** Must exceed `ROOM_COWORKER_TOTAL_MS` so reclaim cannot steal an in-flight run. */
export const ROOM_SENT_STALE_MS = ROOM_COWORKER_TOTAL_MS + 30_000;

/**
 * After this long a mention is given up on rather than reclaimed again.
 *
 * Reclaim exists for a worker that died mid-dispatch, and it retries by
 * re-running the same work. When the cause is not transient the mention is
 * reclaimed for ever and the asker watches "Thinking…" indefinitely: the turn
 * that would have carried a deadline was never created, so nothing else can
 * end it. Past this age the reply says it failed.
 */
export const ROOM_MENTION_GIVE_UP_MS = 15 * 60_000;
const STALE_SENT_RECLAIM_LIMIT = 10;
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function markMentionFailed(
  mentionId: string,
  error: unknown,
): Promise<void> {
  // updateMany (not update) so a deleted row is a no-op instead of a throw, and
  // so a late failure can never overwrite an already committed response.
  await prisma.chatRoomMention
    .updateMany({
      where: { id: mentionId, status: { not: "responded" } },
      data: {
        status: "failed",
        error: errorMessage(error).slice(0, 500),
      },
    })
    .catch((updateError) => {
      emitCoreError(
        {
          operation: "chat_room_mention_dispatch",
          mention: { id: mentionId },
          failure: messageSafeErrorFields(updateError),
        },
        {
          message: "Could not mark a failed chat mention as failed",
          why: "The database update threw",
          fix: "Stale reclaim picks the mention up again and ends it as failed once it is too old. If this repeats, check the database by the code under failure.",
        },
      );
    });
}

/**
 * Ids of `sent` mentions abandoned after a killed `waitUntil` (or similar).
 * Callers schedule `dispatchChatRoomMention` for each so reclaim can run.
 */
export async function listStaleSentChatRoomMentionIds(
  roomId: string,
  options?: { limit?: number; now?: Date },
): Promise<string[]> {
  const now = options?.now ?? new Date();
  const staleBefore = new Date(now.getTime() - ROOM_SENT_STALE_MS);
  const limit = options?.limit ?? STALE_SENT_RECLAIM_LIMIT;
  if (isPreprodOn()) {
    // Preserve age order among both tagged and legacy Mainnet rows without
    // reading control on a Mainnet poll. Preprod can use the remaining slots.
    const rows = await prisma.$queryRaw<{ id: string }[]>`
      SELECT mention."id"
      FROM ${sharedTable("chat_room_mention")} mention
      WHERE mention."status" IN ('pending', 'sent')
        AND mention."updatedAt" < ${staleBefore}
        AND EXISTS (
          SELECT 1 FROM ${sharedTable("chat_room_message")} message
          WHERE message."id" = mention."messageId"
            AND message."roomId" = ${roomId}::uuid
        )
      ORDER BY (mention."network" = 'preprod') IS TRUE, mention."updatedAt"
      LIMIT ${limit}`;
    return rows.map((row) => row.id);
  }
  const rows = await prisma.chatRoomMention.findMany({
    where: {
      // `pending` too: a mention is written in one transaction and handed to
      // the dispatcher after it commits, so a process that dies in between
      // leaves a row nobody ever claimed. Scanning only `sent` left those
      // stranded for ever.
      status: { in: ["pending", "sent"] },
      updatedAt: { lt: staleBefore },
      message: { roomId },
      OR: [{ network: null }, { network: { not: "preprod" } }],
    },
    select: { id: true },
    orderBy: { updatedAt: "asc" },
    take: limit,
  });
  return rows.map((row) => row.id);
}

/**
 * Win the dispatch slot: `pending` → `sent`, or reclaim a stale `sent` row
 * left behind when the previous worker died after claiming.
 *
 * Returns the claim's stamp, written as the mention's `updatedAt` in the
 * claiming statement itself, so it identifies this claim without a second
 * read (`failSokoBotReplyIfOwned`); `reclaimed` when it took over a stale
 * `sent` row rather than a `pending` one.
 */
export async function claimMentionForDispatch(
  mentionId: string,
): Promise<{ stamp: Date; reclaimed: boolean } | null> {
  const stamp = new Date();
  const pendingClaim = await prisma.chatRoomMention.updateMany({
    where: { id: mentionId, status: "pending" },
    data: {
      status: "sent",
      error: null,
      updatedAt: stamp,
    },
  });
  if (pendingClaim.count > 0) {
    return { stamp, reclaimed: false };
  }

  const staleBefore = new Date(Date.now() - ROOM_SENT_STALE_MS);
  const staleClaim = await prisma.chatRoomMention.updateMany({
    where: {
      id: mentionId,
      status: "sent",
      updatedAt: { lt: staleBefore },
    },
    data: {
      status: "sent",
      error: null,
      updatedAt: stamp,
    },
  });
  return staleClaim.count > 0 ? { stamp, reclaimed: true } : null;
}

/**
 * Explicit Retry only, inside the transaction that resets the mention. A
 * failed or cancelled turn whose outcome is already written lets go of the
 * mention (one turn per mention), so the dispatch starts a new turn under
 * `chat:<mention>:retry:<that turn>` instead of getting this one back. A turn
 * still running, completed, or with a delivery still to land keeps the link:
 * the dispatch then resumes it rather than running the request again. The
 * turn keeps its room (`destinationRoomId`) and reply (`chatResponseMessageId`).
 */
export async function releaseFailedTurnForRetry(
  tx: Prisma.TransactionClient,
  mentionId: string,
  provenance?: MentionTurnProvenance,
): Promise<void> {
  const turn = await tx.sokoBotTurn.findUnique({
    where: { chatMentionId: mentionId },
    select: {
      id: true,
      status: true,
      network: true,
      preprodGeneration: true,
      deliveries: {
        where: { status: { in: ["PENDING", "PERSISTED"] } },
        select: { id: true },
        take: 1,
      },
    },
  });
  if (turn && provenance) requireDetachedTurnProvenance(provenance, turn);
  if (
    !turn ||
    (turn.status !== "FAILED" && turn.status !== "CANCELLED") ||
    turn.deliveries.length > 0
  ) {
    return;
  }
  await tx.sokoBotTurn.updateMany({
    where: { id: turn.id, chatMentionId: mentionId, status: turn.status },
    data: { chatMentionId: null },
  });
}

/** Lock a mention's row: the lock every claim, Retry reset and reply write takes. */
async function lockMention(
  tx: Prisma.TransactionClient,
  mentionId: string,
): Promise<{ updatedAt: Date } | undefined> {
  const [locked] = await tx.$queryRaw<{ updatedAt: Date }[]>`
    SELECT "updatedAt" FROM ${sharedTable("chat_room_mention")}
    WHERE "id" = ${mentionId}::uuid FOR UPDATE`;
  return locked;
}

const ENDED_TURN_STATUSES: readonly string[] = [
  "COMPLETED",
  "FAILED",
  "CANCELLED",
];

/**
 * Whether `turnId` still holds the mention, checked under its row lock, so a
 * reply write in the same transaction belongs to the turn that owns it. A
 * turn Retry released writes nothing.
 *
 * `running`: also only while the turn has not ended. A FAILED or CANCELLED
 * turn keeps the mention while its delivery is owed, and Retry can reset the
 * mention to `pending` meanwhile; its outcome may still be written, but a
 * progress write delayed past its end would reopen "Thinking…" for nothing.
 */
export async function holdsSokoBotMention(
  tx: Prisma.TransactionClient,
  turnId: string,
  mentionId: string,
  options: { running?: boolean } = {},
): Promise<boolean> {
  if (!(await lockMention(tx, mentionId))) return false;
  const holder = await tx.sokoBotTurn.findUnique({
    where: { chatMentionId: mentionId },
    select: { id: true, status: true },
  });
  if (holder?.id !== turnId) return false;
  return !options.running || !ENDED_TURN_STATUSES.includes(holder.status);
}

/** Withdraw only the attempt that still owns the mention, including a persisted reply. */
export async function withdrawSokoBotReply(
  tx: Prisma.TransactionClient,
  turnId: string,
  mentionId: string,
  messageId: string,
): Promise<boolean> {
  if (!(await holdsSokoBotMention(tx, turnId, mentionId))) return false;
  const published = await tx.sokoBotDelivery.findFirst({
    where: { turnId, messageId, status: "PUBLISHED" },
    select: { id: true },
  });
  if (published) return false;
  await tx.chatRoomMention.updateMany({
    where: {
      id: mentionId,
      responseMessageId: messageId,
      status: { in: ["pending", "sent", "responded"] },
    },
    data: {
      status: "failed",
      error: "The room changed before the reply was ready",
    },
  });
  const result = await tx.chatRoomMessage.updateMany({
    where: {
      id: messageId,
      deletedAt: null,
      mentionResponseFor: { id: mentionId },
    },
    data: { content: "", metadata: {}, deletedAt: new Date() },
  });
  return result.count === 1;
}

/**
 * The thread a Soko Bot's reply goes in: the asker's thread, else top-level.
 * An email that starts an Email thread starts the room thread too, so Cuso's
 * answers fold under it (ADR 0093 decision 3).
 */
function sokoBotReplyParentId(mention: {
  messageId: string;
  message: { parentMessageId: string | null; metadata: unknown };
}): string | null {
  if (mention.message.parentMessageId) return mention.message.parentMessageId;
  return chatMessageSource(mention.message.metadata) === "email"
    ? mention.messageId
    : null;
}

/**
 * Opens a Soko Bot reply ("Thinking…") for the claim with this `stamp`, only
 * while it still owns the mention: no turn holds it and its `updatedAt` is
 * still the claim's. Check, create or reopen, and link run under the
 * mention's row lock, so a stale worker can neither take the mention's reply
 * from a newer claim nor write its old stamp back over it.
 *
 * The attempt start (`readSokoBotAttemptAt`) never goes down: a new attempt
 * (claim from `pending`) starts after the reply's current one; a stale
 * reclaim continues the attempt it took over. A live empty reply is
 * reopened; a missing or withdrawn one is replaced by a new reply.
 * Returns the reply to publish and how, or null when this claim lost.
 */
export async function openSokoBotReply(params: {
  mentionId: string;
  stamp: Date;
  reclaimed: boolean;
}): Promise<{ replyId: string; eventType: "create" | "update" } | null> {
  const { mentionId, stamp } = params;
  return prisma.$transaction(async (tx) => {
    const locked = await lockMention(tx, mentionId);
    if (locked?.updatedAt.getTime() !== stamp.getTime()) return null;
    const holder = await tx.sokoBotTurn.findUnique({
      where: { chatMentionId: mentionId },
      select: { id: true },
    });
    if (holder) return null;
    const mention = await tx.chatRoomMention.findUniqueOrThrow({
      where: { id: mentionId },
      select: {
        status: true,
        sokoBotId: true,
        messageId: true,
        responseMessage: {
          select: { id: true, content: true, deletedAt: true, metadata: true },
        },
        message: {
          select: { roomId: true, parentMessageId: true, metadata: true },
        },
      },
    });
    if (mention.status !== "sent") return null;
    const current = readSokoBotAttemptAt(mention.responseMessage?.metadata);
    const attemptAt = params.reclaimed
      ? (current ?? stamp.getTime())
      : Math.max(stamp.getTime(), (current ?? 0) + 1);
    const metadata = {
      in_reply_to_message_id: mention.messageId,
      mention_id: mentionId,
      streaming: true,
      reasoning: [],
      thought_timing_ms: { start: Date.now() },
      // `opened_by`: proof that this claim opened the reply, for a worker
      // that lost this transaction's acknowledgement
      // (`findSokoBotReplyOpenedBy`).
      soko_bot: { attempt_at: attemptAt, opened_by: stamp.getTime() },
    };
    const reply = mention.responseMessage;
    if (reply && reply.deletedAt == null) {
      if (reply.content !== "") return null;
      await tx.chatRoomMessage.update({
        where: { id: reply.id },
        data: { metadata },
      });
      return { replyId: reply.id, eventType: "update" as const };
    }
    const created = await tx.chatRoomMessage.create({
      data: {
        roomId: mention.message.roomId,
        parentMessageId: sokoBotReplyParentId(mention),
        senderSokoBotId: mention.sokoBotId,
        content: "",
        metadata,
      },
    });
    // Linking writes the mention; it keeps the claim's stamp, which this
    // claim still owns under the lock.
    await tx.chatRoomMention.update({
      where: { id: mentionId },
      data: { responseMessageId: created.id, updatedAt: stamp },
    });
    // The placeholder already counts toward unreadCount; without the bump the
    // web read overlay keeps the room painted read until the final reply lands.
    await tx.chatRoom.update({
      where: { id: mention.message.roomId },
      data: { updatedAt: new Date() },
    });
    return { replyId: created.id, eventType: "create" as const };
  });
}

/**
 * The reply `openSokoBotReply` opened for the claim with this `stamp`, for a
 * worker whose open threw: it may have committed with its acknowledgement
 * lost. Only a reply this claim opened counts (`soko_bot.opened_by`), checked
 * under the mention's row lock while the claim still owns it. The claim's
 * stamp alone proves nothing: an explicit Retry leaves the old failed reply
 * linked, and adopting it would start a turn on the old attempt.
 */
export async function findSokoBotReplyOpenedBy(
  mentionId: string,
  stamp: Date,
): Promise<string | null> {
  return prisma.$transaction(async (tx) => {
    const locked = await lockMention(tx, mentionId);
    if (locked?.updatedAt.getTime() !== stamp.getTime()) return null;
    const holder = await tx.sokoBotTurn.findUnique({
      where: { chatMentionId: mentionId },
      select: { id: true },
    });
    if (holder) return null;
    const mention = await tx.chatRoomMention.findUniqueOrThrow({
      where: { id: mentionId },
      select: {
        responseMessage: {
          select: { id: true, deletedAt: true, metadata: true },
        },
      },
    });
    const reply = mention.responseMessage;
    const openedBy = (
      reply?.metadata as { soko_bot?: { opened_by?: unknown } } | null
    )?.soko_bot?.opened_by;
    return reply && reply.deletedAt == null && openedBy === stamp.getTime()
      ? reply.id
      : null;
  });
}

/**
 * Fails a Soko Bot mention, and its reply, only when the failing worker may.
 *
 * - A turn holds the mention: only that turn's own failure may be written
 *   (FAILED or CANCELLED). A worker's local error (a read, a restore, a
 *   setup step) never fails a running or COMPLETED turn: the running one ends
 *   by its own deadline and delivery, and the completed one's answer would
 *   be lost. The mention stays `sent` for stale reclaim to settle.
 * - No turn holds it: the worker owns it only while the mention's
 *   `updatedAt` is still `stamp`, the stamp of a claim it acquired (kept
 *   while opening the reply). Never a stamp it only read: a `sent` row read
 *   before claiming may carry another worker's live claim. Any other claim,
 *   stale reclaim or Retry rewrites it.
 *
 * All of this runs under the mention's row lock, the lock Retry's reset and
 * every claim take, so no check-then-write gap remains.
 *
 * The reply: a live empty one becomes the failed card. A missing one (never
 * opened, or hard-deleted) is created as the failed card, so Retry has a card
 * to live on. A soft-deleted one was withdrawn on purpose and stays deleted.
 * Returns the reply to publish and how, or null when nothing was written.
 */
export async function failSokoBotReplyIfOwned(params: {
  mentionId: string;
  stamp: Date;
  error: unknown;
}): Promise<{ replyId: string; eventType: "create" | "update" } | null> {
  const { mentionId } = params;
  return prisma.$transaction(async (tx) => {
    const locked = await lockMention(tx, mentionId);
    if (!locked) return null;
    const holder = await tx.sokoBotTurn.findUnique({
      where: { chatMentionId: mentionId },
      select: { id: true, status: true },
    });
    const owned = holder
      ? holder.status === "FAILED" || holder.status === "CANCELLED"
      : params.stamp.getTime() === locked.updatedAt.getTime();
    if (!owned) return null;
    const mention = await tx.chatRoomMention.findUniqueOrThrow({
      where: { id: mentionId },
      select: {
        status: true,
        sokoBotId: true,
        messageId: true,
        responseMessage: { select: { id: true, metadata: true } },
        message: {
          select: { roomId: true, parentMessageId: true, metadata: true },
        },
      },
    });
    if (mention.status === "responded") return null;
    await tx.chatRoomMention.update({
      where: { id: mentionId },
      data: {
        status: "failed",
        error: errorMessage(params.error).slice(0, 500),
      },
    });
    const reply = mention.responseMessage;
    const previousMetadata = reply?.metadata;
    const previousFailure =
      previousMetadata &&
      typeof previousMetadata === "object" &&
      !Array.isArray(previousMetadata)
        ? previousMetadata.mention_failure
        : undefined;
    const mentionFailure =
      holder?.status === "CANCELLED"
        ? { kind: "turn_cancelled" }
        : holder
          ? previousFailure
          : undefined;
    const metadata = {
      in_reply_to_message_id: mention.messageId,
      mention_id: mentionId,
      mention_failed: true,
      ...(mentionFailure !== undefined && { mention_failure: mentionFailure }),
      soko_bot: {
        ...(holder ? { turn_id: holder.id } : {}),
        attempt_at:
          readSokoBotAttemptAt(previousMetadata) ?? params.stamp.getTime(),
      },
    };
    if (reply) {
      // Same guards as `failMentionThoughtPlaceholder`: never erase final
      // content, never touch a withdrawn (soft-deleted) reply.
      const shell = await tx.chatRoomMessage.updateMany({
        where: { id: reply.id, content: "", deletedAt: null },
        data: { metadata },
      });
      return shell.count > 0
        ? { replyId: reply.id, eventType: "update" }
        : null;
    }
    const created = await tx.chatRoomMessage.create({
      data: {
        roomId: mention.message.roomId,
        parentMessageId: sokoBotReplyParentId(mention),
        senderSokoBotId: mention.sokoBotId,
        content: "",
        metadata,
      },
    });
    await tx.chatRoomMention.update({
      where: { id: mentionId },
      data: { responseMessageId: created.id },
    });
    await tx.chatRoom.update({
      where: { id: mention.message.roomId },
      data: { updatedAt: new Date() },
    });
    return { replyId: created.id, eventType: "create" };
  });
}
