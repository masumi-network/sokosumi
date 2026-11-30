"use client";

import type { ChatFeedItem, ChatRoomMessage } from "@sokosumi/core-client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { sendRoomMessageAction } from "@/app/chat/actions";
import {
  partitionRoomMentionIds,
  type RoomMentionIndex,
} from "@/app/chat/components/room-mention-index";
import type {
  RoomSessionSendRequest,
  RoomSessionSendResult,
} from "@/app/chat/components/room-session-composer";
import { setChatSignalLoopAction } from "@/app/chat/signal-actions";
import { signalNeedsReader } from "@/components/chat/signals/signal-chips";
import { chatQueryKeys } from "@/queries/chat";

/** Done is offered where the message waits on this reader and is still open. */
export function canMarkFeedMessageDone(
  message: ChatRoomMessage,
  currentUserId: string,
): boolean {
  const signal = message.signal;
  return (
    signal != null &&
    signal.loopClosedAt == null &&
    signalNeedsReader(signal, currentUserId)
  );
}

/**
 * Done closes the message for everyone in its room, as catch-up's Done does.
 * The row shows it done at once; a save that fails puts that row back and
 * says so.
 *
 * What was marked done here is kept apart from the Feed's pages: a "Show
 * more" or a refresh that started before the save writes back the pages it
 * read, and would undo it.
 */
export function useFeedDone() {
  const t = useTranslations("App.Channels.Feed");
  const queryClient = useQueryClient();
  const [closedAt, setClosedAt] = useState<ReadonlyMap<string, Date>>(
    () => new Map(),
  );
  const record = (messageId: string, at: Date | null) =>
    setClosedAt((current) => {
      const next = new Map(current);
      if (at) next.set(messageId, at);
      else next.delete(messageId);
      return next;
    });
  const { mutate } = useMutation({
    mutationFn: async (message: ChatRoomMessage) => {
      const result = await setChatSignalLoopAction(message.id, {
        closed: true,
      });
      if (!result.ok) throw new Error(result.error.message ?? undefined);
      return result.value;
    },
    onMutate: (message) => record(message.id, new Date()),
    onSuccess: (saved) => {
      if (saved.signal?.loopClosedAt) {
        record(saved.id, saved.signal.loopClosedAt);
      }
      // A closed message leaves catch-up too, which sits next to the Feed.
      void queryClient.invalidateQueries({
        queryKey: chatQueryKeys.catchUpSummary(),
      });
    },
    onError: (_error, message) => {
      record(message.id, null);
      toast.error(t("doneError"));
    },
  });
  /** The message as the reader left it here. */
  const withDone = (message: ChatRoomMessage): ChatRoomMessage => {
    const at = closedAt.get(message.id);
    return at && message.signal
      ? { ...message, signal: { ...message.signal, loopClosedAt: at } }
      : message;
  };
  return { markDone: mutate, withDone };
}

/** The Thread a reply to this message goes in: Core files a reply to a reply under its root. */
function feedThreadRootId(message: ChatRoomMessage): string {
  return message.parentMessageId ?? message.id;
}

/** The send a Feed reply makes: into the message's Thread, with its mentions. */
export function feedReplySend(
  item: ChatFeedItem,
  request: Pick<
    RoomSessionSendRequest,
    "content" | "mentionedIds" | "clientMessageId"
  >,
  mentionIndex: Pick<
    RoomMentionIndex,
    "coworkersById" | "sokoBotsById" | "usersById"
  >,
  currentUserId: string,
) {
  const { mentionedCoworkerIds, mentionedSokoBotIds, mentionedUserIds } =
    partitionRoomMentionIds(mentionIndex, request.mentionedIds, currentUserId);
  return {
    roomId: item.room.id,
    content: request.content,
    mentionedCoworkerIds,
    options: {
      parentMessageId: feedThreadRootId(item.message),
      mentionedUserIds,
      mentionedSokoBotIds,
      clientMessageId: request.clientMessageId,
    },
  };
}

/**
 * Sends a Feed reply. One send at a time; a failed send hands the draft back
 * to the composer. A reply changes no Feed row: the Feed lists messages by
 * who they need, not by what was read, so the pages stay as they are.
 */
export function useFeedReply({
  item,
  currentUserId,
  onSendStart,
  onSent,
}: {
  item: ChatFeedItem;
  currentUserId: string;
  /** A send leaves the composer. */
  onSendStart?: () => void;
  /** The reply as Core saved it. */
  onSent: (reply: ChatRoomMessage) => void;
}) {
  const t = useTranslations("App.Channels.Signals.Briefing");
  const inFlight = useRef(false);
  const [isSending, setIsSending] = useState(false);

  const onBeforeSend = () => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setIsSending(true);
    onSendStart?.();
    return true;
  };

  const send = async (
    request: RoomSessionSendRequest,
    mentionIndex: Parameters<typeof feedReplySend>[2],
  ): Promise<RoomSessionSendResult> => {
    try {
      const { roomId, content, mentionedCoworkerIds, options } = feedReplySend(
        item,
        request,
        mentionIndex,
        currentUserId,
      );
      const result = await sendRoomMessageAction(
        roomId,
        content,
        mentionedCoworkerIds,
        options,
      ).catch(() => null);
      if (!result?.ok) {
        toast.error(t("replyError"));
        return { ok: false };
      }
      onSent(result.value);
      return { ok: true };
    } finally {
      inFlight.current = false;
      setIsSending(false);
    }
  };

  return { isSending, onBeforeSend, send };
}
