import type { ChatRoomMessage } from "@sokosumi/core-client";
import type { ChatRoomMessageFullEventData } from "@/lib/ably/schema";

function toDate(value: string): Date {
  return new Date(value);
}

function toNullableDate(value: string | null): Date | null {
  return value == null ? null : new Date(value);
}

/**
 * Ably JSON carries ISO strings; Core client DTOs use Date for the same fields.
 * Only for full create/update/delete envelopes (SOK-737 patches merge in place).
 */
export function hydrateChatRoomMessageFromRealtime(
  message: ChatRoomMessageFullEventData["message"],
): ChatRoomMessage {
  return {
    id: message.id,
    roomId: message.roomId,
    parentMessageId: message.parentMessageId,
    content: message.content,
    ...(message.resultPreviews
      ? {
          resultPreviews: message.resultPreviews.map((descriptor) => ({
            id: descriptor.id,
            capturedAt: toDate(descriptor.capturedAt),
          })),
        }
      : {}),
    createdAt: toDate(message.createdAt),
    deletedAt: toNullableDate(message.deletedAt),
    editedAt: toNullableDate(message.editedAt),
    pinnedAt: toNullableDate(message.pinnedAt),
    sender: message.sender as ChatRoomMessage["sender"],
    mentions: message.mentions as ChatRoomMessage["mentions"],
    reactions: message.reactions as ChatRoomMessage["reactions"],
    threadReplyCount: message.threadReplyCount,
    threadLastReplyAt: toNullableDate(message.threadLastReplyAt),
    threadRepliers: message.threadRepliers as ChatRoomMessage["threadRepliers"],
    metadata: message.metadata,
    quote: message.quote as ChatRoomMessage["quote"],
    membership: message.membership as ChatRoomMessage["membership"],
    groupNameChange: (message.groupNameChange ??
      null) as ChatRoomMessage["groupNameChange"],
    unfurls: message.unfurls as ChatRoomMessage["unfurls"],
    ...(Array.isArray(message.skills)
      ? { skills: message.skills as ChatRoomMessage["skills"] }
      : {}),
    // Left out when absent so a merge keeps the row's current tags.
    ...(message.signal === undefined
      ? {}
      : {
          signal: message.signal && {
            ...(message.signal as NonNullable<ChatRoomMessage["signal"]>),
            commitmentDueAt: toNullableDate(message.signal.commitmentDueAt),
            loopClosedAt: toNullableDate(message.signal.loopClosedAt),
          },
        }),
  };
}
