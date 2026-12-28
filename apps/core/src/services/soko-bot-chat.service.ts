import type { Prisma } from "@sokosumi/database";
import {
  CMO_SOKO_BOT_VERSION_IDS,
  composeSokoBotIntroduction,
  isSokoBotSilentAnswer,
  SOKO_BOT_INTRODUCTION_METADATA,
} from "@sokosumi/soko-bot";
import { readSokoBotAttemptAt } from "@sokosumi/utils";
import {
  preprodTag,
  RESULT_SNAPSHOTS_KEY,
} from "@/helpers/chat-result-metadata";
import { invalidateChatRoomMessageReaders } from "@/helpers/chat-room-message-created-effects";
import {
  resolveNoticeRoom,
  SOKO_BOT_NOTICE_BOT_SELECT,
  type SokoBotNoticeRoom,
  withNoticeMention,
} from "@/helpers/soko-bot-notice-room";
import {
  SOKO_BOT_OWNER_NAME_SELECT,
  sokoBotPersonaOf,
} from "@/helpers/soko-bot-owner";
import {
  AI_BUDGET_EXCEEDED,
  AI_BUDGET_EXCEEDED_MESSAGE,
} from "@/lib/ai-gateway-budget";
import { databaseNow } from "@/lib/db/database-now";
import prisma from "@/lib/db/prisma";
import { sokoBotActingUserId } from "@/lib/soko-bot/acting-user";
import { cmoCapabilityLabel } from "@/lib/soko-bot/cmo-step-labels";
import { isPreCutoverGuestTurn } from "@/lib/soko-bot/context-packet";
import { sanitizePersistedValue } from "@/lib/soko-bot/persisted-value";
import { collectTurnResultSnapshots } from "@/services/chat-result-preview.service";
import {
  holdsSokoBotMention,
  withdrawSokoBotReply,
} from "@/services/chat-room-mention-state";

/**
 * Soko Bot in chat. The bot is a first-class sokoBot member, sender,
 * and mention target. A mention starts a Soko Bot turn and the turn's
 * outcome is written back here.
 */

const PROGRESS_PUBLISH_MIN_INTERVAL_MS = 250;

/** Human labels for capability calls shown as live "thought" beats. */
const CAPABILITY_LABELS: Record<string, string> = {
  refresh_context: "Refreshing context",
  read_context: "Reading context",
  find_coworkers: "Finding Coworkers",
  create_task: "Creating a Task",
  update_task: "Updating a Task",
  assign_task: "Assigning a Task",
  get_task_status: "Checking Task status",
  preview_result: "Preparing a result preview",
  find_agents: "Searching Agents",
  get_agent_input_schema: "Reading Agent inputs",
  hire_agent: "Hiring an Agent",
  get_job_status: "Checking Job status",
  provide_job_input: "Answering a Job",
  read_memory: "Reading memory",
  update_memory: "Updating memory",
  web_search: "Searching the web",
  search_exa: "Searching with Exa",
  list_social_comments: "Reading comments",
  read_social_profile: "Reading a social profile",
  read_writing_skill: "Reading a writing skill",
  read_skill: "Reading a skill",
  find_style_references: "Looking for a picture style",
  write_month_pieces: "Writing the month",
  write_strategy: "Writing your strategy",
  read_calendar: "Reading the calendar",
  read_strategy: "Reading the strategy",
  read_brand_brain: "Reading the Brand Brain",
  read_report: "Reading a report",
  read_competitor_moves: "Reading competitor moves",
  read_trend_breakouts: "Reading breakout trends",
  read_trend_post: "Reading breakout post details",
  handle_social_comment: "Replying to a comment",
  read_seo: "Reading the SEO numbers",
  research_keywords: "Researching keywords",
  check_search_rankings: "Asking the SEO specialist",
  save_seo_suggestions: "Saving SEO suggestions",
  web_fetch: "Reading a web page",
  bash: "Running a command",
  workspace_read: "Reading a file",
  workspace_write: "Writing a file",
  workspace_list: "Looking through files",
  workspace_search: "Searching files",
  update_plan: "Planning",
  run_subagent: "Asking a helper",
};

export function sokoBotCapabilityLabel(toolName: string | null): string {
  if (!toolName) return "Working";
  return CAPABILITY_LABELS[toolName] ?? toolName.replaceAll("_", " ");
}

