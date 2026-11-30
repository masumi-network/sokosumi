"use client";

import type { ChatFeedItem } from "@sokosumi/core-client";
import { Hash, MessageCircle } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { messageSender } from "@/app/chat/components/room-helpers";
import { useRoomDisplayName } from "@/app/chat/components/use-room-display-name";
import { useLiveChatRooms } from "@/components/chat/use-live-chat-rooms";
import { chatRoomMessageHref } from "@/lib/utils/notification-href";

/**
 * Where a Feed message was said: its room, and "In a thread" for a reply.
 * It heads the Feed item's card.
 * Opens the message in its room, in its Thread if a reply.
 *
 * A Direct's own name is not one a person reads, so a Direct is named the
 * way the sidebar names it when the reader's live rooms hold it, and after
 * the sender otherwise.
 */
export function FeedSourceLine({
  item,
  currentUserId,
}: {
  item: ChatFeedItem;
  currentUserId: string;
}) {
  const t = useTranslations("App.Channels.Feed");
  const roomDisplayName = useRoomDisplayName();
  const liveRoom = useLiveChatRooms()?.find((room) => room.id === item.room.id);
  const isChannel = item.room.kind === "channel";
  const RoomIcon = isChannel ? Hash : MessageCircle;
  const roomName = isChannel
    ? item.room.name
    : liveRoom
      ? roomDisplayName(liveRoom, currentUserId)
      : messageSender(item.message).name;

  return (
    <Link
      href={chatRoomMessageHref(item.room.id, item.message.id)}
      className="hover:text-foreground flex min-w-0 items-center gap-1.5 rounded-sm text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring"
      data-testid="feed-source-line"
    >
      <RoomIcon
        aria-hidden
        className="text-muted-foreground size-3.5 shrink-0"
      />
      <span className="truncate">
        {/* The icon is hidden from screen readers; they read the "#". */}
        {isChannel ? <span className="sr-only">#</span> : null}
        {roomName}
        {item.message.parentMessageId ? (
          <span className="text-muted-foreground font-normal">
            {" · "}
            {t("inThread")}
          </span>
        ) : null}
      </span>
    </Link>
  );
}
