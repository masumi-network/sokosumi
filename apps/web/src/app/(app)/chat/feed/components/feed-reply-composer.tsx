"use client";

import type { ChatFeedItem, ChatRoomMessage } from "@sokosumi/core-client";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import {
  shouldShowRoomMentionShortcut,
  shouldUseCoworkerRoomStream,
} from "@/app/chat/components/room-helpers";
import { buildRoomMentionIndex } from "@/app/chat/components/room-mention-index";
import { RoomSessionComposer } from "@/app/chat/components/room-session-composer";
import { composeDraftKey } from "@/app/chat/utils/compose-draft-storage";
import { fetchSidebarRoom } from "@/components/chat/fetch-sidebar-room-collection";
import { chatMessageSenderName } from "@/components/chat/signals/signal-chips";
import { Button } from "@/components/ui/button";
import { chatRoomMessageHref } from "@/lib/utils/notification-href";
import { type ChatQueryScopeInput, chatQueryKeys } from "@/queries/chat";

import { useFeedReply } from "./use-feed-item-actions";

/** A room's members change rarely; one read serves the replies of a visit. */
const FEED_ROOM_STALE_MS = 60_000;

/**
 * Answers a Feed message in its Thread, with mentions of the room's members.
 * The room is read first: a room the reader cannot write in gets no
 * composer, and a 1:1 with a coworker is answered in the room, where its
 * reply streams.
 */
export function FeedReplyComposer({
  item,
  scope,
  currentUserId,
  focusOnMount,
  onSendStart,
  onSent,
}: {
  item: ChatFeedItem;
  scope: ChatQueryScopeInput;
  currentUserId: string;
  /** Moves focus into the composer when it shows, and again when this turns true. */
  focusOnMount: boolean;
  onSendStart?: () => void;
  onSent: (reply: ChatRoomMessage) => void;
}) {
  const t = useTranslations("App.Channels");
  const roomId = item.room.id;
  const roomQuery = useQuery({
    queryKey: chatQueryKeys.feedRoom(scope, roomId),
    // A failed read throws, so Retry shows the loader and the next row reads
    // again instead of reusing the failure.
    queryFn: async () => {
      const room = await fetchSidebarRoom(roomId);
      if (room == null) throw new Error("Feed room read failed");
      return room;
    },
    staleTime: FEED_ROOM_STALE_MS,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const room = roomQuery.data;
  // A retry keeps the focused Retry button in place: the read goes back to
  // pending, and swapping the button for the loader would drop focus.
  const [retrying, setRetrying] = useState(false);
  const mentionIndex = useMemo(
    () =>
      buildRoomMentionIndex(
        room && room !== "gone" ? room : null,
        currentUserId,
        t("MentionAll.label"),
      ),
    [currentUserId, room, t],
  );
  const reply = useFeedReply({
    item,
    currentUserId,
    onSendStart,
    onSent,
  });
  const senderName = chatMessageSenderName(item.message);

  const status =
    roomQuery.isPending && !retrying ? (
      <Loader2
        className="text-muted-foreground size-4 animate-spin motion-reduce:animate-none"
        aria-label={t("Feed.replyLoading")}
      />
    ) : room == null ? (
      <div className="flex items-center gap-2 text-sm">
        <span className="text-muted-foreground">
          {t("Feed.replyLoadError")}
        </span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          loading={retrying}
          onClick={() => {
            setRetrying(true);
            void roomQuery.refetch().finally(() => setRetrying(false));
          }}
        >
          {t("Feed.retry")}
        </Button>
      </div>
    ) : room === "gone" || room.isReadOnly ? (
      <p className="text-muted-foreground text-sm">
        {t("Feed.replyUnavailable")}
      </p>
    ) : shouldUseCoworkerRoomStream(room) ? (
      <Button asChild size="sm" variant="outline" className="self-start">
        <Link href={chatRoomMessageHref(roomId, item.message.id)}>
          {t("Feed.replyInChat")}
        </Link>
      </Button>
    ) : null;
  // One live region for every state before the composer, so a screen reader
  // hears the room read finish.
  if (status || !room || room === "gone") {
    return (
      <div role="status" className="flex flex-col">
        {status}
      </div>
    );
  }

  return (
    <RoomSessionComposer
      roomId={roomId}
      draftKey={composeDraftKey.feedReply(roomId, item.message.id)}
      mentions={mentionIndex.mentionRecords}
      usersById={mentionIndex.usersById}
      usersBySlug={mentionIndex.usersBySlug}
      coworkersById={mentionIndex.coworkersById}
      coworkersBySlug={mentionIndex.coworkersBySlug}
      sokoBotsById={mentionIndex.sokoBotsById}
      sokoBotsBySlug={mentionIndex.sokoBotsBySlug}
      placeholder={
        senderName
          ? t("Feed.replyPlaceholder", { name: senderName })
          : t("Thread.replyPlaceholder")
      }
      pendingQuote={null}
      allowAttachments={false}
      allowSkills={false}
      showMentionShortcut={shouldShowRoomMentionShortcut(room)}
      isSending={reply.isSending}
      onBeforeSend={reply.onBeforeSend}
      onSend={(request) => reply.send(request, mentionIndex)}
      currentUserId={currentUserId}
      focusOnMount={focusOnMount}
      inline
    />
  );
}