interface ChatLinkedTurn {
  id: string;
  status: string;
  finalAnswer: string | null;
  errorKind: string | null;
  errorDetail: string | null;
  startedAt: Date | null;
  createdAt: Date;
  completedAt: Date | null;
  chatMentionId: string | null;
  chatResponseMessageId: string | null;
  chainDepth: number;
  network: string | null;
}

async function publishRealtime(
  messageId: string,
  eventType: "update" | "mention_status" | "delete",
): Promise<void> {
  const { publishChatRoomMessageRealtimeById } = await import(
    "@/helpers/chat-room-message-realtime"
  );
  await publishChatRoomMessageRealtimeById(messageId, eventType);
}

/**
 * One line of a reply's Thought. No kind is the provider's reasoning
 * summary; a step is a tool the bot used; a note is Core's own remark.
 */
interface ThoughtStep {
  text: string;
  kind?: "step" | "note";
}

/**
 * What the chat shows as the bot's Thought: the provider's reasoning summary
 * first, then the tools it used. The summary can mention the owner's mail or
 * memory, so a teammate asking sees only the tool steps. Cuso is his
 * Project's shared bot and holds nobody's mail: everyone who works with him
 * sees his summary, and his tools read in CMO's words.
 */
function thoughtSteps(turn: {
  requestedByUserId: string | null;
  versionId: string | null;
  sokoBot: { userId: string | null };
  askedByUserId: string | null;
  events: { type: string; toolName: string | null; summary: string | null }[];
}): ThoughtStep[] {
  const cuso = CMO_SOKO_BOT_VERSION_IDS.includes(turn.versionId ?? "");
  const ownerAsked =
    turn.askedByUserId === null ||
    turn.askedByUserId === sokoBotActingUserId(turn);
  const summaries =
    ownerAsked || cuso
      ? turn.events.flatMap((event) =>
          event.type === "reasoning.completed" && event.summary
            ? [{ text: event.summary }]
            : [],
        )
      : [];
  const label = cuso ? cmoCapabilityLabel : sokoBotCapabilityLabel;
  const tools = turn.events.flatMap((event): ThoughtStep[] =>
    event.type === "actions.requested"
      ? [{ text: label(event.toolName), kind: "step" }]
      : [],
  );
  return [...summaries, ...tools];
}

async function loadChatLinkedTurn(
  turnId: string,
  client: Prisma.TransactionClient = prisma,
): Promise<
  | (ChatLinkedTurn & {
      mention: { id: string; messageId: string; roomId: string } | null;
      preCutoverGuest: boolean;
      steps: ThoughtStep[];
      pendingDecisionIds: string[];
      taskIds: string[];
    })
  | null
> {
  const turn = await client.sokoBotTurn.findUnique({
    where: { id: turnId },
    select: {
      id: true,
      network: true,
      status: true,
      finalAnswer: true,
      chainDepth: true,
      errorKind: true,
      errorDetail: true,
      startedAt: true,
      createdAt: true,
      completedAt: true,
      chatMentionId: true,
      chatResponseMessageId: true,
      chatMention: {
        select: {
          id: true,
          messageId: true,
          message: { select: { roomId: true } },
        },
      },
      requestedByUserId: true,
      versionId: true,
      sokoBot: { select: { userId: true } },
      askedByUserId: true,
      eveSessionId: true,
      contextSnapshot: { select: { packet: true } },
      events: {
        where: { type: { in: ["actions.requested", "reasoning.completed"] } },
        orderBy: { sequence: "asc" },
        select: { type: true, toolName: true, summary: true },
      },
      pendingDecisions: {
        where: { status: "PENDING" },
        select: { id: true },
      },
      delegations: {
        where: { taskId: { not: null } },
        select: { taskId: true },
      },
    },
  });
  if (!turn?.chatMentionId || !turn.chatResponseMessageId) return null;
  return {
    ...turn,
    mention: turn.chatMention
      ? {
          id: turn.chatMention.id,
          messageId: turn.chatMention.messageId,
          roomId: turn.chatMention.message.roomId,
        }
      : null,
    preCutoverGuest: isPreCutoverGuestTurn(turn),
    steps: thoughtSteps(turn),
    pendingDecisionIds: turn.pendingDecisions.map((decision) => decision.id),
    // Creating and assigning one Task are two delegations, not two Tasks.
    taskIds: [
      ...new Set(
        turn.delegations
          .map((delegation) => delegation.taskId)
          .filter((id): id is string => id !== null),
      ),
    ],
  };
}

