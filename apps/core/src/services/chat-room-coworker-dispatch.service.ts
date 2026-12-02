import type { SokosumiProviderCallOptions } from "@sokosumi/ai-provider";
import { coworkerTextLooksLikeAgentError } from "@sokosumi/ai-provider";
import { readSokoBotAttemptAt } from "@sokosumi/utils";
import { streamText } from "ai";
import { findUsableCoworkerByCapabilityInWorkspace } from "@/helpers/access-control";
import {
  emitChatMessageNotifications,
  persistChatHumanMentions,
} from "@/helpers/chat-human-mentions";
import { invalidateChatRoomMessageReaders } from "@/helpers/chat-room-message-created-effects";
import { publishChatRoomMessageRealtimeById } from "@/helpers/chat-room-message-realtime";
import {
  reasoningPartsToMetadata,
  thoughtMetadataFields,
} from "@/helpers/persist-assistant-to-chat-room";
import { reportPreprodControlUnavailableOnce } from "@/helpers/preprod-control";
import { sokoBotDisplayName } from "@/helpers/soko-bot-display-name";
import { sokoBotMessageMemberId } from "@/helpers/soko-bot-message-member";
import { isBuzzAgentBaseUrl } from "@/lib/buzz/events";
import { getCoworkerAuthorizationHeader } from "@/lib/coworker-request-auth";
import prisma from "@/lib/db/prisma";
import { isEvalWorkspace } from "@/lib/evals/eval-guard";
import {
  EMPTY_COWORKER_RESPONSE,
  isEvalCoworkerBaseUrl,
  scriptedReplyModel,
  takeEvalCoworkerReply,
} from "@/lib/evals/fake-coworker";
import {
  createCoreLogger,
  emitCoreError,
  runAsBackgroundWork,
} from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import { DetachedNetworkRefusal } from "@/lib/soko-bot/detached-network";
import { getSokosumiProvider } from "@/lib/sokosumi-ai-provider";
import {
  readQuoteFromMetadata,
  resolveWorkspaceIdForChatRoom,
} from "@/routes/v1/chats/rooms/helpers";
import { createCoworkerConversation } from "@/routes/v1/chats/stream/coworker-conversation";
import {
  PERSONAL_AGENT_REFUSAL,
  PERSONAL_AGENT_REFUSAL_NOTICE,
  personalAgentOwnerOf,
} from "@/services/buzz-bridge.service";
import { withMessageSkills } from "@/services/chat-message-skills.service";

import {
  buildRoomMentionPrompt,
  loadRoomContextMessages,
  roomMessagePromptText,
} from "./chat-room-mention-context";
import {
  claimMentionForDispatch,
  markMentionFailed,
  mentionTurnProvenance,
  ROOM_COWORKER_STREAM_TIMEOUT,
  ROOM_MENTION_GIVE_UP_MS,
  ROOM_SENT_STALE_MS,
} from "./chat-room-mention-state";
import {
  consumeMentionProviderStream,
  discardMentionThoughtPlaceholder,
  failMentionThoughtPlaceholder,
  failMentionWithCoworkerShell,
  failStaleMention,
  publishMentionThoughtPlaceholder,
} from "./chat-room-mention-stream";
import {
  failUnclaimedSokoBotMention,
  runSokoBotMentionDispatch,
} from "./chat-room-soko-bot-dispatch.service";

/** Cap Ably thought updates; first beat always publishes. */
const MENTION_THOUGHT_PUBLISH_MIN_INTERVAL_MS = 250;

export function dispatchReclaimedChatRoomMentions(
  mentionIds: string[],
): Promise<void>[] {
  return reportPreprodControlUnavailableOnce(() =>
    mentionIds.map((mentionId) =>
      // Background work: its events never land on this request's event.
      runAsBackgroundWork(() => dispatchChatRoomMention(mentionId)),
    ),
  );
}

/**
 * Clients poll a mention until it reaches a terminal state, so any escape from
 * the dispatch flow without marking the row pins them to an unbounded poll.
 * This is the single funnel that guarantees termination.
 * A temporary Network refusal leaves the attempt for stale reclaim.
 */
