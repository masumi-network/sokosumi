import { randomUUID } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import {
  CMO_PRODUCTION_TURN_PREFIX,
  CMO_SOKO_BOT_VERSION_IDS,
  isSokoBotSilentAnswer,
} from "@sokosumi/soko-bot";
import { taskNotificationHref } from "@sokosumi/utils";
import { z } from "zod";
import {
  preprodTag,
  RESULT_SNAPSHOTS_KEY,
} from "@/helpers/chat-result-metadata";
import { invalidateChatRoomMessageReaders } from "@/helpers/chat-room-message-created-effects";
import { seoTaskResultHint } from "@/helpers/seo-task-notification";
import { writableAssistantRoomWhere } from "@/helpers/shared-soko-bot-room";
import { isSharedSokoBot } from "@/helpers/soko-bot-kind";
import {
  isOwnSharedRoom,
  withNoticeMention,
} from "@/helpers/soko-bot-notice-room";
import { sokoBotForTurnMember } from "@/helpers/soko-bot-turn-authority";
import { buildHumanTaskVisibilityWhere } from "@/helpers/task-visibility";
import { AI_BUDGET_EXCEEDED } from "@/lib/ai-gateway-budget";
import {
  createNetworkScope,
  type NetworkScope,
  sharedTxAsNetworkDb,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import { emitCoreWarning } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { sokoBotActingUserId } from "@/lib/soko-bot/acting-user";
import { backgroundFailureText } from "@/lib/soko-bot/background-failure";
import { isPreCutoverGuestTurn } from "@/lib/soko-bot/context-packet";
import { sanitizePersistedValue } from "@/lib/soko-bot/persisted-value";
import { TASK_SUMMARY_CLIENT_TURN_PREFIX } from "@/lib/soko-bot/system-routes";
import { parseBrandBrain } from "@/services/brand-brain.service";
import { collectTurnResultSnapshots } from "@/services/chat-result-preview.service";
import { ONBOARDING_TURN_PREFIX } from "@/services/cmo-cuso.service";
import { STRATEGY_TURN_PREFIX } from "@/services/marketing-strategy.service";
import { withdrawSokoBotReply } from "./chat-room-mention-state";
import {
  cusoEmailThreadForTurn,
  sendCusoEmailReply,
} from "./cuso-email-reply.service";
import {
  failUndeliveredSokoBotChatReply,
  persistSokoBotChatTurn,
} from "./soko-bot-chat.service";
import { deliverSokoBotEffect } from "./soko-bot-effect-outbox.service";

const audienceSchema = z.object({
  userIds: z.array(z.string()),
  coworkerIds: z.array(z.string()),
  botIds: z.array(z.string()),
});

const LEASE_MS = 60_000;
const MAX_AGE_MS = 24 * 60 * 60_000;
const RETRY_DELAYS_MS = [60_000, 300_000, 1_800_000, 7_200_000];

/** What a background run that ended without an answer posts instead. */
function backgroundStopNote(turn: {
  backgroundTitle: string | null;
  errorKind: string | null;
}) {
  if (!turn.backgroundTitle) return null;
  const kind =
    turn.errorKind === AI_BUDGET_EXCEEDED ||
    turn.errorKind === "turn_deadline_exceeded"
      ? turn.errorKind
      : "unknown";
  return { kind, text: backgroundFailureText(turn.backgroundTitle, kind) };
}

/**
 * A chat turn's answer fills the "Thinking…" message posted when it started.
 * A background run started from chat has none: its report is a new message.
 */
function fillsChatPlaceholder(turn: {
  source: string;
  parentTurnId: string | null;
}): boolean {
  return turn.source === "CHAT" && !turn.parentTurnId;
}

async function hasCompleteBrandBrain(
  tx: Prisma.TransactionClient,
  sokoBotId: string,
): Promise<boolean> {
  const bot = await tx.sokoBot.findFirst({
    where: { id: sokoBotId },
    select: {
      project: {
        select: {
          brandBrain: { select: { body: true } },
        },
      },
    },
  } satisfies Prisma.SokoBotFindFirstArgs);
  return parseBrandBrain(bot?.project?.brandBrain?.body) !== null;
}

export type SokoBotDeliverySuppressReason = "NO_NEW_INFO";

/** Called inside the settlement transaction; no historical turn backfill. */
export async function enqueueSokoBotDelivery(
  tx: Prisma.TransactionClient,
  turnId: string,
  options?: { suppressReason?: SokoBotDeliverySuppressReason },
): Promise<void> {
  const turn = await tx.sokoBotTurn.findUniqueOrThrow({
    where: { id: turnId },
  });
  const isChat = turn.source === "CHAT" && turn.chatResponseMessageId !== null;
  const silent =
    turn.status === "COMPLETED" &&
    isSokoBotSilentAnswer(turn.finalAnswer?.trim() ?? "") &&
    (!isChat || turn.chainDepth > 0);
  // A background run reports wherever it ends, failure included: the owner
  // was told it would.
  const background = Boolean(turn.parentTurnId);
  const onboarding = Boolean(
    turn.clientTurnId?.startsWith(ONBOARDING_TURN_PREFIX),
  );
  // Suppress foreground onboarding delivery only once a complete Brand Brain
  // exists: if research finishes without one to ask a clarifying question,
  // SiteStep reads that question from the room's messages.
  const suppressForegroundOnboarding =
    !background &&
    onboarding &&
    turn.status === "COMPLETED" &&
    !(turn.source === "CHAT" && !isChat) &&
    (await hasCompleteBrandBrain(tx, turn.sokoBotId));
  // A stopped run stays quiet: whoever stopped it already said so, and the
  // note arrived an hour later when the cancellation finally settled.
  // A Cuso's month is one progress card in CMO; a production run's answer
  // (receipts, "timed out") is not for the owner. Nor is a strategy turn's:
  // a first round read as the finished plan, so Core says once when it is.
  // Nor is an onboarding research turn's once the Brand Brain is saved: CMO
  // onboarding shows the Brand Brain and progress directly instead of posting
  // a raw summary to chat.
  const suppressReason =
    !isChat && turn.status === "COMPLETED"
      ? (options?.suppressReason ?? null)
      : null;
  const reason = background
    ? !turn.destinationRoomId
      ? "NO_DESTINATION"
      : turn.status === "CANCELLED"
        ? "CANCELLED"
        : turn.clientTurnId?.startsWith(CMO_PRODUCTION_TURN_PREFIX)
          ? "CMO_PRODUCTION"
          : onboarding
            ? "CMO_ONBOARDING"
            : silent
              ? "SILENT"
              : null
    : turn.source === "CHAT" && !isChat
      ? "ASSISTANT_PAGE"
      : turn.clientTurnId?.startsWith(STRATEGY_TURN_PREFIX)
        ? "CMO_STRATEGY"
        : suppressForegroundOnboarding
          ? "CMO_ONBOARDING"
          : !turn.destinationRoomId
            ? "NO_DESTINATION"
            : silent
              ? "SILENT"
              : suppressReason
                ? suppressReason
                : !isChat && turn.status !== "COMPLETED"
                  ? turn.status
                  : null;
  await tx.sokoBotDelivery.upsert({
    where: {
      turnId_destinationKind_destinationId_purpose: {
        turnId,
        destinationKind: "CHAT_ROOM",
        destinationId: turn.destinationRoomId ?? "NONE",
        purpose: "FINAL",
      },
    },
    create: {
      turnId,
      roomId: turn.destinationRoomId,
      destinationId: turn.destinationRoomId ?? "NONE",
      status:
        reason && !(silent && isChat && turn.destinationRoomId)
          ? "SUPPRESSED"
          : "PENDING",
      reason,
    },
    update: {},
  });
  if (reason && !(silent && isChat && turn.destinationRoomId)) {
    await releasePendingNudges(tx, turnId);
  }
}

async function releasePendingNudges(
  tx: Prisma.TransactionClient,
  turnId: string,
) {
  await tx.sokoBotNudge.updateMany({
    where: { pendingTurnId: turnId },
    data: { pendingTurnId: null, nextCheckAt: new Date(Date.now() + 60_000) },
  });
}

/**
 * Whether the room may still receive this turn's output, and whom the post
 * should @mention: a shared bot's self-started output names its member while
 * they are in the room. A shared room follows the organization's members, so
 * neither the recipient leaving nor the audience changing revokes it.
 */
async function destinationStillAuthorized(
  tx: Prisma.TransactionClient,
  turn: {
    sokoBotId: string;
    requestedByUserId: string | null;
    sokoBot: { userId: string | null };
    askedByUserId?: string | null;
    workspaceId: string;
    source: string;
    versionId: string | null;
    destinationAudience: Prisma.JsonValue;
  },
  roomId: string,
): Promise<{ mentionUserId: string | null; shared: boolean } | null> {
  const actingUserId = sokoBotActingUserId(turn);
  // A chat reply goes back to whoever asked: the owner, or a teammate who
  // messaged someone else's bot in their own direct chat with it.
  const recipientId =
    turn.source === "CHAT"
      ? (turn.askedByUserId ?? actingUserId)
      : actingUserId;
  const bot = await sokoBotForTurnMember(
    {
      sokoBotId: turn.sokoBotId,
      actingUserId,
      workspaceId: turn.workspaceId,
    },
    "notArchived",
    tx,
  );
  if (!bot) return null;
  // A shared bot has no direct rooms: its own output goes to its shared room.
  const shared = isSharedSokoBot(bot);
  if (turn.source !== "CHAT" && shared && bot.sharedRoomId !== roomId)
    return null;
  const sharedRoom = isOwnSharedRoom(bot, roomId);
  // Only a shared bot's own room takes output that answers nobody.
  if (recipientId === null && !sharedRoom) return null;
  // A shared bot acting on its own reads its own workspace, which resolving
  // the bot already proved.
  const workspace = await tx.workspace.findFirst({
    where:
      actingUserId === null
        ? { id: turn.workspaceId }
        : {
            id: turn.workspaceId,
            OR: [
              { userId: actingUserId },
              {
                organization: {
                  members: { some: { userId: actingUserId } },
                },
              },
            ],
          },
    select: { id: true },
  });
  if (!workspace) return null;
  const room = await tx.chatRoom.findFirst({
    where: {
      id: roomId,
      ...writableAssistantRoomWhere,
      ...(turn.source === "CHAT" || shared ? {} : { kind: "direct" }),
      sokoBotMembers: { some: { sokoBotId: turn.sokoBotId } },
      ...(sharedRoom || recipientId === null
        ? {}
        : { userMembers: { some: { userId: recipientId } } }),
    },
    select: {
      id: true,
      userMembers: { select: { userId: true } },
      coworkerMembers: { select: { coworkerId: true } },
      sokoBotMembers: { select: { sokoBotId: true } },
    },
  });
  const audience = audienceSchema.safeParse(turn.destinationAudience);
  if (!room) return null;
  if (sharedRoom) {
    const present = room.userMembers.some(
      (member) => member.userId === recipientId,
    );
    // Cuso's room is the owner's: his reports never ping anyone.
    const cuso =
      turn.versionId !== null &&
      CMO_SOKO_BOT_VERSION_IDS.includes(turn.versionId);
    return {
      mentionUserId:
        turn.source !== "CHAT" && present && !cuso ? actingUserId : null,
      shared,
    };
  }
  if (!audience.success) return null;
  const current = {
    userIds: room.userMembers.map((member) => member.userId).sort(),
    coworkerIds: room.coworkerMembers.map((member) => member.coworkerId).sort(),
    botIds: room.sokoBotMembers.map((member) => member.sokoBotId).sort(),
  };
  const unchanged =
    JSON.stringify(current.userIds) === JSON.stringify(audience.data.userIds) &&
    JSON.stringify(current.coworkerIds) ===
      JSON.stringify(audience.data.coworkerIds) &&
    JSON.stringify(current.botIds) === JSON.stringify(audience.data.botIds);
  if (!unchanged) return null;
  return {
    mentionUserId: shared && turn.source !== "CHAT" ? actingUserId : null,
    shared,
  };
}

const FOLLOWED_TASK_COMPLETION = `${TASK_SUMMARY_CLIENT_TURN_PREFIX}status:`;

/** Resolve the event from the server-created turn, never an ID from the model's answer. */
async function withFollowerSeoResult(
  tx: Prisma.TransactionClient,
  turn: {
    clientTurnId: string;
    source: string;
    status: string;
    workspaceId: string;
  },
  userId: string | null,
  content: string,
): Promise<string> {
  if (
    !content ||
    !userId ||
    turn.status !== "COMPLETED" ||
    turn.source !== "EVENT" ||
    !turn.clientTurnId.startsWith(FOLLOWED_TASK_COMPLETION)
  )
    return content;
  const event = await tx.taskEvent.findFirst({
    where: {
      id: turn.clientTurnId.slice(FOLLOWED_TASK_COMPLETION.length),
      status: "COMPLETED",
      task: {
        workspaceId: turn.workspaceId,
        archivedAt: null,
        status: "COMPLETED",
        ...buildHumanTaskVisibilityWhere(userId),
      },
    },
    select: { taskId: true },
  });
  if (!event || !(await seoTaskResultHint(tx, turn.workspaceId, event.taskId)))
    return content;
  const href = taskNotificationHref({
    referenceId: event.taskId,
    messageKey: "Notifications.Task.completed",
    metadata: { seoResult: true },
  });
  return content.includes(`](${href})`)
    ? content
    : `${content}\n\n[Open SEO results](${href})`;
}

/**
 * The delivery with its turn, on the split layout: the turn's schedule name
 * and key by one raw read on the delivery's transaction. Exported for its
 * twin test only.
 */
export async function readDeliveryOnSplitTx(
  scope: NetworkScope,
  tx: Prisma.TransactionClient,
  id: string,
) {
  const delivery = await tx.sokoBotDelivery.findUniqueOrThrow({
    where: { id },
    include: {
      turn: {
        include: {
          sokoBot: { select: { userId: true } },
          contextSnapshot: { select: { packet: true } },
        },
      },
    },
  });
  const [schedule] = await tx.$queryRaw<
    { name: string; systemKey: string | null }[]
  >`
    SELECT s."name", s."systemKey"
    FROM ${scope.networkTable("soko_bot_schedule_run")} r
    JOIN ${scope.networkTable("soko_bot_schedule")} s ON s."id" = r."scheduleId"
    WHERE r."turnId" = ${delivery.turn.id}::uuid
  `;
  return {
    ...delivery,
    turn: { ...delivery.turn, scheduleRun: schedule ? { schedule } : null },
  };
}

/**
 * An `EMAIL` row (ADR 0093): Cuso's answer, already published in the room,
 * sent back in the member's Email thread. Its outcome ends the row; a throw
 * leaves it to the caller's retry.
 */
async function deliverEmailReply(
  id: string,
  leaseToken: string,
): Promise<boolean> {
  const delivery = await prisma.sokoBotDelivery.findUniqueOrThrow({
    where: { id },
    include: {
      turn: {
        select: {
          workspaceId: true,
          sokoBotId: true,
          chatMentionId: true,
        },
      },
    },
  });
  const answerMessageId = delivery.messageId;
  const outcome = answerMessageId
    ? await sendCusoEmailReply({
        deliveryId: id,
        threadId: delivery.destinationId,
        answerMessageId,
        turn: delivery.turn,
      }).catch((error: unknown) => {
        emitCoreWarning(
          { operation: "cuso_email_reply", deliveryId: id },
          {
            message: "Could not send Cuso's email reply",
            why: "Resend refused the reply or recording it failed",
            fix: "The delivery sync retries it for a day with the same idempotency key.",
          },
          { failure: messageSafeErrorFields(error) },
        );
        throw error;
      })
    : ({ status: "suppressed", reason: "ANSWER_WITHDRAWN" } as const);
  // A lapsed lease leaves the row to the next claim, whose send carries the
  // same idempotency key: Resend answers it without sending again.
  const ended = await prisma.sokoBotDelivery.updateMany({
    where: { id, leaseToken, leaseUntil: { gt: new Date() } },
    data: {
      ...(outcome.status === "sent"
        ? {
            status: "PUBLISHED",
            publishedAt: new Date(),
            lastErrorCategory: null,
          }
        : { status: "SUPPRESSED", reason: outcome.reason }),
      leaseToken: null,
      leaseUntil: null,
    },
  });
  return outcome.status === "sent" && ended.count === 1;
}

/** Retries only persistence/transport. Never invokes inference or capabilities. */
export async function deliverSokoBotDelivery(id: string): Promise<boolean> {
  const now = new Date();
  const leaseToken = randomUUID();
  const claimed = await prisma.sokoBotDelivery.updateMany({
    where: {
      id,
      status: { in: ["PENDING", "PERSISTED"] },
      nextAttemptAt: { lte: now },
      OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }],
    },
    data: {
      leaseToken,
      leaseUntil: new Date(now.getTime() + LEASE_MS),
      attempts: { increment: 1 },
    },
  });
  if (claimed.count !== 1) return false;
  try {
    const kind = await prisma.sokoBotDelivery.findUnique({
      where: { id },
      select: { destinationKind: true },
    });
    if (kind?.destinationKind === "EMAIL")
      return await deliverEmailReply(id, leaseToken);
    const { emitChatMessageNotifications, persistChatHumanMentions } =
      // biome-ignore lint/plugin/no-dynamic-import-in-try: The delivery failure path owns retry or expiry after the lease is claimed.
      await import("@/helpers/chat-human-mentions");
    // A ref: assigned inside the transaction callback, which control flow
    // analysis cannot see.
    const withdrawn: {
      current: { placeholderId: string; mentionId: string } | null;
    } = { current: null };
    const persisted = await serializableTransaction(async (tx) => {
      withdrawn.current = null;
      // Lock and fence before writes. A reclaimed worker cannot commit a message.
      const owned = await tx.sokoBotDelivery.updateMany({
        where: { id, leaseToken, leaseUntil: { gt: new Date() } },
        data: { leaseUntil: new Date(Date.now() + LEASE_MS) },
      });
      if (owned.count !== 1) return null;
      // Schedules are Mainnet's: a delivery's schedule run is read in Mainnet's tables.
      const scheduleScope = createNetworkScope("mainnet");
      const delivery = !sharedTxAsNetworkDb(scheduleScope, tx)
        ? await readDeliveryOnSplitTx(scheduleScope, tx, id)
        : await tx.sokoBotDelivery.findUniqueOrThrow({
            where: { id },
            include: {
              turn: {
                include: {
                  sokoBot: { select: { userId: true } },
                  contextSnapshot: { select: { packet: true } },
                  scheduleRun: {
                    select: {
                      schedule: { select: { name: true, systemKey: true } },
                    },
                  },
                },
              },
            },
          });
      const turn = delivery.turn;
      // A pre-cutover guest turn's output may hold the owner's: never posted.
      const destination =
        delivery.roomId && !isPreCutoverGuestTurn(turn)
          ? await destinationStillAuthorized(tx, turn, delivery.roomId)
          : null;
      if (!delivery.roomId || !destination) {
        await tx.sokoBotDelivery.update({
          where: { id },
          data: {
            status: "SUPPRESSED",
            reason: "DESTINATION_REVOKED",
            leaseToken: null,
            leaseUntil: null,
          },
        });
        if (
          delivery.purpose === "FINAL" &&
          delivery.destinationId === turn.destinationRoomId
        )
          await releasePendingNudges(tx, turn.id);
        // A chat reply has a "Thinking…" placeholder already in the room.
        // Suppressing the answer without closing it left that bubble
        // spinning for good; withdraw it the way a silent reply does.
        if (
          turn.source === "CHAT" &&
          turn.chatResponseMessageId &&
          turn.chatMentionId
        ) {
          if (
            await withdrawSokoBotReply(
              tx,
              turn.id,
              turn.chatMentionId,
              turn.chatResponseMessageId,
            )
          )
            withdrawn.current = {
              placeholderId: turn.chatResponseMessageId,
              mentionId: turn.chatMentionId,
            };
        }
        return null;
      }
      if (delivery.status === "PERSISTED") return delivery;
      let messageId: string;
      if (fillsChatPlaceholder(turn)) {
        if (!turn.chatResponseMessageId || !turn.chatMentionId)
          throw new Error("CHAT_DESTINATION_MISSING");
        const existing = await tx.chatRoomMessage.findFirst({
          where: {
            id: turn.chatResponseMessageId,
            roomId: delivery.roomId,
            senderSokoBotId: turn.sokoBotId,
          },
          select: { id: true },
        });
        if (!existing) throw new Error("CHAT_DESTINATION_MISSING");
        await persistSokoBotChatTurn(turn.id, tx);
        messageId = existing.id;
      } else {
        // A background run's report carries the cards of what it made, as a
        // chat reply does.
        const snapshots = await collectTurnResultSnapshots(turn.id, tx);
        const answer = turn.finalAnswer?.trim();
        const failure = answer ? null : backgroundStopNote(turn);
        const content =
          answer &&
          delivery.purpose === "FINAL" &&
          delivery.destinationId === turn.destinationRoomId
            ? await withFollowerSeoResult(
                tx,
                turn,
                sokoBotActingUserId(turn),
                answer,
              )
            : answer || failure?.text || "";
        const message = await tx.chatRoomMessage.upsert({
          where: {
            roomId_clientMessageId: {
              roomId: delivery.roomId,
              clientMessageId: `soko-bot:${turn.id}:${delivery.purpose === "FINAL" ? "final" : delivery.id}`,
            },
          },
          create: {
            roomId: delivery.roomId,
            clientMessageId: `soko-bot:${turn.id}:${delivery.purpose === "FINAL" ? "final" : delivery.id}`,
            senderSokoBotId: turn.sokoBotId,
            content: withNoticeMention(content, destination.mentionUserId),
            metadata: {
              ...(snapshots.length
                ? { [RESULT_SNAPSHOTS_KEY]: sanitizePersistedValue(snapshots) }
                : {}),
              soko_bot: {
                turn_id: turn.id,
                ...preprodTag(turn),
                source: turn.source,
                ...(turn.backgroundTitle
                  ? { background_run_title: turn.backgroundTitle }
                  : {}),
                ...(failure ? { background_failure_kind: failure.kind } : {}),
                // Lets the chat say where an unprompted message came from.
                ...(turn.scheduleRun
                  ? {
                      schedule_name: turn.scheduleRun.schedule.name,
                      schedule_key: turn.scheduleRun.schedule.systemKey,
                    }
                  : {}),
              },
            },
          },
          update: {},
          select: { id: true },
        });
        messageId = message.id;
        await tx.chatRoom.update({
          where: { id: delivery.roomId },
          data: { updatedAt: new Date() },
        });
      }
      if (delivery.reason !== "SILENT") {
        const content = await tx.chatRoomMessage.findUniqueOrThrow({
          where: { id: messageId },
          select: { content: true },
        });
        await persistChatHumanMentions(tx, {
          messageId,
          roomId: delivery.roomId,
          content: content.content,
          // A shared room holds the whole organization; a model-written
          // "@all" (say, quoted from mail) must not page everyone.
          expandAll: !destination.shared,
        });
      }
      return tx.sokoBotDelivery.update({
        where: { id },
        data: { status: "PERSISTED", messageId },
        include: { turn: true },
      });
    }, "Soko Bot delivery collided with another operation");
    // biome-ignore lint/plugin/no-dynamic-import-in-try: The delivery failure path owns retry or expiry after the lease is claimed.
    const { publishChatRoomMessageRealtimeById } = await import(
      "@/helpers/chat-room-message-realtime"
    );
    if (withdrawn.current) {
      const { placeholderId, mentionId } = withdrawn.current;
      await publishChatRoomMessageRealtimeById(placeholderId, "delete");
      const mention = await prisma.chatRoomMention.findUnique({
        where: { id: mentionId },
        select: { messageId: true },
      });
      if (mention)
        await publishChatRoomMessageRealtimeById(
          mention.messageId,
          "mention_status",
        );
    }
    if (!persisted?.messageId || !persisted.roomId) return false;
    // Publication may happen twice after a crash. Both events carry the same ID.
    const publicationLease = await prisma.sokoBotDelivery.updateMany({
      where: {
        id,
        leaseToken,
        leaseUntil: { gt: new Date() },
        status: "PERSISTED",
      },
      data: { leaseUntil: new Date(Date.now() + LEASE_MS) },
    });
    if (publicationLease.count !== 1) return false;
    await publishChatRoomMessageRealtimeById(
      persisted.messageId,
      persisted.reason === "SILENT"
        ? "delete"
        : fillsChatPlaceholder(persisted.turn)
          ? "update"
          : "create",
      { throwOnError: true },
    );
    if (persisted.turn.chatMentionId) {
      const mention = await prisma.chatRoomMention.findUnique({
        where: { id: persisted.turn.chatMentionId },
        select: { messageId: true },
      });
      if (mention)
        await publishChatRoomMessageRealtimeById(
          mention.messageId,
          "mention_status",
          { throwOnError: true },
        );
    }
    await invalidateChatRoomMessageReaders({
      roomId: persisted.roomId,
      throwOnError: true,
    });
    if (persisted.reason !== "SILENT") {
      const mentions = await prisma.chatRoomUserMention.findMany({
        where: { messageId: persisted.messageId },
        select: { userId: true },
      });
      await emitChatMessageNotifications({
        messageId: persisted.messageId,
        mentionedUserIds: mentions.map((mention) => mention.userId),
        ...(persisted.turn.clientTurnId.startsWith(
          TASK_SUMMARY_CLIENT_TURN_PREFIX,
        )
          ? { osBannerDefaultOn: true }
          : {}),
        throwOnError: true,
      });
    }
    // A ref, as `withdrawn` above: set inside the transaction callback.
    const emailReply: { current: string | null } = { current: null };
    const published = await serializableTransaction(async (tx) => {
      emailReply.current = null;
      const changed = await tx.sokoBotDelivery.updateMany({
        where: {
          id,
          leaseToken,
          leaseUntil: { gt: new Date() },
          status: "PERSISTED",
        },
        data: {
          status: "PUBLISHED",
          publishedAt: new Date(),
          leaseToken: null,
          leaseUntil: null,
          lastErrorCategory: null,
        },
      });
      if (
        changed.count === 1 &&
        persisted.purpose === "FINAL" &&
        persisted.destinationId === persisted.turn.destinationRoomId
      ) {
        if (persisted.reason === "SILENT")
          await releasePendingNudges(tx, persisted.turn.id);
        else
          await tx.sokoBotNudge.updateMany({
            where: { pendingTurnId: persisted.turn.id, state: "ACTIVE" },
            data: {
              pendingTurnId: null,
              lastDeliveryId: id,
              lastDeliveredAt: new Date(),
              nextCheckAt: null,
            },
          });
        // An answer to an emailed message also goes back by email, as its
        // own row with its own retries (ADR 0093).
        const threadId =
          persisted.reason === "SILENT"
            ? null
            : await cusoEmailThreadForTurn(tx, persisted.turn);
        if (threadId) {
          const row = await tx.sokoBotDelivery.upsert({
            where: {
              turnId_destinationKind_destinationId_purpose: {
                turnId: persisted.turn.id,
                destinationKind: "EMAIL",
                destinationId: threadId,
                purpose: "FINAL",
              },
            },
            create: {
              turnId: persisted.turn.id,
              destinationKind: "EMAIL",
              destinationId: threadId,
              roomId: persisted.roomId,
              messageId: persisted.messageId,
            },
            update: {},
            select: { id: true },
          });
          emailReply.current = row.id;
        }
      }
      return changed;
    }, "Delivery publication collided with reminder staging");
    // Sent now rather than on the next sync. Its own failures stay on its
    // row, which the sync retries, so they never fail this delivery.
    if (published.count === 1 && emailReply.current) {
      const emailDeliveryId = emailReply.current;
      await deliverSokoBotDelivery(emailDeliveryId).catch((error: unknown) =>
        emitCoreWarning(
          { operation: "cuso_email_reply", deliveryId: emailDeliveryId },
          {
            message: "Could not start Cuso's email reply",
            why: "Recording the email delivery's attempt failed",
            fix: "The delivery sync picks the row up on its next run.",
          },
          { failure: messageSafeErrorFields(error) },
        ),
      );
    }
    return published.count === 1;
  } catch (error) {
    const delivery = await prisma.sokoBotDelivery.findFirst({
      where: { id, leaseToken },
      include: {
        turn: {
          select: {
            destinationRoomId: true,
            source: true,
            parentTurnId: true,
            chatMentionId: true,
          },
        },
      },
    });
    if (!delivery) return false;
    const invalidDestination =
      error instanceof Error && error.message === "CHAT_DESTINATION_MISSING";
    const expired = Date.now() - delivery.createdAt.getTime() >= MAX_AGE_MS;
    const delay =
      RETRY_DELAYS_MS[
        Math.min(delivery.attempts - 1, RETRY_DELAYS_MS.length - 1)
      ] ?? 60_000;
    const abandoned: { replyId: string | null } = { replyId: null };
    await serializableTransaction(async (tx) => {
      abandoned.replyId = null;
      const changed = await tx.sokoBotDelivery.updateMany({
        where: { id, leaseToken },
        data: {
          ...(invalidDestination
            ? { status: "BLOCKED", reason: "CHAT_DESTINATION_MISSING" }
            : expired
              ? { status: "DEAD_LETTER", reason: "RETRY_EXHAUSTED" }
              : {}),
          lastErrorCategory:
            delivery.status === "PERSISTED" ||
            delivery.destinationKind === "EMAIL"
              ? "TRANSPORT_FAILED"
              : "PERSISTENCE_FAILED",
          nextAttemptAt: new Date(
            Date.now() + delay + Math.floor(Math.random() * delay * 0.1),
          ),
          leaseToken: null,
          leaseUntil: null,
        },
      });
      if (
        changed.count === 1 &&
        (invalidDestination || expired) &&
        delivery.purpose === "FINAL" &&
        delivery.destinationId === delivery.turn.destinationRoomId
      ) {
        await releasePendingNudges(tx, delivery.turnId);
        // Given up for good: the "Thinking…" reply becomes the failed card
        // rather than an empty bubble nothing will ever fill.
        if (fillsChatPlaceholder(delivery.turn))
          abandoned.replyId = await failUndeliveredSokoBotChatReply(
            delivery.turnId,
            tx,
          );
      }
    }, "Delivery failure collided with reminder staging");
    if (abandoned.replyId) {
      const replyId = abandoned.replyId;
      const { publishChatRoomMessageRealtimeById } = await import(
        "@/helpers/chat-room-message-realtime"
      );
      // As a persisted reply is announced: the card, its mention's status on
      // the asker's message, and the room's cached readers.
      const announce = async () => {
        await publishChatRoomMessageRealtimeById(replyId, "update", {
          throwOnError: true,
        });
        const mention = delivery.turn.chatMentionId
          ? await prisma.chatRoomMention.findUnique({
              where: { id: delivery.turn.chatMentionId },
              select: { messageId: true },
            })
          : null;
        if (mention)
          await publishChatRoomMessageRealtimeById(
            mention.messageId,
            "mention_status",
            { throwOnError: true },
          );
        if (delivery.roomId)
          await invalidateChatRoomMessageReaders({
            roomId: delivery.roomId,
            throwOnError: true,
          });
      };
      await announce().catch((publishError: unknown) =>
        emitCoreWarning(
          { operation: "soko_bot_delivery", deliveryId: id },
          {
            message: "Could not announce a failed Soko Bot reply",
            why: "Publishing the failed card or its mention status, or invalidating the room's readers, threw",
            fix: "The card is saved; readers see it when they next load the room.",
          },
          { failure: messageSafeErrorFields(publishError) },
        ),
      );
    }
    return false;
  }
}