/**
 * The reply's attempt stamp (`readSokoBotAttemptAt`), to carry onto the next
 * write of that reply so Web keeps ordering its events. Read inside the
 * holder-checked transaction: every writer of a Soko Bot reply is fenced to
 * the attempt that owns it, so the stamp found there is that attempt's.
 */
async function readReplyAttemptAt(
  messageId: string,
  client: Prisma.TransactionClient,
): Promise<{ attempt_at?: number }> {
  const reply = await client.chatRoomMessage.findUnique({
    where: { id: messageId },
    select: { metadata: true },
  });
  const at = readSokoBotAttemptAt(reply?.metadata);
  return at === undefined ? {} : { attempt_at: at };
}

/** The Thought of an answer with no reasoning summary and no tool calls. */
export const ANSWERED_DIRECTLY = "Answered directly, without using any tools.";

const lastProgressPublishAt = new Map<string, number>();

/**
 * Mirror the turn's progress into the room's Thought placeholder so the chat
 * shows "Creating a Task…" beats and the reasoning summary live (see
 * `thoughtSteps` for who sees the summary). Throttled per message.
 */
export async function publishSokoBotChatProgress(
  turnId: string,
): Promise<void> {
  const turn = await loadChatLinkedTurn(turnId);
  if (!turn?.mention || !turn.chatResponseMessageId) return;
  if (turn.preCutoverGuest) return;
  const now = Date.now();
  const last = lastProgressPublishAt.get(turn.chatResponseMessageId) ?? 0;
  if (now - last < PROGRESS_PUBLISH_MIN_INTERVAL_MS) return;
  lastProgressPublishAt.set(turn.chatResponseMessageId, now);

  const mention = turn.mention;
  const replyId = turn.chatResponseMessageId;
  // Written only while this turn still holds the mention and is still
  // running, under its lock: a progress write delayed past the turn's end and
  // a Retry would otherwise reopen the fresh attempt's reply as this old
  // turn, with its old attempt, or reopen a failed card the turn still holds
  // while its delivery is owed.
  const updated = await prisma.$transaction(async (tx) => {
    if (
      !(await holdsSokoBotMention(tx, turn.id, mention.id, { running: true }))
    )
      return { count: 0 };
    const attemptAt = await readReplyAttemptAt(replyId, tx);
    return tx.chatRoomMessage.updateMany({
      where: {
        id: replyId,
        content: "",
        mentionResponseFor: { status: { in: ["pending", "sent"] } },
      },
      data: {
        metadata: {
          in_reply_to_message_id: mention.messageId,
          mention_id: mention.id,
          streaming: true,
          reasoning: turn.steps.map((step) => ({ type: "reasoning", ...step })),
          thought_timing_ms: {
            start: (turn.startedAt ?? turn.createdAt).getTime(),
          },
          soko_bot: { turn_id: turn.id, ...preprodTag(turn), ...attemptAt },
        },
      },
    });
  });
  if (updated.count === 0) return;
  await publishRealtime(turn.chatResponseMessageId, "update");
}

/**
 * Write a settled turn back into the room: the answer replaces the Thought
 * placeholder, the mention is marked responded, and pending approvals /
 * created Tasks ride along in metadata for the chat UI. Failures keep the
 * coworker-style failed shell so the room explains what happened.
 */
export class SokoBotIntroductionError extends Error {}

/**
 * Posts the bot's self-introduction into its direct room once. Idempotent:
 * a room where the bot already spoke gets the existing message back.
 */