export async function dispatchChatRoomMention(
  mentionId: string,
): Promise<void> {
  try {
    await runChatRoomMentionDispatch(mentionId);
  } catch (error) {
    // Runs in waitUntil (or the effect outbox), so its own event.
    emitCoreError(
      {
        failure: messageSafeErrorFields(error),
        operation: "chat_room_mention_dispatch",
        mention: { id: mentionId },
      },
      {
        message: "Could not answer a chat mention",
        why: "The dispatch threw before the mention was answered",
        fix: "The mention is marked failed, so the asker can retry it. If this repeats, look up the error name and code under failure.",
      },
    );
    // Marking the row failed unpins the poller but says nothing to the person
    // watching the bubble. Anything that escaped after a placeholder was
    // opened — a thread lookup, a provider update, a room read — would leave
    // it streaming for ever, so end it here whatever threw.
    const linked = await prisma.chatRoomMention
      .findUnique({
        where: { id: mentionId },
        select: {
          responseMessageId: true,
          sokoBotId: true,
          message: { select: { id: true } },
        },
      })
      .catch(() => null);
    // A Soko Bot mention may belong to a newer attempt by now (Retry), and
    // its dispatch fails its own reply under that check
    // (`failSokoBotReplyIfOwned`). An unchecked write here could fail the
    // newer attempt and discard its answer, so write nothing and leave the
    // mention to stale reclaim; likewise when the mention could not be read.
    if (!linked || linked.sokoBotId) return;
    if (linked.responseMessageId) {
      await failMentionThoughtPlaceholder({
        placeholderId: linked.responseMessageId,
        sourceMessageId: linked.message.id,
        mentionId,
      }).catch((cleanupError) => {
        emitCoreError(
          {
            failure: messageSafeErrorFields(cleanupError),
            operation: "chat_room_mention_dispatch",
            mention: { id: mentionId },
          },
          {
            message:
              "Could not end the thinking reply of a failed chat mention",
            why: "Writing the failed state of the reply threw",
            fix: "The reply may keep showing as thinking until the room is reloaded; the mention is still marked failed.",
          },
        );
      });
    }
    await markMentionFailed(mentionId, error);
  }
}

