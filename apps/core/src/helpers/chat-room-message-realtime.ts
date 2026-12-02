import * as Sentry from "@sentry/node";
import type { Prisma } from "@sokosumi/database";
import type { ChatRoomMessageEventType } from "@sokosumi/utils";
import { invalidateChatRoomMessageReaders } from "@/helpers/chat-room-message-created-effects";
import {
  type ChatRoomMessageEventPatch,
  type ChatRoomMessagePatchEventType,
  publishChatRoomMessageEvent,
} from "@/lib/ably/publish";
import prisma from "@/lib/db/prisma";
import { recordCoreError } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import {
  chatRoomMessageInclude,
  mapChatRoomMessage,
  withChatRoomReplyCount,
} from "@/routes/v1/chats/rooms/helpers";
import {
  type ChatRoomMessage,
  chatRoomMessageSchema,
} from "@/schemas/chat-room.schema";
import { enqueueBuzzSync } from "@/services/buzz-bridge.service";

type ChatRoomMessageWithInclude = Prisma.ChatRoomMessageGetPayload<{
  include: typeof chatRoomMessageInclude;
}>;

const PATCH_EVENT_TYPES = new Set<ChatRoomMessageEventType>([
  "reaction",
  "unfurl",
  "mention_status",
]);

function isPatchEventType(
  eventType: ChatRoomMessageEventType,
): eventType is ChatRoomMessagePatchEventType {
  return PATCH_EVENT_TYPES.has(eventType);
}

function buildChatRoomMessagePatch(
  eventType: ChatRoomMessagePatchEventType,
  dto: ChatRoomMessage,
): ChatRoomMessageEventPatch {
  switch (eventType) {
    case "reaction":
      return { reactions: dto.reactions };
    case "unfurl":
      return { unfurls: dto.unfurls };
    case "mention_status":
      return { mentions: dto.mentions };
  }
}

/**
 * Publish one viewer-neutral chat_room_message event on the room channel.
 * Membership isolation is enforced by Ably token capabilities (SOK-741).
 */
export async function publishChatRoomMessageRealtime(
  message: ChatRoomMessageWithInclude,
  eventType: ChatRoomMessageEventType,
  options: { throwOnError?: boolean } = {},
): Promise<void> {
  // Every chat change passes here, so this is where Buzz hears of it. Never
  // throws; Buzz being down does not stop the chat.
  await enqueueBuzzSync({ roomId: message.roomId, messageId: message.id });
  try {
    // A patch carries reactions, unfurls or mentions only and never reads the
    // reply count, so only a full message pays for counting.
    const counted = isPatchEventType(eventType)
      ? { ...message, threadReplyCount: 0 }
      : await withChatRoomReplyCount(prisma, message);
    // No currentUserId: shared wire DTO; clients derive viewer flags.
    const dto = chatRoomMessageSchema.parse(mapChatRoomMessage(counted));
    if (isPatchEventType(eventType)) {
      await publishChatRoomMessageEvent({
        eventType,
        messageId: dto.id,
        roomId: dto.roomId,
        parentMessageId: dto.parentMessageId,
        patch: buildChatRoomMessagePatch(eventType, dto),
      });
      return;
    }
    await publishChatRoomMessageEvent({
      eventType,
      message: dto,
    });
  } catch (error) {
    if (options.throwOnError) throw error;
    // The payload is the message itself, which an error can quote.
    recordCoreError(
      {
        operation: "ably_publish_chat_room_message",
        roomId: message.roomId,
        messageId: message.id,
      },
      {
        message: "A chat message event was not published over Ably",
        why: "Building or publishing the message event failed",
        fix: "Open clients catch up on their next refresh. If it repeats, check Ably's status; Sentry has the error.",
      },
      { eventType, failure: messageSafeErrorFields(error) },
    );
    Sentry.captureException(error, {
      extra: {
        messageId: message.id,
        roomId: message.roomId,
        errorType: "ably-publish-chat-room-message",
      },
    });
  }
}

export async function publishChatRoomMessageRealtimeById(
  messageId: string,
  eventType: ChatRoomMessageEventType,
  options: { throwOnError?: boolean } = {},
): Promise<void> {
  try {
    const message = await prisma.chatRoomMessage.findUnique({
      where: { id: messageId },
      include: chatRoomMessageInclude,
    });
    if (!message) {
      if (options.throwOnError)
        throw new Error("Chat message no longer exists");
      return;
    }
    await publishChatRoomMessageRealtime(message, eventType, options);
  } catch (error) {
    if (options.throwOnError) throw error;
    recordCoreError(
      { operation: "ably_publish_chat_room_message", messageId },
      {
        message: "A chat message was not loaded for its Ably event",
        why: "Reading the saved message failed before its event could be built",
        fix: "Open clients catch up on their next refresh. If it repeats, check Ably's status; Sentry has the error.",
      },
      { eventType, failure: messageSafeErrorFields(error) },
    );
    Sentry.captureException(error, {
      extra: {
        messageId,
        errorType: "ably-publish-chat-room-message-by-id",
      },
    });
  }
}

interface MembershipStatusPublishOptions {
  logContext?: string;
  separatelyNotifiedUserIds?: readonly string[];
}

/**
 * After commit: fan out membership status timeline messages (e.g. "X left").
 * Each publish already fail-logs; this isolates per-message failures.
 * Call only after the creating transaction has committed.
 * Exclude control recipients only when the caller sends their collection refresh separately.
 */
export async function publishChatRoomMembershipStatusMessagesBestEffort(
  messages: readonly ChatRoomMessageWithInclude[],
  {
    logContext = "chat membership status",
    separatelyNotifiedUserIds = [],
  }: MembershipStatusPublishOptions = {},
): Promise<void> {
  if (messages.length === 0) {
    return;
  }
  const results = await Promise.allSettled(
    messages.map(async (message) => {
      await Promise.all([
        invalidateChatRoomMessageReaders({
          excludedUserIds: separatelyNotifiedUserIds,
          roomId: message.roomId,
        }),
        publishChatRoomMessageRealtime(message, "create"),
      ]);
    }),
  );
  // Status messages are chat text an error can quote.
  const failures = results.flatMap((result, index) =>
    result.status === "rejected"
      ? [
          {
            messageId: messages[index]?.id,
            failure: messageSafeErrorFields(result.reason),
          },
        ]
      : [],
  );
  if (failures.length > 0) {
    recordCoreError(
      { operation: "chat_membership_status_publish" },
      {
        message: "Could not publish every membership status message",
        why: "A reader refresh or realtime publish failed after the status messages were saved",
        fix: "Open clients catch up on their next refresh; failures names each message.",
      },
      { publish: logContext, failures },
    );
  }
}