export async function introduceSokoBot(input: {
  userId: string;
  workspaceId: string;
  roomId: string;
}): Promise<{ messageId: string }> {
  const bot = await prisma.sokoBot.findFirst({
    where: {
      userId: input.userId,
      workspaceId: input.workspaceId,
      archivedAt: null,
    },
    select: { id: true, ...SOKO_BOT_OWNER_NAME_SELECT },
  });
  if (!bot) throw new SokoBotIntroductionError("Soko Bot not found");
  const room = await prisma.chatRoom.findFirst({
    where: {
      id: input.roomId,
      kind: "direct",
      sokoBotMembers: { some: { sokoBotId: bot.id } },
      userMembers: { some: { userId: input.userId } },
    },
    select: { id: true },
  });
  if (!room) throw new SokoBotIntroductionError("Direct room not found");
  const existing = await prisma.chatRoomMessage.findFirst({
    where: { roomId: room.id, senderSokoBotId: bot.id },
    select: { id: true },
  });
  if (existing) return { messageId: existing.id };
  const message = await prisma.$transaction(async (tx) => {
    const created = await tx.chatRoomMessage.create({
      data: {
        roomId: room.id,
        senderSokoBotId: bot.id,
        content: composeSokoBotIntroduction(sokoBotPersonaOf(bot)),
        // Readers such as Home find the introduction by this, not its text.
        metadata: SOKO_BOT_INTRODUCTION_METADATA,
      },
      select: { id: true },
    });
    await tx.chatRoom.update({
      where: { id: room.id },
      data: { updatedAt: new Date() },
    });
    return created;
  });
  await announceBotMessage(room.id, message.id);
  return { messageId: message.id };
}

async function announceBotMessage(roomId: string, messageId: string) {
  const { publishChatRoomMessageRealtimeById } = await import(
    "@/helpers/chat-room-message-realtime"
  );
  await Promise.all([
    invalidateChatRoomMessageReaders({ roomId }),
    publishChatRoomMessageRealtimeById(messageId, "create"),
  ]);
}

/** A notice's message id in its room: one message per key. */
export function sokoBotNoticeClientMessageId(key: string): string {
  return `soko-bot:notice:${key}`;
}

/**
 * A fixed message from the bot outside any turn: nothing is classified and
 * nothing wakes the bot. `key` makes it idempotent, so a retry posts once.
 * A personal bot posts into its owner's direct chat, opened with the bot's
 * introduction first when the owner never opened it. A shared bot posts into
 * its shared room and @mentions `mentionUserId`. Null when the bot is gone or
 * a shared bot has no live room.
 */
export async function postSokoBotOwnerNotice(input: {
  sokoBotId: string;
  content: string;
  key: string;
  mentionUserId?: string | null;
  /** Push the owner's Direct row unless they turned that push off. */
  osBannerDefaultOn?: boolean;
}): Promise<{ messageId: string } | null> {
  const bot = await prisma.sokoBot.findFirst({
    where: { id: input.sokoBotId, archivedAt: null },
    select: SOKO_BOT_NOTICE_BOT_SELECT,
  });
  if (!bot) return null;
  const room = await resolveNoticeRoom(bot, input.mentionUserId ?? null);
  if (!room) return null;
  return postSokoBotRoomMessage({
    sokoBotId: bot.id,
    room,
    content: withNoticeMention(input.content, room.mentionUserId),
    clientMessageId: sokoBotNoticeClientMessageId(input.key),
    ...(input.osBannerDefaultOn ? { osBannerDefaultOn: true } : {}),
  });
}

/**
 * One message from the bot outside any turn, into a room the caller already
 * checked the bot may speak in. `clientMessageId` makes it idempotent, and
 * `onPosted` runs in the same transaction, for an audit row.
 */
export async function postSokoBotRoomMessage(input: {
  sokoBotId: string;
  room: SokoBotNoticeRoom;
  content: string;
  clientMessageId: string;
  metadata?: Prisma.InputJsonObject;
  osBannerDefaultOn?: boolean;
  onPosted?: (tx: Prisma.TransactionClient, messageId: string) => Promise<void>;
}): Promise<{ messageId: string }> {
  const { room, content } = input;
  const { emitChatMessageNotifications, persistChatHumanMentions } =
    await import("@/helpers/chat-human-mentions");
  const message = await prisma.$transaction(async (tx) => {
    const posted = await tx.chatRoomMessage.upsert({
      where: {
        roomId_clientMessageId: {
          roomId: room.id,
          clientMessageId: input.clientMessageId,
        },
      },
      create: {
        roomId: room.id,
        clientMessageId: input.clientMessageId,
        senderSokoBotId: input.sokoBotId,
        content,
        ...(input.metadata ? { metadata: input.metadata } : {}),
      },
      update: {},
      select: { id: true },
    });
    if (room.mentionUserId !== null)
      await persistChatHumanMentions(tx, {
        messageId: posted.id,
        roomId: room.id,
        content,
      });
    await tx.chatRoom.update({
      where: { id: room.id },
      data: { updatedAt: new Date() },
    });
    await input.onPosted?.(tx, posted.id);
    return posted;
  });
  await announceBotMessage(room.id, message.id);
  await emitChatMessageNotifications({
    messageId: message.id,
    mentionedUserIds: room.mentionUserId === null ? [] : [room.mentionUserId],
    ...(input.osBannerDefaultOn ? { osBannerDefaultOn: true } : {}),
  });
  return { messageId: message.id };
}