async function runChatRoomMentionDispatch(mentionId: string): Promise<void> {
  const mention = await prisma.chatRoomMention.findUnique({
    where: { id: mentionId },
    include: {
      responseMessage: { select: { metadata: true } },
      coworker: {
        select: {
          id: true,
          slug: true,
          name: true,
          baseURL: true,
        },
      },
      sokoBot: {
        select: {
          id: true,
          userId: true,
          workspaceId: true,
          archivedAt: true,
        },
      },
      message: {
        include: {
          room: {
            select: {
              id: true,
              kind: true,
              name: true,
              organizationId: true,
            },
          },
          senderUser: {
            select: {
              id: true,
              name: true,
            },
          },
          senderCoworker: {
            select: {
              id: true,
              name: true,
            },
          },
          senderSokoBot: {
            select: {
              id: true,
              name: true,
              userId: true,
              archivedAt: true,
            },
          },
        },
      },
    },
  });

  if (!mention || mention.status === "responded") {
    return;
  }

  // A person's own Buzz agent hears the mention on Buzz (the bridge sends it
  // with its key tagged) and answers there; its reply comes back as a message.
  // It answers only its owner, so anyone else is told so instead of silence.
  if (mention.coworker && isBuzzAgentBaseUrl(mention.coworker.baseURL)) {
    // Same rules as any dispatch: nothing for a deleted message, and one
    // dispatch at a time, so a refusal is never posted twice.
    if (mention.message.deletedAt != null) {
      await markMentionFailed(mentionId, "Source message was deleted");
      return;
    }
    if (!(await claimMentionForDispatch(mentionId))) return;
    const agent = mention.coworker;
    const owner = await personalAgentOwnerOf(agent.id);
    const refuse = owner && mention.message.senderUserId !== owner.userId;
    // Finished only while still claimed: deleting the message or removing
    // the agent meanwhile fails the mention, and then nothing is posted.
    const responseMessageId = await prisma.$transaction(async (tx) => {
      const claimed = await tx.chatRoomMention.updateMany({
        where: { id: mention.id, status: "sent" },
        data: { status: "responded" },
      });
      if (claimed.count === 0 || !refuse || !owner) return undefined;
      const refusal = await tx.chatRoomMessage.create({
        data: {
          roomId: mention.message.room.id,
          parentMessageId:
            mention.message.parentMessageId ?? mention.message.id,
          senderCoworkerId: agent.id,
          content: `I'm ${owner.name}'s personal agent, so I only take requests from ${owner.name}. Ask ${owner.name}, or mention a shared Coworker instead.`,
          metadata: {
            [PERSONAL_AGENT_REFUSAL]: true,
            // What Sokosumi says on Buzz, where the agent cannot speak for itself.
            [PERSONAL_AGENT_REFUSAL_NOTICE]: `${agent.name} is ${owner.name}'s personal agent and only takes requests from ${owner.name}. Ask ${owner.name}, or mention a shared Coworker instead.`,
          },
        },
        select: { id: true },
      });
      await tx.chatRoomMention.update({
        where: { id: mention.id },
        data: { responseMessageId: refusal.id },
      });
      return refusal.id;
    });
    if (responseMessageId) {
      await publishChatRoomMessageRealtimeById(responseMessageId, "create");
    }
    return;
  }

  const mentionChatLog = mention.coworkerId != null ? createCoreLogger() : null;
  if (mentionChatLog) {
    mentionChatLog.set({
      chat: {
        kind: "coworker_channel_mention",
        room: { id: mention.message.room.id },
        ...(mention.coworker
          ? {
              coworker: {
                id: mention.coworker.id,
                slug: mention.coworker.slug,
              },
            }
          : mention.coworkerId
            ? { coworker: { id: mention.coworkerId } }
            : {}),
        ...(mention.message.parentMessageId
          ? { thread: { parentMessageId: mention.message.parentMessageId } }
          : {}),
        mention: { id: mentionId },
      },
    });
  }

  try {
    const provenance = await mentionTurnProvenance(mention).catch(
      async (error: unknown) => {
        if (!(error instanceof DetachedNetworkRefusal)) throw error;
        if (
          error.final &&
          (mention.status === "pending" ||
            (mention.status === "sent" &&
              mention.updatedAt.getTime() < Date.now() - ROOM_SENT_STALE_MS))
        ) {
          await failStaleMention(mention);
        }
        return null;
      },
    );
    if (!provenance) return;

    // Soft-delete wipes content and cancels pending/sent mentions, but a
    // waitUntil already in flight may still reach here — fail closed before
    // claiming so we do not burn credits or post under a tombstone.
    if (mention.message.deletedAt != null) {
      await markMentionFailed(mentionId, "Source message was deleted");
      return;
    }

    // Fail closed when the human sender row was deleted (SetNull): billing /
    // provider auth as the room creator would attribute cost to the wrong user.
    // A Soko Bot mention fails only under a claim this worker acquires first
    // (`failUnclaimedSokoBotMention`): the row read here may already belong to
    // another worker setting it up, and its stamp is that worker's, not ours.
    const failWithShell = (error: unknown) =>
      mention.sokoBotId
        ? failUnclaimedSokoBotMention(mentionId, error)
        : failMentionWithCoworkerShell({
            mentionId,
            sourceMessageId: mention.message.id,
            roomId: mention.message.roomId,
            parentMessageId: mention.message.parentMessageId,
            coworkerId: mention.coworkerId,
            sokoBotId: mention.sokoBotId,
            existingPlaceholderId: mention.responseMessageId,
            error,
          });

    // `instanceof` because unit fixtures build partial mention rows; the real
    // query selects every scalar, so this is always a Date in production.
    // Measured from the current attempt, not the original ask: a `pending`
    // mention was written now or by an explicit Retry, and a reclaimed one
    // carries its attempt's start on the reply (`readSokoBotAttemptAt`). An
    // old failure retried today gets a fresh budget; stale reclaim of one
    // attempt stays bounded.
    const attemptAt =
      mention.status === "pending"
        ? mention.updatedAt instanceof Date
          ? mention.updatedAt.getTime()
          : undefined
        : readSokoBotAttemptAt(mention.responseMessage?.metadata);
    const askedAt =
      mention.createdAt instanceof Date
        ? new Date(Math.max(mention.createdAt.getTime(), attemptAt ?? 0))
        : mention.createdAt;
    if (
      askedAt instanceof Date &&
      Date.now() - askedAt.getTime() > ROOM_MENTION_GIVE_UP_MS &&
      mention.status !== "responded"
    ) {
      await failWithShell("Soko Bot never picked this up; ask again");
      return;
    }

    // A bot may summon another bot, but only in an organization room: a personal
    // room has no shared workspace to run in, and every bot conversation stays
    // somewhere a person can see it.
    // Messages posted by an external MCP agent carry `metadata.source === "mcp"`
    // and must keep delegated assistant authority (`askedByBot: true`) rather
    // than impersonating a direct human owner message (ADR 0077 / ADR 0088).
    const senderBot = mention.message.senderSokoBot ?? null;
    const askedBySokoBot =
      mention.message.senderUserId == null && senderBot != null;
    const delegatedByMcp =
      typeof mention.message.metadata === "object" &&
      mention.message.metadata !== null &&
      !Array.isArray(mention.message.metadata) &&
      (mention.message.metadata as Record<string, unknown>).source === "mcp";
    const askedByBot = askedBySokoBot || delegatedByMcp;
    if (askedBySokoBot && !mention.message.room.organizationId) {
      await failWithShell("Soko Bots can only talk to each other in a channel");
      return;
    }
    // The sending bot's owner is the workspace fallback and the attribution:
    // their assistant asked, so the console can say whose curiosity this was.
    // A shared bot has no owner: the member its turn ran for stands in.
    const userId =
      mention.message.senderUserId ??
      (senderBot
        ? await sokoBotMessageMemberId(senderBot, mention.message)
        : null);
    if (!userId) {
      await failWithShell("Mention sender is no longer available");
      return;
    }
    if (askedBySokoBot && senderBot?.archivedAt) {
      await failWithShell("The Soko Bot that asked is no longer active");
      return;
    }

    // Org room → org workspace; personal room → message sender personal workspace.
    let workspaceId: string;
    try {
      workspaceId = await resolveWorkspaceIdForChatRoom({
        organizationId: mention.message.room.organizationId,
        personalUserId: userId,
      });
    } catch {
      await failWithShell("Coworker chat is not available");
      return;
    }

    if (mention.sokoBotId) {
      await runSokoBotMentionDispatch({
        mentionId,
        mention,
        provenance,
        userId,
        failWithShell,
        askedByBot,
        chainDepth: mention.chainDepth,
      });
      return;
    }

    if (!mention.coworker) {
      await failWithShell("Mention target is no longer available");
      return;
    }

    const usableCoworker = await findUsableCoworkerByCapabilityInWorkspace(
      mention.coworker.id,
      workspaceId,
      "chat",
      prisma,
      { requireBaseUrl: true },
    );
    if (!usableCoworker?.baseURL?.trim()) {
      await failWithShell("Coworker chat is not available");
      return;
    }

    const coworker = {
      ...mention.coworker,
      baseURL: usableCoworker.baseURL,
    };

    // Roster is source of truth: a PATCH that drops this coworker must stop an
    // in-flight mention from posting after eviction.
    const membership = await prisma.chatRoomCoworkerMember.findUnique({
      where: {
        roomId_coworkerId: {
          roomId: mention.message.roomId,
          coworkerId: coworker.id,
        },
      },
      select: { id: true },
    });
    if (!membership) {
      await failWithShell("Coworker is no longer a member of this room");
      return;
    }

    // Claim before any provider work so concurrent dispatches cannot both run
    // streamText. Fresh `sent` (in flight) loses quietly; stale `sent` is
    // reclaimed after ROOM_SENT_STALE_MS.
    const claimed = await claimMentionForDispatch(mentionId);
    mentionChatLog?.set({
      chat: {
        mention: {
          id: mentionId,
          claim: claimed ? "claimed" : "already_in_flight",
        },
      },
    });
    if (!claimed) {
      return;
    }

    // Open the coworker bubble before conversation create so the room never
    // flashes Calling on the parent then jumps to Thinking.
    const generationStartedAtMs = Date.now();
    const parentMessageId = mention.message.parentMessageId;
    const linkedPlaceholderId = mention.responseMessageId;
    let placeholderId: string | null = null;
    if (linkedPlaceholderId) {
      const linked = await prisma.chatRoomMessage.findUnique({
        where: { id: linkedPlaceholderId },
        select: { id: true, deletedAt: true },
      });
      if (linked != null && linked.deletedAt == null) {
        placeholderId = linkedPlaceholderId;
      }
    }
    try {
      placeholderId = await publishMentionThoughtPlaceholder({
        placeholderId,
        roomId: mention.message.roomId,
        parentMessageId,
        sourceMessageId: mention.message.id,
        mentionId,
        coworkerId: coworker.id,
        reasoningSteps: [],
        thoughtStartedAtMs: generationStartedAtMs,
      });
    } catch (publishError) {
      emitCoreError(
        {
          failure: messageSafeErrorFields(publishError),
          operation: "chat_room_mention_dispatch",
          mention: { id: mentionId },
        },
        {
          message: "Could not open the thinking reply for a chat mention",
          why: "Writing or publishing the reply placeholder threw",
          fix: "The Coworker still answers; the room shows the reply once it is written.",
        },
      );
    }

    // A Soko Bot asking is named as one, so the Coworker knows who it answers.
    const senderName =
      mention.message.senderUser?.name ??
      (senderBot
        ? `${sokoBotDisplayName(senderBot)} (personal assistant)`
        : "A teammate");
    const baseURL = coworker.baseURL.trim();
    const threadRootId = mention.message.parentMessageId;
    let providerResponseId: string | null = null;

    // Inside a thread the same coworker keeps one provider conversation, so a
    // back-and-forth stays a dialogue instead of a series of cold starts.
    let existingProviderConversationId = mention.providerConversationId;
    if (!existingProviderConversationId && threadRootId) {
      const priorThreadMention = await prisma.chatRoomMention.findFirst({
        where: {
          coworkerId: coworker.id,
          providerConversationId: { not: null },
          message: {
            roomId: mention.message.roomId,
            OR: [{ id: threadRootId }, { parentMessageId: threadRootId }],
          },
        },
        orderBy: { createdAt: "desc" },
        select: { providerConversationId: true },
      });
      existingProviderConversationId =
        priorThreadMention?.providerConversationId ?? null;
    }

    const evalReply =
      isEvalCoworkerBaseUrl(baseURL) && (await isEvalWorkspace(workspaceId))
        ? ((await takeEvalCoworkerReply(coworker.id)) ?? "")
        : null;
    let providerConversation: { id: string };
    try {
      providerConversation = existingProviderConversationId
        ? { id: existingProviderConversationId }
        : evalReply !== null
          ? { id: `eval:${mention.message.id}` }
          : await createCoworkerConversation({
              responsesApiBaseUrl: baseURL,
              sokosumiUserId: userId,
              sokosumiOrganizationId: mention.message.room.organizationId,
              coworkerSlug: coworker.slug,
              sokosumiConversationId: mention.message.id,
            });
    } catch (error) {
      await failMentionThoughtPlaceholder({
        placeholderId,
        sourceMessageId: mention.message.id,
        mentionId,
      });
      throw error;
    }

    const activeMention = await prisma.chatRoomMention.updateMany({
      where: { id: mentionId, status: "sent" },
      data: {
        providerConversationId: providerConversation.id,
      },
    });
    // A late provider setup cannot advance a completed response's unread clock.
    if (activeMention.count !== 1) {
      const latest = await prisma.chatRoomMention.findUnique({
        where: { id: mentionId },
        select: { status: true },
      });
      if (latest?.status === "failed") {
        await failMentionThoughtPlaceholder({
          placeholderId,
          sourceMessageId: mention.message.id,
          mentionId,
          onlyWhenFailed: true,
        });
      }
      return;
    }

    const providerOptions: SokosumiProviderCallOptions = {
      mode: "coworker",
      coworkerBaseUrl: baseURL,
      coworkerSlug: coworker.slug,
      sokosumiUserId: userId,
      sokosumiOrganizationId: mention.message.room.organizationId,
      providerConversationId: providerConversation.id,
      getAuthorization: () =>
        getCoworkerAuthorizationHeader({
          coworkerBaseUrl: baseURL,
          userId,
          organizationId: mention.message.room.organizationId,
          coworkerSlug: coworker.slug,
        }),
      onResponseStarted: (responseId: string) => {
        providerResponseId = responseId;
      },
    };

    // The coworker only ever receives what is addressed to it, so hand it the
    // surrounding conversation: the last messages of the thread it is replying
    // in, or of the room for a top-level mention (oldest first).
    const contextMessages = await loadRoomContextMessages({
      roomId: mention.message.roomId,
      messageId: mention.message.id,
      createdAt: mention.message.createdAt,
      threadRootId,
    });

    const prompt = buildRoomMentionPrompt({
      roomName: mention.message.room.name,
      senderName,
      content: await withMessageSkills(
        mention.message.id,
        roomMessagePromptText(
          mention.message.content,
          readQuoteFromMetadata(mention.message.metadata),
        ),
      ),
      isThreadReply: threadRootId != null,
      contextMessages,
    });

    const result = streamText({
      telemetry: { functionId: "coworker-chat-reply" },
      model:
        evalReply !== null
          ? scriptedReplyModel(evalReply)
          : getSokosumiProvider()(null),
      messages: [{ role: "user", content: prompt }],
      maxRetries: 0,
      timeout: ROOM_COWORKER_STREAM_TIMEOUT,
      providerOptions: {
        sokosumi: providerOptions,
      } as unknown as Parameters<typeof streamText>[0]["providerOptions"],
    });
    let lastThoughtPublishAt = 0;
    let thoughtPublishQueue = Promise.resolve();
    let mentionPublished = false;
    let keepFailedPlaceholder = false;
    let lostFinalizeClaim = false;

    try {
      const { text: streamedText, reasoningSteps: streamedReasoning } =
        await consumeMentionProviderStream(result, (steps) => {
          thoughtPublishQueue = thoughtPublishQueue
            .then(async () => {
              const now = Date.now();
              if (
                placeholderId != null &&
                now - lastThoughtPublishAt <
                  MENTION_THOUGHT_PUBLISH_MIN_INTERVAL_MS
              ) {
                return;
              }
              lastThoughtPublishAt = now;
              placeholderId = await publishMentionThoughtPlaceholder({
                placeholderId,
                roomId: mention.message.roomId,
                parentMessageId,
                sourceMessageId: mention.message.id,
                mentionId,
                coworkerId: coworker.id,
                reasoningSteps: steps,
                thoughtStartedAtMs: generationStartedAtMs,
              });
            })
            .catch((publishError) => {
              emitCoreError(
                {
                  failure: messageSafeErrorFields(publishError),
                  operation: "chat_room_mention_dispatch",
                  mention: { id: mentionId },
                },
                {
                  message:
                    "Could not update the thinking reply of a chat mention",
                  why: "Publishing the reply update threw",
                  fix: "The next update or the final answer replaces it.",
                },
              );
            });
        });
      await thoughtPublishQueue;

      let responseText = streamedText;
      if (!responseText) {
        responseText = ((await result.text) ?? "").trim();
      }
      let reasoningSteps = streamedReasoning;
      if (reasoningSteps.length === 0) {
        reasoningSteps = reasoningPartsToMetadata(await result.reasoning) ?? [];
      }
      const generationEndedAtMs = Date.now();
      if (!responseText || coworkerTextLooksLikeAgentError(responseText)) {
        await markMentionFailed(
          mentionId,
          responseText || EMPTY_COWORKER_RESPONSE,
        );
        keepFailedPlaceholder = true;
        return;
      }

      const hasReasoning = reasoningSteps.length > 0;
      const thoughtTiming = hasReasoning
        ? {
            startedAtMs: generationStartedAtMs,
            endedAtMs: generationEndedAtMs,
          }
        : undefined;
      const thoughtMeta = thoughtMetadataFields(reasoningSteps, thoughtTiming);
      const replyMetadata = {
        in_reply_to_message_id: mention.message.id,
        mention_id: mention.id,
        ...thoughtMeta,
      };

      const publishedMessageIds = await prisma.$transaction(async (tx) => {
        // Re-check membership after the provider call: eviction during streamText
        // must not land a reply in a room the coworker left.
        const stillMember = await tx.chatRoomCoworkerMember.findUnique({
          where: {
            roomId_coworkerId: {
              roomId: mention.message.roomId,
              coworkerId: coworker.id,
            },
          },
          select: { id: true },
        });
        if (!stillMember) {
          await tx.chatRoomMention.updateMany({
            where: {
              id: mention.id,
              status: { in: ["pending", "sent"] },
            },
            data: {
              status: "failed",
              error: "Coworker is no longer a member of this room",
            },
          });
          return { kind: "failed" as const };
        }

        // Soft-delete during streamText cancels the mention to `failed` and
        // wipes content; do not post a reply under a tombstone.
        const sourceMessage = await tx.chatRoomMessage.findUnique({
          where: { id: mention.message.id },
          select: { deletedAt: true },
        });
        if (!sourceMessage || sourceMessage.deletedAt != null) {
          await tx.chatRoomMention.updateMany({
            where: {
              id: mention.id,
              status: { in: ["pending", "sent"] },
            },
            data: {
              status: "failed",
              error: "Source message was deleted",
            },
          });
          return { kind: "failed" as const };
        }

        // Claim before writing the reply so a losing worker cannot overwrite a
        // shared Thought placeholder. Lost claim returns without a message write.
        const finalized = await tx.chatRoomMention.updateMany({
          where: { id: mention.id, status: "sent" },
          data: {
            status: "responded",
            error: null,
            providerResponseId,
            ...(placeholderId ? { responseMessageId: placeholderId } : {}),
          },
        });

        if (finalized.count !== 1) {
          return { kind: "lost_claim" as const };
        }

        const responseMessage = placeholderId
          ? await tx.chatRoomMessage.update({
              where: { id: placeholderId },
              data: {
                content: responseText,
                metadata: replyMetadata,
              },
            })
          : await tx.chatRoomMessage.create({
              data: {
                roomId: mention.message.roomId,
                parentMessageId: mention.message.parentMessageId,
                senderCoworkerId: coworker.id,
                content: responseText,
                metadata: replyMetadata,
              },
            });

        if (!placeholderId) {
          await tx.chatRoomMention.update({
            where: { id: mention.id },
            data: { responseMessageId: responseMessage.id },
          });
        }

        const mentionedUserIds = await persistChatHumanMentions(tx, {
          messageId: responseMessage.id,
          roomId: mention.message.roomId,
          content: responseText,
        });

        await tx.chatRoom.update({
          where: { id: mention.message.roomId },
          data: { updatedAt: new Date() },
        });

        return {
          kind: "published" as const,
          responseMessageId: responseMessage.id,
          sourceMessageId: mention.message.id,
          mentionedUserIds,
        };
      });

      if (!publishedMessageIds) {
        return;
      }
      if (publishedMessageIds.kind === "failed") {
        keepFailedPlaceholder = true;
        return;
      }
      if (publishedMessageIds.kind === "lost_claim") {
        lostFinalizeClaim = true;
        return;
      }

      mentionPublished = true;
      // Finalization advances the reply attention clock, even with a Thought placeholder.
      await Promise.all([
        invalidateChatRoomMessageReaders({
          roomId: mention.message.roomId,
        }),
        publishChatRoomMessageRealtimeById(
          publishedMessageIds.responseMessageId,
          placeholderId ? "update" : "create",
        ),
      ]);
      await publishChatRoomMessageRealtimeById(
        publishedMessageIds.sourceMessageId,
        "mention_status",
      );
      await emitChatMessageNotifications({
        messageId: publishedMessageIds.responseMessageId,
        mentionedUserIds: publishedMessageIds.mentionedUserIds,
      });
    } catch (error) {
      keepFailedPlaceholder = true;
      throw error;
    } finally {
      if (!mentionPublished) {
        await thoughtPublishQueue.catch(() => undefined);
        const latest = await prisma.chatRoomMention.findUnique({
          where: { id: mentionId },
          select: { status: true, responseMessageId: true },
        });
        const winnerKeptRow =
          latest?.status === "responded" &&
          latest.responseMessageId === placeholderId;
        if (winnerKeptRow || lostFinalizeClaim) {
          // Winning worker owns this shell; a lost claim must not discard it.
        } else if (keepFailedPlaceholder || latest?.status === "failed") {
          await failMentionThoughtPlaceholder({
            placeholderId,
            sourceMessageId: mention.message.id,
            mentionId,
          });
        } else {
          await discardMentionThoughtPlaceholder(
            placeholderId,
            parentMessageId,
          );
        }
      }
    }
  } finally {
    mentionChatLog?.emit();
  }
}
