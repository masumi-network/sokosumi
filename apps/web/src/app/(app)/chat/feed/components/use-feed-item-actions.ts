"use client";

import type {
  ChatFeed,
  ChatFeedItem,
  ChatRoomMessage,
} from "@sokosumi/core-client";
import {
  type InfiniteData,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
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
import { type ChatQueryScopeInput, chatQueryKeys } from "@/queries/chat";

type FeedPages = InfiniteData<ChatFeed, string | undefined>;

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
 * Puts one message in place wherever the Feed shows it. Every other item
 * keeps what it holds, so two saves in flight never undo each other.
 */
export function replaceFeedMessage(
  data: FeedPages | undefined,
  message: ChatRoomMessage,
): FeedPages | undefined {
  if (!data) return data;
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      items: page.items.map((item) =>
        item.message.id === message.id ? { ...item, message } : item,
      ),
    })),
  };
}

/**
 * Done closes the message for everyone in its room, as catch-up's Done does.
 * The row shows it done at once; a save that fails puts that row back and
 * says so.
 */
export function useFeedDone(scope: ChatQueryScopeInput) {
  const t = useTranslations("App.Channels.Signals");
  const queryClient = useQueryClient();
  const queryKey = chatQueryKeys.feedPages(scope);
  const put = (message: ChatRoomMessage) =>
    queryClient.setQueryData<FeedPages>(queryKey, (data) =>
      replaceFeedMessage(data, message),
    );
  const { mutate } = useMutation({
    mutationFn: async (message: ChatRoomMessage) => {
      const result = await setChatSignalLoopAction(message.id, {
        closed: true,
      });
      if (!result.ok) throw new Error(result.error.message ?? undefined);
      return result.value;
    },
    onMutate: (message) => {
      // No Feed read is cancelled here: the only one that can be in flight
      // is a "Show more", and cancelling it would drop the reader's request.
      if (message.signal) {
        put({
          ...message,
          signal: { ...message.signal, loopClosedAt: new Date() },
        });
      }
      return { previous: message };
    },
    onSuccess: put,
    onError: (_error, _message, context) => {
      if (context) put(context.previous);
      toast.error(t("error"));
    },
  });
  return mutate;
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
      // Core also files a reply to a reply under its root.
      parentMessageId: item.message.parentMessageId ?? item.message.id,
      mentionedUserIds,
      mentionedSokoBotIds,
      clientMessageId: request.clientMessageId,
    },
  };
}

/**
 * Sends a Feed reply. One send at a time; a failed send hands the draft back
 * to the composer. A sent reply refreshes the Feed, which shows the new
 * Thread count.
 */
export function useFeedReply({
  item,
  scope,
  currentUserId,
  onSent,
}: {
  item: ChatFeedItem;
  scope: ChatQueryScopeInput;
  currentUserId: string;
  /** The reply as Core saved it. */
  onSent: (reply: ChatRoomMessage) => void;
}) {
  const t = useTranslations("App.Channels.Signals.Briefing");
  const queryClient = useQueryClient();
  const inFlight = useRef(false);
  const [isSending, setIsSending] = useState(false);

  const onBeforeSend = () => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setIsSending(true);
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
      void queryClient.invalidateQueries({
        queryKey: chatQueryKeys.feedPages(scope),
      });
      return { ok: true };
    } finally {
      inFlight.current = false;
      setIsSending(false);
    }
  };

  return { isSending, onBeforeSend, send };
}