/** The owner's direct room with their personal bot, opened when missing. */
export async function findOrOpenOwnerDirectRoom(
  bot: {
    id: string;
    workspaceId: string;
    workspace: { organizationId: string | null };
  },
  ownerUserId: string,
): Promise<{ id: string }> {
  const existing = await prisma.chatRoom.findFirst({
    where: {
      kind: "direct",
      sokoBotMembers: { some: { sokoBotId: bot.id } },
      userMembers: { some: { userId: ownerUserId } },
    },
    orderBy: { updatedAt: "desc" },
    select: { id: true },
  });
  if (existing) return existing;
  const { createOrGetDirectRoom } = await import(
    "@/routes/v1/chats/rooms/helpers"
  );
  const { room, created } = await createOrGetDirectRoom({
    organizationId: bot.workspace.organizationId,
    currentUserId: ownerUserId,
    memberUserIds: [],
    coworkerIds: [],
    sokoBotIds: [bot.id],
  });
  if (created)
    await introduceSokoBot({
      userId: ownerUserId,
      workspaceId: bot.workspaceId,
      roomId: room.id,
    });
  return { id: room.id };
}

export async function persistSokoBotChatTurn(
  turnId: string,
  tx: Prisma.TransactionClient,
): Promise<"delete" | "skip" | void> {
  const turn = await loadChatLinkedTurn(turnId, tx);
  if (!turn?.mention || !turn.chatResponseMessageId) return "skip";
  if (turn.preCutoverGuest) {
    return (await withdrawSokoBotReply(
      tx,
      turnId,
      turn.mention.id,
      turn.chatResponseMessageId,
    ))
      ? "delete"
      : "skip";
  }
  // Re-checked under the mention's lock: the read above may predate Retry
  // releasing this turn to a fresh attempt.
  if (!(await holdsSokoBotMention(tx, turn.id, turn.mention.id))) return "skip";
  lastProgressPublishAt.delete(turn.chatResponseMessageId);
  const mention = turn.mention;
  const responseMessageId = turn.chatResponseMessageId;

  const answer = turn.finalAnswer?.trim() ?? "";
  const succeeded = turn.status === "COMPLETED" && answer.length > 0;
  // A bot answering another bot may say nothing at all. Without this every
  // hop must produce a message, so a depth ceiling would bound how long an
  // exchange runs without ever letting one end early — and "thanks" would
  // cost a turn. The placeholder goes away rather than becoming an answer.
  const stayedSilent =
    turn.chainDepth > 0 &&
    turn.status === "COMPLETED" &&
    isSokoBotSilentAnswer(answer);
  if (stayedSilent) {
    const claimed = await tx.chatRoomMention.updateMany({
      where: { id: mention.id, status: { in: ["pending", "sent"] } },
      data: { status: "responded", error: null },
    });
    if (claimed.count !== 1) return;
    // Retain a tombstone so the durable delivery can retry its delete event.
    await tx.chatRoomMessage.update({
      where: { id: responseMessageId },
      data: { deletedAt: new Date() },
    });
    return;
  }
  const attemptAt = await readReplyAttemptAt(responseMessageId, tx);

  if (succeeded) {
    const claimed = await tx.chatRoomMention.updateMany({
      where: { id: mention.id, status: { in: ["pending", "sent"] } },
      data: { status: "responded", error: null },
    });
    // The transition timestamp is the response's unread clock. Losing or
    // repeated finalizers must preserve both that clock and the response.
    if (claimed.count !== 1) return;
    const startedAtMs = (turn.startedAt ?? turn.createdAt).getTime();
    const endedAtMs = (turn.completedAt ?? (await databaseNow(tx))).getTime();
    const snapshots = await collectTurnResultSnapshots(turn.id, tx);
    await tx.chatRoomMessage.update({
      where: { id: responseMessageId },
      data: {
        content: answer,
        metadata: {
          ...(snapshots.length
            ? { [RESULT_SNAPSHOTS_KEY]: sanitizePersistedValue(snapshots) }
            : {}),
          in_reply_to_message_id: mention.messageId,
          mention_id: mention.id,
          // Same shape `thoughtMetadataFields` writes for coworkers, inlined
          // so this module never drags the realtime/auth import chain in.
          // Every answer gets a Thought, as a Coworker's does: the summary
          // and tools when there are any, otherwise a plain note.
          reasoning: (turn.steps.length > 0
            ? turn.steps
            : [{ text: ANSWERED_DIRECTLY, kind: "note" as const }]
          ).map((step) => ({ type: "reasoning", ...step })),
          thought_timing_ms: { start: startedAtMs, end: endedAtMs },
          soko_bot: {
            turn_id: turn.id,
            ...preprodTag(turn),
            pending_decision_ids: turn.pendingDecisionIds,
            task_ids: turn.taskIds,
            ...attemptAt,
          },
        },
      },
    });
    await tx.chatRoom.update({
      where: { id: mention.roomId },
      data: { updatedAt: new Date() },
    });
    return;
  }
  await writeFailedReply(tx, turn, mention, responseMessageId, attemptAt);
}