/** Best-effort prompt dispatch; durable workers remain the source of retry truth. */
export async function deliverSokoBotTurnOutbox(turnId: string): Promise<void> {
  const [deliveries, effects] = await Promise.all([
    prisma.sokoBotDelivery.findMany({
      where: { turnId },
      select: { id: true },
    }),
    prisma.sokoBotEffectOutbox.findMany({
      where: { receipt: { turnId }, status: { in: ["PENDING", "PERSISTED"] } },
      select: { id: true },
    }),
  ]);
  await Promise.all([
    ...deliveries.map((delivery) => deliverSokoBotDelivery(delivery.id)),
    ...effects.map((effect) => deliverSokoBotEffect(effect.id)),
  ]);
}

export async function syncSokoBotDeliveries(input: {
  shouldContinue: () => boolean;
  abortSignal: AbortSignal;
}): Promise<number> {
  let published = 0;
  while (!input.abortSignal.aborted && input.shouldContinue()) {
    const due = await prisma.sokoBotDelivery.findMany({
      where: {
        status: { in: ["PENDING", "PERSISTED"] },
        nextAttemptAt: { lte: new Date() },
        OR: [{ leaseUntil: null }, { leaseUntil: { lte: new Date() } }],
      },
      orderBy: [{ nextAttemptAt: "asc" }, { id: "asc" }],
      take: 20,
      select: { id: true },
    });
    for (const delivery of due) {
      if (input.abortSignal.aborted || !input.shouldContinue()) break;
      if (await deliverSokoBotDelivery(delivery.id)) published += 1;
    }
    if (due.length < 20) break;
  }
  return published;
}