/**
 * The failed card: the mention fails and its empty reply becomes the card
 * Web and CMO show with a plain explanation and Retry. Content stays empty,
 * because Retry reopens only an empty reply. True when the card was written.
 */
async function writeFailedReply(
  tx: Prisma.TransactionClient,
  turn: Pick<ChatLinkedTurn, "id" | "status" | "errorKind" | "network">,
  mention: { id: string; messageId: string },
  responseMessageId: string,
  attemptAt: { attempt_at?: number },
): Promise<boolean> {
  const error =
    turn.status === "CANCELLED"
      ? "Soko Bot turn was cancelled"
      : turn.errorKind === AI_BUDGET_EXCEEDED
        ? AI_BUDGET_EXCEEDED_MESSAGE
        : "Soko Bot could not answer";
  const mentionFailure =
    turn.status === "CANCELLED"
      ? { kind: "turn_cancelled" }
      : turn.errorKind === AI_BUDGET_EXCEEDED
        ? { kind: AI_BUDGET_EXCEEDED, message: AI_BUDGET_EXCEEDED_MESSAGE }
        : null;
  const claimed = await tx.chatRoomMention.updateMany({
    where: { id: mention.id, status: { in: ["pending", "sent"] } },
    data: { status: "failed", error },
  });
  if (claimed.count !== 1) return false;
  const card = await tx.chatRoomMessage.updateMany({
    where: { id: responseMessageId, content: "", deletedAt: null },
    data: {
      metadata: {
        in_reply_to_message_id: mention.messageId,
        mention_id: mention.id,
        mention_failed: true,
        ...(mentionFailure && { mention_failure: mentionFailure }),
        soko_bot: { turn_id: turn.id, ...preprodTag(turn), ...attemptAt },
      },
    },
  });
  return card.count === 1;
}

/**
 * A chat turn whose answer will never be delivered (its delivery gave up):
 * its empty "Thinking…" reply becomes the failed card instead of staying
 * empty for good. Only while the turn still holds the mention and the
 * mention is unanswered. Returns the reply to publish, or null.
 */
export async function failUndeliveredSokoBotChatReply(
  turnId: string,
  tx: Prisma.TransactionClient,
): Promise<string | null> {
  const turn = await loadChatLinkedTurn(turnId, tx);
  if (!turn?.mention || !turn.chatResponseMessageId) return null;
  if (!(await holdsSokoBotMention(tx, turn.id, turn.mention.id))) return null;
  lastProgressPublishAt.delete(turn.chatResponseMessageId);
  const attemptAt = await readReplyAttemptAt(turn.chatResponseMessageId, tx);
  const written = await writeFailedReply(
    tx,
    turn,
    turn.mention,
    turn.chatResponseMessageId,
    attemptAt,
  );
  return written ? turn.chatResponseMessageId : null;
}
